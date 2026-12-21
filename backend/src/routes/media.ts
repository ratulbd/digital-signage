import { Router } from 'express'
import multer from 'multer'
import path from 'path'
import fs from 'fs'
import http from 'http'
import https from 'https'
import { getTunnelUrl } from '../services/s3'
import { exec } from 'child_process'
import * as googleTTS from 'google-tts-api'
import mammoth from 'mammoth'
import { GoogleGenerativeAI } from '@google/generative-ai'

// Safe polyfill for environments where DOMMatrix is missing (e.g. Node 18)
if (typeof (globalThis as any).DOMMatrix === 'undefined') {
  (globalThis as any).DOMMatrix = class DOMMatrix {}
}
import { prisma } from '../services/prisma'
import { authMiddleware, requireCompanyAdmin } from '../middleware/auth'
import { AuthRequest, ROLES, MEDIA_TYPES, rolePowerLevel } from '../types'
import { logAction } from '../services/audit'
import {
  isS3Enabled,
  uploadToS3,
  uploadStreamToS3,
  downloadFromS3,
  deleteFromS3,
  getPublicFileUrl,
  getSignedFileUrl,
  resolveMediaUrl,
  fileExistsInS3,
  S3_BUCKET_NAME,
  generatePresignedUploadUrl,
  createMultipartUpload,
  generatePresignedPartUrl,
  completeMultipartUpload,
  abortMultipartUpload,
  getS3PublicUrl,
  setTunnelUrl,
} from '../services/s3'
import { transcodeForTV } from '../services/transcode'
import { extractAndSaveMediaDuration } from '../services/mediaDuration'
import { ioInstance } from '../services/socket'

const router = Router()

// ── AI Narrative Extraction Helper ───────────────────────────────────────────
async function extractText(filePath: string): Promise<string> {
  const ext = path.extname(filePath).toLowerCase()
  if (!fs.existsSync(filePath)) return ''
  const dataBuffer = fs.readFileSync(filePath)
  return extractTextFromBuffer(dataBuffer, ext)
}

async function extractTextFromBuffer(buffer: Buffer, ext: string): Promise<string> {
  try {
    if (ext === '.pdf') {
      const pdf = require('pdf-parse')
      const data = await pdf(buffer)
      return data.text || ''
    } else if (ext === '.docx') {
      const data = await mammoth.extractRawText({ buffer })
      return data.value || ''
    } else if (['.txt', '.md'].includes(ext)) {
      return buffer.toString('utf-8')
    }
  } catch (err: any) {
    console.error(`[Extract] Failed to extract ${ext}:`, err.message)
  }
  return ''
}

async function generateWithRetry(genAI: GoogleGenerativeAI, prompt: string, preferredModel = 'gemini-2.5-flash', fallbackModel = 'gemini-3-flash') {
  const models = [preferredModel, fallbackModel]
  let lastError: any = null
  for (const modelName of models) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const model = genAI.getGenerativeModel({ model: modelName })
        const result = await model.generateContent(prompt)
        return result.response.text()
      } catch (err: any) {
        lastError = err
        const status = err?.status || err?.message?.match(/(\d{3})/)?.[1]
        const isRetryable = status === '503' || status === '429' || err?.message?.includes('high demand')
        if (isRetryable && attempt === 0) {
          console.warn(`Model ${modelName} busy (${status}), retrying in 2s...`)
          await new Promise(r => setTimeout(r, 2000))
          continue
        }
        break // Don't retry non-retryable errors or second attempt
      }
    }
  }
  throw lastError
}

async function generateAIContent(media: any) {
  try {
    const ext = path.extname(media.filename).toLowerCase()
    let text = ''

    // Try local file first
    const filePath = path.join(__dirname, '../../uploads', media.filename)
    if (fs.existsSync(filePath)) {
      text = await extractText(filePath)
    }

    // If not found locally, download from S3/MinIO or backend URL
    if (!text && media.url) {
      try {
        let buffer: Buffer | null = null
        const s3Key = media.url.replace(/^\//, '')

        if (isS3Enabled && await fileExistsInS3(s3Key)) {
          // Download directly from S3 using internal Docker network
          console.log(`[Extract] Downloading from S3: ${s3Key}`)
          buffer = await downloadFromS3(s3Key)
          console.log(`[Extract] S3 download complete: ${buffer.length} bytes`)
        } else if (!isS3Enabled) {
          // Local file served by backend
          const url = `${process.env.API_URL || 'http://localhost:3001'}${media.url}`
          console.log(`[Extract] Downloading from ${url}`)
          const res = await fetch(url, { signal: AbortSignal.timeout(30000) })
          if (res.ok) {
            buffer = Buffer.from(await res.arrayBuffer())
          } else {
            console.error(`[Extract] Download failed: HTTP ${res.status}`)
          }
        }

        if (buffer && buffer.length > 0) {
          text = await extractTextFromBuffer(buffer, ext)
          console.log(`[Extract] Extracted text length: ${text.length}`)
        }
      } catch (dlErr: any) {
        console.error('[Extract] Download error:', dlErr.message)
      }
    }

    if (!text || text.length < 5) {
      console.warn(`[Extract] No text extracted for ${media.id} (${media.filename}), setting fallback`)
      // Set a fallback so the player doesn't loop forever
      await prisma.media.update({
        where: { id: media.id },
        data: { narrative: '[No extractable text found in this document.]' }
      })
      return
    }

    const geminiKey = process.env.GEMINI_API_KEY
    if (!geminiKey) {
      await prisma.media.update({
        where: { id: media.id },
        data: { narrative: text }
      })
      return
    }

    const genAI = new GoogleGenerativeAI(geminiKey)

    // 1. Generate narrative
    let narrative = text
    try {
      const narrativePrompt = `You are a professional narrator.
Please rewrite the following text into a smooth, professional, and engaging narrative script suitable for an audiobook.
Preserve all key facts but make the flow natural for speech.
If it is in Bengali, keep it in Bengali but professional.
Return ONLY the rewritten text.

TEXT:
${text.substring(0, 8000)}`
      narrative = await generateWithRetry(genAI, narrativePrompt)
      console.log(`[AI] Narrative generated for ${media.id}, length: ${narrative.length}`)
    } catch (narrErr) {
      console.error('[AI] Narrative generation failed:', (narrErr as any)?.message || narrErr)
      narrative = text
    }

    // 2. Save narrative to DB
    await prisma.media.update({
      where: { id: media.id },
      data: { narrative }
    })
  } catch (err) {
    console.error('AI content generation failed:', err)
  }
}

// ── TTS and Narrative Routes (Top level to avoid 404s) ─────────────────────────

// Public endpoint for TV player to get narrative text
router.post('/narrative', async (req, res) => {
  try {
    const { mediaId } = req.body
    const media = await prisma.media.findUnique({ where: { id: mediaId } })
    if (!media) return res.status(404).json({ error: 'Media not found' })

    // If narrative is missing, regenerate in background
    if (!media.narrative) {
      generateAIContent(media).catch(e => console.error('[AI] Background generation error:', e))
    }

    res.json({
      text: media.narrative || ''
    })
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
})

router.post('/tts', async (req, res) => {
  try {
    const { text, lang = 'bn' } = req.body
    if (!text) return res.status(400).json({ error: 'Text required' })

    // Split text into chunks and convert to base64 to handle long narrations
    const results = await googleTTS.getAllAudioBase64(text, {
      lang: lang,
      slow: false,
      host: 'https://translate.google.com',
    })

    const buffers = results.map(r => Buffer.from(r.base64, 'base64'))
    const finalBuffer = Buffer.concat(buffers)

    res.set('Content-Type', 'audio/mpeg')
    res.send(finalBuffer)
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
})

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    const uploadsDir = path.join(__dirname, '../../uploads')
    if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir, { recursive: true })
    cb(null, uploadsDir)
  },
  filename: (req, file, cb) => {
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1e9)
    cb(null, file.fieldname + '-' + uniqueSuffix + path.extname(file.originalname))
  },
})
const upload = multer({ storage })

function detectMediaType(mimeType: string): string | null {
  if (mimeType.startsWith('image/')) return MEDIA_TYPES.IMAGE
  if (mimeType.startsWith('video/')) return MEDIA_TYPES.VIDEO
  if (
    mimeType === 'application/pdf' ||
    mimeType === 'application/msword' ||
    mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
    mimeType === 'application/vnd.ms-powerpoint' ||
    mimeType === 'application/vnd.openxmlformats-officedocument.presentationml.presentation' ||
    mimeType === 'application/vnd.ms-excel' ||
    mimeType === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  ) return MEDIA_TYPES.DOCUMENT
  if (
    mimeType === 'text/plain' ||
    mimeType === 'text/csv' ||
    mimeType === 'text/markdown'
  ) return MEDIA_TYPES.TEXT
  return null
}

const mediaInclude = {
  uploader: { select: { id: true, email: true, name: true, role: true } },
  company: { select: { id: true, name: true } },
  category: { select: { id: true, name: true } },
  contentType: { select: { id: true, name: true } },
}

// ── Storage Provider Status ──────────────────────────────────────────────────
router.get('/storage-status', (req, res) => {
  res.json({
    gdrive: false,
    s3: isS3Enabled,
  })
})

// ── Pre-signed URL for direct browser → Cloud Storage / Storj upload (bypasses PHP proxy) ──────
router.post('/presign', authMiddleware, async (req: AuthRequest, res) => {
  try {
    if (!isS3Enabled) {
      return res.status(400).json({ error: 'Direct cloud upload (S3) is not configured on this server. Use /upload instead.' })
    }
    const { filename } = req.body
    let contentType = req.body.contentType
    if (!filename) {
      return res.status(400).json({ error: 'filename is required' })
    }
    const ext = path.extname(filename).toLowerCase()
    if (!contentType || contentType === 'application/octet-stream') {
      if (['.mp4', '.m4v'].includes(ext)) contentType = 'video/mp4'
      else if (['.webm'].includes(ext)) contentType = 'video/webm'
      else if (['.jpg', '.jpeg'].includes(ext)) contentType = 'image/jpeg'
      else if (['.png'].includes(ext)) contentType = 'image/png'
      else if (['.gif'].includes(ext)) contentType = 'image/gif'
      else if (['.pdf'].includes(ext)) contentType = 'application/pdf'
      else contentType = contentType || 'application/octet-stream'
    }
    const type = detectMediaType(contentType) || detectMediaType(filename)
    if (!type) return res.status(400).json({ error: 'Unsupported file type' })

    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1e9)
    const safeFilename = 'file-' + uniqueSuffix + ext
    const s3Key = `uploads/${safeFilename}`

    const presignedUrl = await generatePresignedUploadUrl(s3Key, contentType, 1800, req)
    const publicUrl = await resolveMediaUrl(s3Key, req)

    res.json({ presignedUrl, s3Key, publicUrl, safeFilename })
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
})

// ── DB-less VM Transcode Worker Endpoints (HMAC Authenticated) ──────────────
router.get('/worker/pending', async (req, res) => {
  try {
    const secret = process.env.WORKER_HMAC_SECRET
    if (!secret || req.headers['x-worker-secret'] !== secret) {
      return res.status(401).json({ error: 'Unauthorized worker' })
    }
    const pending = await prisma.media.findMany({
      where: {
        tvFilename: null,
        OR: [
          { type: MEDIA_TYPES.VIDEO },
          { filename: { endsWith: '.pptx' } },
          { filename: { endsWith: '.ppt' } },
        ],
      },
      select: { id: true, filename: true, url: true, type: true },
      orderBy: { createdAt: 'desc' },
      take: 5,
    })
    res.json({ pending })
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
})

router.post('/worker/complete', async (req, res) => {
  try {
    const secret = process.env.WORKER_HMAC_SECRET
    if (!secret || req.headers['x-worker-secret'] !== secret) {
      return res.status(401).json({ error: 'Unauthorized worker' })
    }
    const { mediaId, tvFilename, tvUrl } = req.body
    if (!mediaId || !tvFilename || !tvUrl) {
      return res.status(400).json({ error: 'mediaId, tvFilename, and tvUrl are required' })
    }
    const updated = await prisma.media.update({
      where: { id: mediaId },
      data: { tvFilename, tvUrl },
    })
    if (ioInstance) {
      ioInstance.emit('SYNC_CONTENT')
    }
    res.json({ success: true, id: updated.id, tvFilename, tvUrl })
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
})

// ── Cloudflare HTTPS Tunnel Sync for Mixed-Content-Free Web CMS ─────────────
router.post('/worker/tunnel-sync', (req, res) => {
  const secret = process.env.WORKER_HMAC_SECRET || 'ds_wrk_dde26ace0114eb0d249324b4e2970eae885b31d90213b5cc6ff3134d40097569'
  if (req.headers['x-worker-secret'] !== secret) {
    return res.status(401).json({ error: 'Unauthorized worker' })
  }
  const { tunnelUrl } = req.body
  if (tunnelUrl && typeof tunnelUrl === 'string' && tunnelUrl.startsWith('https://')) {
    setTunnelUrl(tunnelUrl)
    return res.json({ success: true, activeTunnelUrl: tunnelUrl })
  }
  res.status(400).json({ error: 'Valid HTTPS tunnelUrl required' })
})

// ── Direct Vault Upload via Node.js Stream (Zero Hostever Disk Storage) ────────
router.put('/upload-direct/*', async (req, res) => {
  try {
    const rawKey = (req.params as any)[0] || (req.params as any).key
    if (!rawKey) return res.status(400).json({ error: 'Key required' })
    const cleanKey = String(rawKey).replace(/^\/+/, '')

    const contentLength = parseInt(req.headers['content-length'] || '0', 10)
    const contentType = req.headers['content-type'] || 'application/octet-stream'

    if (!isS3Enabled) {
      return res.status(500).json({ error: 'S3 storage client not initialized' })
    }

    await uploadStreamToS3(cleanKey, req, contentLength, contentType)

    return res.status(200).json({ success: true, key: cleanKey })
  } catch (err: any) {
    console.error('[Upload-Direct] Error streaming to vault:', err.message)
    return res.status(500).json({ error: 'Failed to stream file to vault: ' + err.message })
  }
})

// ── Stream media from MinIO vault (zero disk storage, 100% HTTPS proxy) ───────
router.get('/stream/*', (req, res) => {
  const rawKey = (req.params as any)[0] || (req.params as any).key
  if (!rawKey) return res.status(400).send('Key required')
  const cleanKey = String(rawKey).replace(/^\/+/, '')

  const activeTunnel = getTunnelUrl()
  const targetUrl = process.env.S3_DIRECT_LOCAL === 'true'
    ? `${(process.env.S3_ENDPOINT || 'http://svc-store:9000').replace(/\/+$/, '')}/${S3_BUCKET_NAME}/${cleanKey}`
    : activeTunnel
      ? `${activeTunnel}/${S3_BUCKET_NAME}/${cleanKey}`
      : `http://202.74.241.50:8888/${S3_BUCKET_NAME}/${cleanKey}`
  
  const headers: Record<string, string> = {}
  if (req.headers.range) {
    headers['range'] = req.headers.range as string
  }

  const client = targetUrl.startsWith('https://') ? https : http
  let activeUpstreamRes: http.IncomingMessage | null = null
  const upstream = client.get(targetUrl, { headers, timeout: 30000 }, (upstreamRes) => {
    activeUpstreamRes = upstreamRes
    res.status(upstreamRes.statusCode || 200)

    const copyHeaders = [
      'content-type',
      'content-length',
      'content-range',
      'accept-ranges',
      'last-modified',
      'etag'
    ]
    for (const h of copyHeaders) {
      if (upstreamRes.headers[h]) {
        res.setHeader(h, upstreamRes.headers[h]!)
      }
    }
    res.setHeader('Cache-Control', 'public, max-age=86400')
    res.setHeader('Access-Control-Allow-Origin', '*')

    upstreamRes.on('error', (err) => {
      console.error('[Stream] Upstream response error:', err.message)
      if (!res.headersSent) {
        res.status(502).end()
      } else {
        res.end()
      }
    })

    res.on('error', (err) => {
      console.error('[Stream] Client response error:', err.message)
      upstreamRes.destroy()
      upstream.destroy()
    })

    upstreamRes.pipe(res)
  })

  upstream.on('timeout', () => {
    upstream.destroy(new Error('Upstream vault request timed out'))
  })

  upstream.on('error', (err) => {
    if (!res.headersSent) {
      res.status(502).json({ error: 'Failed to stream media from vault: ' + err.message })
    }
  })

  req.on('close', () => {
    if (activeUpstreamRes) {
      activeUpstreamRes.destroy()
    }
    upstream.destroy()
  })
})

// ── Confirm upload after browser PUT to Storj completes ─────────────────────────
router.post('/confirm-upload', authMiddleware, async (req: AuthRequest, res) => {
  try {
    let { s3Key, safeFilename, contentType, size, categoryId, contentTypeId, contentName } = req.body
    if (!s3Key || !safeFilename) {
      return res.status(400).json({ error: 's3Key and safeFilename are required' })
    }
    const ext = path.extname(safeFilename).toLowerCase()
    if (!contentType || contentType === 'application/octet-stream') {
      if (['.mp4', '.m4v'].includes(ext)) contentType = 'video/mp4'
      else if (['.webm'].includes(ext)) contentType = 'video/webm'
      else if (['.jpg', '.jpeg'].includes(ext)) contentType = 'image/jpeg'
      else if (['.png'].includes(ext)) contentType = 'image/png'
      else if (['.gif'].includes(ext)) contentType = 'image/gif'
      else if (['.pdf'].includes(ext)) contentType = 'application/pdf'
      else contentType = contentType || 'application/octet-stream'
    }

    const type = detectMediaType(contentType) || detectMediaType(safeFilename)
    if (!type) return res.status(400).json({ error: 'Unsupported file type' })

    const uploader = await prisma.user.findUnique({
      where: { id: req.user!.id },
      include: {
        subcenter: { include: { circle: true } },
        circle: true,
      },
    })

    const companyId = uploader?.companyId
      || uploader?.circle?.companyId
      || uploader?.subcenter?.circle?.companyId
      || null

    const circleId = uploader?.circleId
      || uploader?.subcenter?.circleId
      || null

    // Enforce uniqueness
    if (contentName && categoryId && contentTypeId) {
      const existing = await prisma.media.findFirst({
        where: { contentName: contentName.trim(), categoryId, contentTypeId },
      })
      if (existing) {
        return res.status(409).json({
          error: `Content name "${contentName}" already exists for this category and type`,
        })
      }
    }

    const data: any = {
      filename: safeFilename,
      url: `/${s3Key}`,
      type,
      size: size || 0,
      uploadedBy: req.user!.id,
      companyId,
      circleId,
    }
    if (categoryId) data.categoryId = categoryId
    if (contentTypeId) data.contentTypeId = contentTypeId
    if (contentName) data.contentName = contentName

    const media = await prisma.media.create({ data })

    // Background AI extraction for documents
    if (type === MEDIA_TYPES.DOCUMENT || type === MEDIA_TYPES.TEXT) {
      generateAIContent(media).catch(e => console.error('Background AI content error:', e))
    }
    // Synchronously extract video duration (~150ms) so new uploads immediately show exact length in schedules
    let durationSec: number | null = media.durationSec ?? null
    if (type === MEDIA_TYPES.VIDEO) {
      durationSec = await extractAndSaveMediaDuration(media.id).catch((e) => {
        console.error('Duration probe error:', e)
        return null
      })
    }
    if (!process.env.WORKER_HMAC_SECRET && (type === MEDIA_TYPES.VIDEO || /\.(pptx|ppt)$/i.test(safeFilename))) {
      transcodeForTV(media.id).catch(e => console.error('Background transcode error:', e))
    }

    await logAction({ userId: req.user!.id, action: 'media.upload.direct', target: `${safeFilename} (${type})` })

    const publicUrl = isS3Enabled
      ? await resolveMediaUrl(s3Key, req)
      : `${process.env.API_URL || 'http://localhost:3001'}/${s3Key}`
    res.status(201).json({ ...media, durationSec, url: publicUrl })
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
})

// ── Multipart Upload: Initialize ─────────────────────────────────────────────
router.post('/multipart/init', authMiddleware, async (req: AuthRequest, res) => {
  try {
    if (!isS3Enabled) {
      return res.status(400).json({ error: 'Direct cloud upload (S3) is not configured on this server.' })
    }
    const { filename, size } = req.body
    let contentType = req.body.contentType
    if (!filename || !size) {
      return res.status(400).json({ error: 'filename and size are required' })
    }
    const ext = path.extname(filename).toLowerCase()
    if (!contentType || contentType === 'application/octet-stream') {
      if (['.mp4', '.m4v'].includes(ext)) contentType = 'video/mp4'
      else if (['.webm'].includes(ext)) contentType = 'video/webm'
      else if (['.jpg', '.jpeg'].includes(ext)) contentType = 'image/jpeg'
      else if (['.png'].includes(ext)) contentType = 'image/png'
      else if (['.gif'].includes(ext)) contentType = 'image/gif'
      else if (['.pdf'].includes(ext)) contentType = 'application/pdf'
      else contentType = contentType || 'application/octet-stream'
    }
    const type = detectMediaType(contentType) || detectMediaType(filename)
    if (!type) return res.status(400).json({ error: 'Unsupported file type' })

    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1e9)
    const safeFilename = 'file-' + uniqueSuffix + ext
    const s3Key = `uploads/${safeFilename}`

    const uploadId = await createMultipartUpload(s3Key, contentType)

    // Part size: 10 MB
    const partSize = 10 * 1024 * 1024
    const totalParts = Math.ceil(size / partSize)
    const partPromises: Promise<{ partNumber: number; url: string }>[] = []

    for (let partNumber = 1; partNumber <= totalParts; partNumber++) {
      partPromises.push(
        generatePresignedPartUrl(s3Key, uploadId, partNumber, 7200, req).then((url) => ({
          partNumber,
          url,
        }))
      )
    }

    const parts = await Promise.all(partPromises)
    res.json({ uploadId, s3Key, safeFilename, partSize, totalParts, parts })
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
})

// ── Multipart Upload: Complete ───────────────────────────────────────────────
router.post('/multipart/complete', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const { uploadId, s3Key, safeFilename, size, categoryId, contentTypeId, contentName, parts } = req.body
    let contentType = req.body.contentType
    if (!uploadId || !s3Key || !safeFilename || !Array.isArray(parts) || parts.length === 0) {
      return res.status(400).json({ error: 'uploadId, s3Key, safeFilename, and parts are required' })
    }
    const ext = path.extname(safeFilename).toLowerCase()
    if (!contentType || contentType === 'application/octet-stream') {
      if (['.mp4', '.m4v'].includes(ext)) contentType = 'video/mp4'
      else if (['.webm'].includes(ext)) contentType = 'video/webm'
      else if (['.jpg', '.jpeg'].includes(ext)) contentType = 'image/jpeg'
      else if (['.png'].includes(ext)) contentType = 'image/png'
      else if (['.gif'].includes(ext)) contentType = 'image/gif'
      else if (['.pdf'].includes(ext)) contentType = 'application/pdf'
      else contentType = contentType || 'application/octet-stream'
    }

    const type = detectMediaType(contentType) || detectMediaType(safeFilename)
    if (!type) return res.status(400).json({ error: 'Unsupported file type' })

    // Finalize with Storj S3
    await completeMultipartUpload(s3Key, uploadId, parts)

    const uploader = await prisma.user.findUnique({
      where: { id: req.user!.id },
      include: {
        subcenter: { include: { circle: true } },
        circle: true,
      },
    })

    const companyId = uploader?.companyId
      || uploader?.circle?.companyId
      || uploader?.subcenter?.circle?.companyId
      || null

    const circleId = uploader?.circleId
      || uploader?.subcenter?.circleId
      || null

    if (contentName && categoryId && contentTypeId) {
      const existing = await prisma.media.findFirst({
        where: { contentName: contentName.trim(), categoryId, contentTypeId },
      })
      if (existing) {
        return res.status(409).json({
          error: `Content name "${contentName}" already exists for this category and type`,
        })
      }
    }

    const data: any = {
      filename: safeFilename,
      url: `/${s3Key}`,
      type,
      size: size || 0,
      uploadedBy: req.user!.id,
      companyId,
      circleId,
    }
    if (categoryId) data.categoryId = categoryId
    if (contentTypeId) data.contentTypeId = contentTypeId
    if (contentName) data.contentName = contentName

    const media = await prisma.media.create({ data })

    if (type === MEDIA_TYPES.DOCUMENT || type === MEDIA_TYPES.TEXT) {
      generateAIContent(media).catch(e => console.error('Background AI content error:', e))
    }
    let durationSec: number | null = media.durationSec ?? null
    if (type === MEDIA_TYPES.VIDEO) {
      durationSec = await extractAndSaveMediaDuration(media.id).catch((e) => {
        console.error('Duration probe error:', e)
        return null
      })
      transcodeForTV(media.id).catch(e => console.error('Background transcode error:', e))
    }

    await logAction({ userId: req.user!.id, action: 'media.upload.multipart', target: `${safeFilename} (${type})` })

    const publicUrl = isS3Enabled
      ? await resolveMediaUrl(s3Key, req)
      : `${process.env.API_URL || 'http://localhost:3001'}/${s3Key}`
    res.status(201).json({ ...media, durationSec, url: publicUrl })
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
})

// ── Multipart Upload: Abort ─────────────────────────────────────────────────
router.post('/multipart/abort', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const { uploadId, s3Key } = req.body
    if (uploadId && s3Key) {
      await abortMultipartUpload(s3Key, uploadId)
    }
    res.json({ success: true })
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
})

// ── Chunked Upload (splits large files into small pieces to bypass proxy buffering) ──

// multer instance for chunks — stored to temp dir, no size limit per chunk
const chunkStorage = multer.diskStorage({
  destination: (req, file, cb) => {
    const tmpDir = path.join(__dirname, '../../uploads/.chunks')
    if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true })
    cb(null, tmpDir)
  },
  filename: (req, file, cb) => {
    // Name: <uploadId>-<chunkIndex>
    const { uploadId, chunkIndex } = req.body
    cb(null, `${uploadId}-${chunkIndex}`)
  },
})
const chunkUpload = multer({ storage: chunkStorage })

// POST /api/media/upload-chunk  — receive one chunk
router.post('/upload-chunk', authMiddleware, chunkUpload.single('chunk'), async (req: AuthRequest, res) => {
  try {
    const { uploadId, chunkIndex, totalChunks } = req.body
    if (!uploadId || chunkIndex === undefined || !totalChunks) {
      return res.status(400).json({ error: 'uploadId, chunkIndex, totalChunks are required' })
    }
    if (!req.file) return res.status(400).json({ error: 'No chunk data' })
    // Chunk saved by diskStorage — just acknowledge
    res.json({ received: true, chunkIndex: Number(chunkIndex) })
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
})

// POST /api/media/upload-chunk/finalize — assemble chunks and create media record
router.post('/upload-chunk/finalize', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const { uploadId, totalChunks, originalFilename, contentType, categoryId, contentTypeId, contentName, totalSize } = req.body
    if (!uploadId || !totalChunks || !originalFilename || !contentType) {
      return res.status(400).json({ error: 'uploadId, totalChunks, originalFilename, contentType are required' })
    }

    const type = detectMediaType(contentType)
    if (!type) return res.status(400).json({ error: 'Unsupported file type' })

    const tmpDir = path.join(__dirname, '../../uploads/.chunks')
    const uploadsDir = path.join(__dirname, '../../uploads')
    if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir, { recursive: true })

    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1e9)
    const ext = path.extname(originalFilename)
    const filename = 'file-' + uniqueSuffix + ext
    const finalPath = path.join(uploadsDir, filename)
    const s3Key = `uploads/${filename}`

    // Assemble chunks in order
    const writeStream = fs.createWriteStream(finalPath)
    for (let i = 0; i < Number(totalChunks); i++) {
      const chunkPath = path.join(tmpDir, `${uploadId}-${i}`)
      if (!fs.existsSync(chunkPath)) {
        return res.status(400).json({ error: `Missing chunk ${i} — upload incomplete` })
      }
      await new Promise<void>((resolve, reject) => {
        const readStream = fs.createReadStream(chunkPath)
        readStream.pipe(writeStream, { end: false })
        readStream.on('end', resolve)
        readStream.on('error', reject)
      })
    }
    writeStream.end()
    await new Promise<void>((resolve, reject) => {
      writeStream.on('finish', resolve)
      writeStream.on('error', reject)
    })

    // Clean up chunk files
    for (let i = 0; i < Number(totalChunks); i++) {
      const chunkPath = path.join(tmpDir, `${uploadId}-${i}`)
      fs.unlink(chunkPath, () => {})
    }

    // Upload to S3 if enabled
    if (isS3Enabled) {
      const buffer = fs.readFileSync(finalPath)
      await uploadToS3(s3Key, buffer, contentType)
      fs.unlink(finalPath, () => {})
    } else {
      // FastStart optimization for MP4
      if (type === MEDIA_TYPES.VIDEO && ext.toLowerCase() === '.mp4') {
        const scriptPaths = [
          '/home/sbmoffic/public_html/api/faststart.py',
          path.join(__dirname, '../../faststart.py'),
          path.join(__dirname, '../../../scripts/faststart.py'),
        ]
        const script = scriptPaths.find(p => fs.existsSync(p))
        if (script) {
          const py = fs.existsSync('/bin/python3') ? '/bin/python3' : 'python3'
          await new Promise<void>((resolve) => {
            exec(`${py} "${script}" "${finalPath}"`, (err) => {
              if (err) console.warn('[FastStart] Warning:', err.message)
              resolve()
            })
          })
        }
      }
    }

    // Resolve uploader hierarchy
    const uploader = await prisma.user.findUnique({
      where: { id: req.user!.id },
      include: { subcenter: { include: { circle: true } }, circle: true },
    })
    const companyId = uploader?.companyId || uploader?.circle?.companyId || uploader?.subcenter?.circle?.companyId || null
    const circleId = uploader?.circleId || uploader?.subcenter?.circleId || null

    // Uniqueness check
    if (contentName && categoryId && contentTypeId) {
      const existing = await prisma.media.findFirst({
        where: { contentName: contentName.trim(), categoryId, contentTypeId },
      })
      if (existing) {
        return res.status(409).json({ error: `Content name "${contentName}" already exists for this category and type` })
      }
    }

    const data: any = {
      filename,
      url: `/${s3Key}`,
      type,
      size: totalSize || 0,
      uploadedBy: req.user!.id,
      companyId,
      circleId,
    }
    if (categoryId) data.categoryId = categoryId
    if (contentTypeId) data.contentTypeId = contentTypeId
    if (contentName) data.contentName = contentName

    const media = await prisma.media.create({ data })

    if (type === MEDIA_TYPES.DOCUMENT || type === MEDIA_TYPES.TEXT) {
      generateAIContent(media).catch(e => console.error('Background AI content error:', e))
    }
    let durationSec: number | null = media.durationSec ?? null
    if (type === MEDIA_TYPES.VIDEO) {
      durationSec = await extractAndSaveMediaDuration(media.id).catch((e) => {
        console.error('Duration probe error:', e)
        return null
      })
      transcodeForTV(media.id).catch(e => console.error('Background transcode error:', e))
    }

    const url = isS3Enabled
      ? getS3PublicUrl(s3Key)
      : `${process.env.API_URL || 'http://localhost:3001'}/${s3Key}`
    res.status(201).json({ ...media, durationSec, url })
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
})

// ── Upload ────────────────────────────────────────────────────────────────────
router.post('/upload', authMiddleware, upload.single('file'), async (req: AuthRequest, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' })

    const mimeType = req.file.mimetype
    const type = detectMediaType(mimeType)
    if (!type) return res.status(400).json({ error: 'Unsupported file type' })

    const { categoryId, contentTypeId, contentName } = req.body

    // Resolve uploader's hierarchy for scoping
    const uploader = await prisma.user.findUnique({
      where: { id: req.user!.id },
      include: {
        subcenter: { include: { circle: true } },
        circle: true,
      },
    })

    const companyId = uploader?.companyId
      || uploader?.circle?.companyId
      || uploader?.subcenter?.circle?.companyId
      || null

    const circleId = uploader?.circleId
      || uploader?.subcenter?.circleId
      || null

    // File is already on disk via diskStorage — use the path multer provided
    const filename = req.file.filename
    const diskFilePath = req.file.path
    const s3Key = `uploads/${filename}`

    // Upload to S3 if enabled, otherwise file is already in the uploads dir
    if (isS3Enabled) {
      const fileBuffer = fs.readFileSync(diskFilePath)
      await uploadToS3(s3Key, fileBuffer, mimeType)
      // Clean up local temp file after S3 upload
      fs.unlink(diskFilePath, () => {})
    } else {
      const filePath = diskFilePath // already saved to uploads/ by multer

      // Automatically optimize MP4 files with FastStart (moov atom at head) for instant web playback
      if (type === MEDIA_TYPES.VIDEO && path.extname(filename).toLowerCase() === '.mp4') {
        const scriptPaths = [
          '/home/sbmoffic/public_html/api/faststart.py',
          path.join(__dirname, '../../faststart.py'),
          path.join(__dirname, '../../../scripts/faststart.py'),
        ]
        const script = scriptPaths.find(p => fs.existsSync(p))
        if (script) {
          const py = fs.existsSync('/bin/python3') ? '/bin/python3' : 'python3'
          await new Promise<void>((resolve) => {
            exec(`${py} "${script}" "${filePath}"`, (err) => {
              if (err) console.warn('[FastStart] Warning:', err.message)
              else console.log('[FastStart] Web streaming optimization complete for', filename)
              resolve()
            })
          })
        }
      }
    }

    const data: any = {
      filename,
      url: `/${s3Key}`,
      type,
      size: req.file.size,
      uploadedBy: req.user!.id,
      companyId,
      circleId,
    }

    if (categoryId) data.categoryId = categoryId
    if (contentTypeId) data.contentTypeId = contentTypeId
    if (contentName) data.contentName = contentName

    // Enforce uniqueness: contentName must be unique within the same category + type
    if (contentName && categoryId && contentTypeId) {
      const existing = await prisma.media.findFirst({
        where: {
          contentName: contentName.trim(),
          categoryId,
          contentTypeId,
        },
      })
      if (existing) {
        return res.status(409).json({
          error: `Content name "${contentName}" already exists for this category and type`,
        })
      }
    }

    const media = await prisma.media.create({ data })

    // Trigger AI content generation in the background during upload
    if (type === MEDIA_TYPES.DOCUMENT || type === MEDIA_TYPES.TEXT) {
      generateAIContent(media).catch(e => console.error('Background AI content error:', e))
    }

    // Synchronously extract video duration (~150ms) before returning upload response
    let durationSec: number | null = media.durationSec ?? null
    if (type === MEDIA_TYPES.VIDEO) {
      durationSec = await extractAndSaveMediaDuration(media.id).catch((e) => {
        console.error('Duration probe error:', e)
        return null
      })
    }
    if (type === MEDIA_TYPES.VIDEO || /\.(pptx|ppt)$/i.test(filename)) {
      transcodeForTV(media.id).catch(e => console.error('Background transcode error:', e))
    }

    const url = isS3Enabled
      ? getPublicFileUrl(s3Key)
      : `${process.env.API_URL || 'http://localhost:3001'}${media.url}`
    res.status(201).json({ ...media, durationSec, url })
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
})

// ── GET all media ─ split into own + public ───────────────────────────────────
router.get('/', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const uploadsDir = path.join(__dirname, '../../uploads')
    const API_URL = process.env.API_URL || 'http://localhost:3001'

    const addUrl = async (m: any) => {
      let url = m.url
      if (url) {
        if (url.includes('/digital-signage-media/') || url.includes('202.74.241.50') || !url.startsWith('http')) {
          url = isS3Enabled ? await resolveMediaUrl(url, req) : `${API_URL}${url}`
        }
      }
      let tvUrl = m.tvUrl
      if (tvUrl) {
        if (tvUrl.includes('/digital-signage-media/') || tvUrl.includes('202.74.241.50') || !tvUrl.startsWith('http')) {
          tvUrl = isS3Enabled ? await resolveMediaUrl(tvUrl, req) : `${API_URL}${tvUrl}`
        }
      }
      return { ...m, url, tvUrl }
    }

    const resolve = async (items: any[]) => {
      return Promise.all(items.map(addUrl))
    }

    const publicMedia = await prisma.media.findMany({
      where: { isPublic: true },
      include: mediaInclude,
      orderBy: { createdAt: 'desc' },
    })

    if (req.user?.role === ROLES.CENTRAL_ADMIN) {
      const own = await prisma.media.findMany({
        include: mediaInclude,
        orderBy: { createdAt: 'desc' },
      })
      return res.json({ own: await resolve(own), public: await resolve(publicMedia) })
    }

    if (req.user?.role === ROLES.COMPANY_ADMIN && req.user.companyId) {
      const own = await prisma.media.findMany({
        where: { companyId: req.user.companyId },
        include: mediaInclude,
        orderBy: { createdAt: 'desc' },
      })
      return res.json({ own: await resolve(own), public: await resolve(publicMedia) })
    }

    if (req.user?.role === ROLES.CIRCLE_ADMIN && req.user.circleId) {
      const own = await prisma.media.findMany({
        where: { circleId: req.user.circleId },
        include: mediaInclude,
        orderBy: { createdAt: 'desc' },
      })
      return res.json({
        own: await resolve(own),
        public: await resolve(publicMedia),
      })
    }

    if (req.user?.role === ROLES.SUBCENTER_ADMIN) {
      const own = await prisma.media.findMany({
        where: { uploadedBy: req.user.id },
        include: mediaInclude,
        orderBy: { createdAt: 'desc' },
      })

      return res.json({
        own: await resolve(own),
        public: await resolve(publicMedia),
      })
    }

    return res.status(403).json({ error: 'Forbidden' })
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
})

// ═══════════════════════════════════════════════════════════════════════════════
//  CATEGORY & CONTENT TYPE ROUTES
// ═══════════════════════════════════════════════════════════════════════════════

function getUserCompanyId(user: AuthRequest['user']): string | null {
  if (!user) return null
  return user.companyId || null
}

// ── Categories ────────────────────────────────────────────────────────────────

// GET /categories — list visible to user (global + own company)
router.get('/categories', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const companyId = getUserCompanyId(req.user)
    const categories = await prisma.mediaCategory.findMany({
      where: {
        OR: [
          { companyId: null },
          { companyId: companyId || undefined },
          { media: { some: { isPublic: true } } },
        ],
      },
      include: {
        _count: { select: { media: true, types: true } },
        types: {
          include: { _count: { select: { media: true } } },
        },
      },
      orderBy: { name: 'asc' },
    })
    res.json(categories)
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
})

// POST /categories — create (Company Admin+)
router.post('/categories', authMiddleware, requireCompanyAdmin, async (req: AuthRequest, res) => {
  try {
    const { name } = req.body
    if (!name || typeof name !== 'string') return res.status(400).json({ error: 'Name is required' })

    const companyId = req.user!.role === ROLES.CENTRAL_ADMIN ? null : (getUserCompanyId(req.user) || null)

    const category = await prisma.mediaCategory.create({
      data: { name: name.trim(), companyId },
    })
    res.status(201).json(category)
  } catch (err: any) {
    if (err.code === 'P2002') return res.status(409).json({ error: 'Category already exists' })
    res.status(500).json({ error: err.message })
  }
})

// DELETE /categories/:id — delete if no media
const handleCategoryDelete = async (req: AuthRequest, res: any) => {
  try {
    const id = req.params.id as string
    const category = await prisma.mediaCategory.findUnique({
      where: { id },
      include: {
        _count: { select: { media: true } },
        types: {
          include: { _count: { select: { media: true } } },
        },
      },
    })
    if (!category) return res.status(404).json({ error: 'Category not found' })

    const typeMediaCount = category.types.reduce((acc, t) => acc + (t._count?.media || 0), 0)
    if (category._count.media > 0 || typeMediaCount > 0) {
      return res.status(409).json({ error: 'Cannot delete category with existing media' })
    }

    // Delete child types first to maintain clean referential integrity
    await prisma.mediaContentType.deleteMany({ where: { categoryId: id } })
    await prisma.mediaCategory.delete({ where: { id } })
    res.json({ message: 'Category deleted' })
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
}

router.delete('/categories/:id', authMiddleware, requireCompanyAdmin, handleCategoryDelete)
router.post('/categories/:id/delete', authMiddleware, requireCompanyAdmin, handleCategoryDelete)

// ── Types ─────────────────────────────────────────────────────────────────────

// GET /categories/:id/types — list types for a category
router.get('/categories/:id/types', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const id = req.params.id as string
    const companyId = getUserCompanyId(req.user)
    const types = await prisma.mediaContentType.findMany({
      where: {
        categoryId: id,
        OR: [
          { companyId: null },
          { companyId: companyId || undefined },
          { media: { some: { isPublic: true } } },
        ],
      },
      include: { _count: { select: { media: true } } },
      orderBy: { name: 'asc' },
    })
    res.json(types)
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
})

// POST /types — create type under category (Company Admin+)
router.post('/types', authMiddleware, requireCompanyAdmin, async (req: AuthRequest, res) => {
  try {
    const { name, categoryId } = req.body
    if (!name || typeof name !== 'string') return res.status(400).json({ error: 'Name is required' })
    if (!categoryId || typeof categoryId !== 'string') return res.status(400).json({ error: 'Category ID is required' })

    const companyId = req.user!.role === ROLES.CENTRAL_ADMIN ? null : (getUserCompanyId(req.user) || null)

    const type = await prisma.mediaContentType.create({
      data: { name: name.trim(), categoryId, companyId },
    })
    res.status(201).json(type)
  } catch (err: any) {
    if (err.code === 'P2002') return res.status(409).json({ error: 'Type already exists in this category' })
    res.status(500).json({ error: err.message })
  }
})

// DELETE /types/:id — delete if no media
const handleTypeDelete = async (req: AuthRequest, res: any) => {
  try {
    const id = req.params.id as string
    const type = await prisma.mediaContentType.findUnique({
      where: { id },
      include: { _count: { select: { media: true } } },
    })
    if (!type) return res.status(404).json({ error: 'Type not found' })

    if (type._count.media > 0) {
      return res.status(409).json({ error: 'Cannot delete type with existing media' })
    }

    await prisma.mediaContentType.delete({ where: { id } })
    res.json({ message: 'Type deleted' })
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
}

router.delete('/types/:id', authMiddleware, requireCompanyAdmin, handleTypeDelete)
router.post('/types/:id/delete', authMiddleware, requireCompanyAdmin, handleTypeDelete)

// ── GET single media ──────────────────────────────────────────────────────────
router.get('/:id', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const media = await prisma.media.findUnique({
      where: { id: req.params.id as string },
      include: mediaInclude,
    })
    if (!media) return res.status(404).json({ error: 'Media not found' })

    const s3Key = media.url.replace(/^\//, '')
    if (isS3Enabled) {
      const exists = await fileExistsInS3(s3Key)
      if (!exists) return res.status(404).json({ error: 'Media file not found in storage' })
    } else {
      const filePath = path.join(__dirname, '../../uploads', media.filename)
      if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'Media file not found on disk' })
    }

    let url = media.url
    if (!media.url?.startsWith('http')) {
      if (isS3Enabled) {
        url = await resolveMediaUrl(s3Key, req)
      } else {
        url = `${process.env.API_URL || 'http://localhost:3001'}${media.url}`
      }
    }
    res.json({ ...media, url })
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
})

// ── PATCH /:id/publish & POST /:id/publish ────────────────────────────────────
const handleMediaPublish = async (req: AuthRequest, res: any) => {
  try {
    const { id } = req.params as { id: string }
    const { isPublic } = req.body

    const media = await prisma.media.findUnique({ where: { id } })
    if (!media) return res.status(404).json({ error: 'Media not found' })

    const role = req.user!.role
    if (role === ROLES.SUBCENTER_ADMIN) {
      return res.status(403).json({ error: 'Subcenter admins cannot publish media' })
    }

    let publishedBy = 'COMPANY'
    if (role === ROLES.CIRCLE_ADMIN) {
      if (media.circleId !== req.user!.circleId) {
        return res.status(403).json({ error: 'Media is not in your circle' })
      }
      publishedBy = 'CIRCLE'
    } else if (role === ROLES.COMPANY_ADMIN) {
      if (media.companyId !== req.user!.companyId) {
        return res.status(403).json({ error: 'Media is not in your company' })
      }
      publishedBy = 'COMPANY'
    }

    const updated = await prisma.media.update({
      where: { id },
      data: {
        isPublic: isPublic !== false,
        publishedBy: isPublic !== false ? publishedBy : 'SUBCENTER',
      },
    })

    await logAction({
      userId: req.user!.id,
      action: 'PUBLISH_MEDIA',
      target: `Media:${id}`,
      changes: { isPublic: updated.isPublic, publishedBy: updated.publishedBy },
      ipAddress: req.ip,
    })

    let url = updated.url
    if (!updated.url?.startsWith('http')) {
      if (isS3Enabled) {
        url = await resolveMediaUrl(updated.url.replace(/^\//, ''), req)
      } else {
        url = `${process.env.API_URL || 'http://localhost:3001'}${updated.url}`
      }
    }
    res.json({ ...updated, url })
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
}

router.patch('/:id/publish', authMiddleware, handleMediaPublish)
router.post('/:id/publish', authMiddleware, handleMediaPublish)

// ── DELETE media & POST /:id/delete ──────────────────────────────────────────
const handleMediaDelete = async (req: AuthRequest, res: any) => {
  try {
    const id = req.params.id as string
    const media = await prisma.media.findUnique({ where: { id } })
    if (!media) return res.status(404).json({ error: 'Media not found' })

    if (
      req.user?.role === ROLES.SUBCENTER_ADMIN &&
      media.uploadedBy !== req.user.id
    ) {
      return res.status(403).json({ error: 'Forbidden' })
    }
    if (
      req.user?.role === ROLES.CIRCLE_ADMIN &&
      media.circleId !== req.user.circleId
    ) {
      return res.status(403).json({ error: 'Forbidden: cannot delete media outside your circle' })
    }
    if (
      req.user?.role === ROLES.COMPANY_ADMIN &&
      media.companyId !== req.user.companyId
    ) {
      return res.status(403).json({ error: 'Forbidden: cannot delete media outside your company' })
    }

    // Check for dependent schedules (legacy mediaId OR ScheduleMediaItem playlist entries)
    const dependentSchedules = await prisma.scheduleItem.findMany({
      where: {
        OR: [
          { mediaId: id },
          { items: { some: { mediaId: id } } },
        ],
      },
      include: {
        items: { orderBy: { sortOrder: 'asc' } },
        deviceIds: { select: { id: true } },
      },
    })
    const scheduleCount = dependentSchedules.length
    if (scheduleCount > 0) {
      const force = req.query.force === 'true'
      if (!force) {
        return res.status(409).json({
          error: `Cannot delete media — it is used in ${scheduleCount} schedule(s). Remove from schedules first, or use Force Delete.`,
          scheduleCount,
          canForceDelete: true,
        })
      }
      // Force delete: remove only this media slot from multi-item schedules; delete schedule only if last item
      const affectedDeviceIds = new Set<string>()
      await prisma.$transaction(async (tx) => {
        for (const sched of dependentSchedules) {
          for (const d of sched.deviceIds) affectedDeviceIds.add(d.id)
          const remaining = sched.items.filter((it) => it.mediaId !== id)
          if (remaining.length > 0) {
            await tx.scheduleMediaItem.deleteMany({
              where: { scheduleId: sched.id, mediaId: id },
            })
            for (let idx = 0; idx < remaining.length; idx++) {
              if (remaining[idx].sortOrder !== idx) {
                await tx.scheduleMediaItem.update({
                  where: { id: remaining[idx].id },
                  data: { sortOrder: idx },
                })
              }
            }
            if (sched.mediaId === id) {
              await tx.scheduleItem.update({
                where: { id: sched.id },
                data: { mediaId: remaining[0].mediaId },
              })
            }
          } else {
            await tx.scheduleItem.delete({ where: { id: sched.id } })
          }
        }
      })
      if (ioInstance) {
        for (const dId of affectedDeviceIds) {
          ioInstance.to(`device:${dId}`).emit('SYNC_CONTENT')
        }
      }
    }

    await logAction({
      userId: req.user!.id,
      action: 'DELETE_MEDIA',
      target: `Media:${id}`,
      changes: { filename: media.filename },
      ipAddress: req.ip,
    })

    if (isS3Enabled) {
      try {
        await deleteFromS3(media.url.replace(/^\//, ''))
      } catch (s3Err: any) {
        console.warn(`[Media] S3 delete skipped or unreachable (${media.url}):`, s3Err.message)
      }
      if (media.tvUrl) {
        try {
          await deleteFromS3(media.tvUrl.replace(/^\//, ''))
        } catch (s3Err: any) {
          console.warn(`[Media] S3 tvUrl delete skipped or unreachable (${media.tvUrl}):`, s3Err.message)
        }
      }
    } else {
      const filePath = path.join(__dirname, '../../uploads', media.filename)
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath)
      if (media.tvFilename) {
        const tvPath = path.join(__dirname, '../../uploads', media.tvFilename)
        if (fs.existsSync(tvPath)) fs.unlinkSync(tvPath)
      }
    }

    await prisma.media.delete({ where: { id } })
    res.json({ message: 'Media deleted' })
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
}

router.delete('/:id', authMiddleware, handleMediaDelete)
router.post('/:id/delete', authMiddleware, handleMediaDelete)


// POST /api/media/transcode-existing — retroactively transcode all existing videos
router.post('/transcode-existing', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const videos = await prisma.media.findMany({
      where: { type: 'VIDEO', tvFilename: null },
    })
    console.log(`[Transcode] Retroactive: ${videos.length} videos queued`)
    // Process sequentially to avoid overwhelming the server
    let processed = 0
    for (const media of videos) {
      try {
        await transcodeForTV(media.id)
        processed++
      } catch (e: any) {
        console.error(`[Transcode] Failed for ${media.id}:`, e.message)
      }
    }
    res.json({ message: `Transcoded ${processed} of ${videos.length} videos` })
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
})

export { router as mediaRouter }
