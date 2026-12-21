import { execFile } from 'child_process'
import path from 'path'
import fs from 'fs'
import { prisma } from './prisma'
import { isS3Enabled } from './s3'

export function probeMediaDurationSec(target: string): Promise<number | null> {
  return new Promise((resolve) => {
    execFile(
      'ffprobe',
      [
        '-v',
        'error',
        '-show_entries',
        'format=duration',
        '-of',
        'default=noprint_wrappers=1:nokey=1',
        target,
      ],
      { timeout: 15000 },
      (err, stdout) => {
        if (err) {
          console.warn(`[Duration] ffprobe failed for ${target}:`, err.message)
          return resolve(null)
        }
        const parsed = parseFloat(String(stdout || '').trim())
        if (!Number.isFinite(parsed) || parsed <= 0) return resolve(null)
        resolve(Math.max(1, Math.round(parsed)))
      }
    )
  })
}

export function resolveInternalMediaTarget(media: {
  filename: string
  url: string
  tvUrl?: string | null
  tvFilename?: string | null
}): string | null {
  const sourceUrl = media.tvUrl || media.url
  if (!sourceUrl) return null

  if (isS3Enabled) {
    const endpoint = (process.env.S3_ENDPOINT || 'http://svc-store:9000').replace(/\/$/, '')
    const bucket = process.env.S3_BUCKET || 'digital-signage-media'
    let key = sourceUrl
    if (key.includes(`/${bucket}/`)) {
      key = key.split(`/${bucket}/`)[1]
    } else if (key.startsWith('http://') || key.startsWith('https://')) {
      try {
        key = new URL(key).pathname.replace(/^\//, '')
      } catch {
        key = key.replace(/^\/+/, '')
      }
    } else {
      key = key.replace(/^\/+/, '')
    }
    return `${endpoint}/${bucket}/${key}`
  }

  const localName = media.tvFilename || media.filename
  const localPath = path.join(__dirname, '../../uploads', localName)
  if (fs.existsSync(localPath)) return localPath
  return sourceUrl.startsWith('http') ? sourceUrl : null
}

export async function extractAndSaveMediaDuration(mediaId: string): Promise<number | null> {
  try {
    const media = await prisma.media.findUnique({
      where: { id: mediaId },
      select: { id: true, type: true, filename: true, url: true, tvUrl: true, tvFilename: true, durationSec: true },
    })
    if (!media || String(media.type).toUpperCase() !== 'VIDEO') return null

    const target = resolveInternalMediaTarget(media)
    if (!target) return null

    const durationSec = await probeMediaDurationSec(target)
    if (durationSec && durationSec !== media.durationSec) {
      await prisma.media.update({
        where: { id: media.id },
        data: { durationSec },
      })
      console.log(`[Duration] Saved durationSec=${durationSec}s for media ${media.id}`)
    }
    return durationSec
  } catch (err: any) {
    console.warn(`[Duration] Error extracting duration for ${mediaId}:`, err.message)
    return null
  }
}
