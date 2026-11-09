import { spawn } from 'child_process'
import path from 'path'
import fs from 'fs'
import os from 'os'
import { prisma } from './prisma'
import { isS3Enabled, uploadToS3, S3_BUCKET_NAME, s3Client } from './s3'
import { DeleteObjectCommand } from '@aws-sdk/client-s3'

const TV_PROFILE = {
  scale: '-2:720',      // 720p, auto width
  videoCodec: 'libx264',
  profile: 'main',
  level: '4.1',
  preset: 'fast',
  crf: '23',
  maxrate: '5M',
  bufsize: '10M',
  audioCodec: 'aac',
  audioBitrate: '128k',
}

function ffmpegTranscode(inputPath: string, outputPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const args = [
      '-i', inputPath,
      '-map', '0:v:0',
      '-map', '0:a:0?',
      '-vf', 'scale=-2:720',
      '-c:v', 'libx264',
      '-threads', '1',
      '-preset', 'veryfast',
      '-crf', '26',
      '-c:a', 'aac',
      '-b:a', '96k',
      '-movflags', '+faststart',
      '-y',
      outputPath,
    ]

    console.log('[Transcode] Starting FFmpeg:', args.join(' '))
    const startTime = Date.now()
    const proc = spawn('ffmpeg', args, { stdio: 'pipe' })

    let stderr = ''
    proc.stderr.on('data', (data) => { stderr += data.toString() })

    proc.on('close', (code) => {
      const elapsed = ((Date.now() - startTime) / 1000).toFixed(1)
      if (code === 0) {
        console.log(`[Transcode] Done in ${elapsed}s: ${outputPath}`)
        resolve()
      } else {
        console.error(`[Transcode] FFmpeg failed (code ${code}):`, stderr.slice(-500))
        reject(new Error(`FFmpeg exited with code ${code}`))
      }
    })

    proc.on('error', (err) => {
      console.error('[Transcode] FFmpeg spawn error:', err.message)
      reject(err)
    })
  })
}

async function downloadFromS3(s3Key: string, localPath: string): Promise<void> {
  if (!s3Client) throw new Error('S3 not configured')
  const { GetObjectCommand } = await import('@aws-sdk/client-s3')
  const res = await s3Client.send(new GetObjectCommand({
    Bucket: S3_BUCKET_NAME,
    Key: s3Key,
  }))
  if (!res.Body) throw new Error('Empty S3 response body')
  const chunks: Buffer[] = []
  for await (const chunk of res.Body as any) {
    chunks.push(Buffer.from(chunk))
  }
  fs.writeFileSync(localPath, Buffer.concat(chunks))
}

function pptxToMp4Transcode(inputPath: string, outputPath: string, tmpDir: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const loProc = spawn('libreoffice', ['--headless', '--convert-to', 'pdf', '--outdir', tmpDir, inputPath], { stdio: 'pipe' })
    loProc.on('close', (loCode) => {
      if (loCode !== 0) return reject(new Error(`LibreOffice exited with code ${loCode}`))
      const pdfFile = fs.readdirSync(tmpDir).find(f => f.endsWith('.pdf'))
      if (!pdfFile) return reject(new Error('PDF output not found after LibreOffice conversion'))
      const pdfPath = path.join(tmpDir, pdfFile)
      const slidePrefix = path.join(tmpDir, 'slide')
      const ppmProc = spawn('pdftoppm', ['-png', '-r', '150', pdfPath, slidePrefix], { stdio: 'pipe' })
      ppmProc.on('close', (ppmCode) => {
        if (ppmCode !== 0) return reject(new Error(`pdftoppm exited with code ${ppmCode}`))
        const pngs = fs.readdirSync(tmpDir).filter(f => f.startsWith('slide-') && f.endsWith('.png')).sort()
        if (pngs.length === 0) return reject(new Error('No slide PNGs generated from PDF'))
        pngs.forEach((f, idx) => {
          fs.renameSync(path.join(tmpDir, f), path.join(tmpDir, `frame_${idx + 1}.png`))
        })
        const ffArgs = [
          '-y',
          '-framerate', '1/6',
          '-i', path.join(tmpDir, 'frame_%d.png'),
          '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2,fps=25,format=yuv420p',
          '-c:v', 'libx264',
          '-profile:v', 'main',
          '-level', '4.0',
          '-crf', '22',
          '-movflags', '+faststart',
          outputPath,
        ]
        const ffProc = spawn('ffmpeg', ffArgs, { stdio: 'pipe' })
        ffProc.on('close', (ffCode) => {
          if (ffCode === 0) resolve()
          else reject(new Error(`FFmpeg slideshow exited with code ${ffCode}`))
        })
        ffProc.on('error', reject)
      })
      ppmProc.on('error', reject)
    })
    loProc.on('error', reject)
  })
}

export async function transcodeForTV(mediaId: string): Promise<void> {
  const media = await prisma.media.findUnique({ where: { id: mediaId } })
  if (!media) {
    console.warn('[Transcode] Media not found:', mediaId)
    return
  }
  const ext = path.extname(media.filename).toLowerCase()
  const isPptx = ext === '.pptx' || ext === '.ppt'
  if (media.type !== 'VIDEO' && !isPptx) {
    console.log('[Transcode] Skip non-video/non-pptx:', media.filename)
    return
  }
  if (media.tvFilename) {
    console.log('[Transcode] Already has TV version:', media.tvFilename)
    return
  }

  const originalKey = media.url.replace(/^\//, '')
  const baseFilename = isPptx ? media.filename.replace(/\.(pptx|ppt)$/i, '.mp4') : media.filename
  const tvFilename = `tv-${baseFilename}`
  const tvS3Key = `uploads/${tvFilename}`
  const tvUrl = `/${tvS3Key}`

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-transcode-'))
  const inputPath = path.join(tmpDir, 'input' + ext)
  const outputPath = path.join(tmpDir, tvFilename)

  try {
    // Download original to temp
    if (isS3Enabled) {
      await downloadFromS3(originalKey, inputPath)
    } else {
      const localOriginal = path.join(__dirname, '../../uploads', media.filename)
      if (!fs.existsSync(localOriginal)) {
        throw new Error(`Original file not found: ${localOriginal}`)
      }
      fs.copyFileSync(localOriginal, inputPath)
    }

    // Transcode
    if (isPptx) {
      await pptxToMp4Transcode(inputPath, outputPath, tmpDir)
    } else {
      await ffmpegTranscode(inputPath, outputPath)
    }

    // Upload TV version
    if (isS3Enabled) {
      const buffer = fs.readFileSync(outputPath)
      await uploadToS3(tvS3Key, buffer, 'video/mp4')
    } else {
      const tvDir = path.join(__dirname, '../../uploads')
      if (!fs.existsSync(tvDir)) fs.mkdirSync(tvDir, { recursive: true })
      fs.copyFileSync(outputPath, path.join(tvDir, tvFilename))
    }

    // Update DB
    await prisma.media.update({
      where: { id: mediaId },
      data: { tvFilename, tvUrl },
    })

    console.log('[Transcode] TV version created:', tvFilename)
  } catch (err: any) {
    console.error('[Transcode] Failed:', err.message)
    // Clean up partial TV file if it exists
    try {
      if (isS3Enabled && s3Client) {
        await s3Client.send(new DeleteObjectCommand({ Bucket: S3_BUCKET_NAME, Key: tvS3Key }))
      } else {
        const localTv = path.join(__dirname, '../../uploads', tvFilename)
        if (fs.existsSync(localTv)) fs.unlinkSync(localTv)
      }
    } catch {}
    throw err
  } finally {
    // Clean up temp files
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    } catch {}
  }
}

export async function transcodeExistingVideos(): Promise<void> {
  const videos = await prisma.media.findMany({
    where: { type: 'VIDEO', tvFilename: null },
  })
  console.log(`[Transcode] Found ${videos.length} existing videos to transcode`)
  for (const media of videos) {
    try {
      await transcodeForTV(media.id)
    } catch (e: any) {
      console.error(`[Transcode] Failed for ${media.id}:`, e.message)
    }
  }
}
