import fs from 'fs'
import path from 'path'
import {
  S3Client,
  PutObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  CreateBucketCommand,
  PutBucketPolicyCommand,
  PutBucketCorsCommand,
  CreateMultipartUploadCommand,
  UploadPartCommand,
  CompleteMultipartUploadCommand,
  AbortMultipartUploadCommand,
} from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import { mediaUploadsTotal, mediaDownloadsTotal } from './metrics'

const TUNNEL_CACHE_FILE = path.join(process.cwd(), '.tunnel_url')

let activeTunnelUrl: string | null = null

// Initialize cached tunnel URL from disk on module load
try {
  if (fs.existsSync(TUNNEL_CACHE_FILE)) {
    const saved = fs.readFileSync(TUNNEL_CACHE_FILE, 'utf8').trim()
    if (saved.startsWith('https://')) {
      activeTunnelUrl = saved.replace(/\/+$/, '')
      console.log('[S3] Restored active HTTPS tunnel URL from persistent cache:', activeTunnelUrl)
    }
  }
} catch (e) {
  // Ignore filesystem cache read error
}

if (!activeTunnelUrl && process.env.S3_TUNNEL_URL && process.env.S3_TUNNEL_URL.startsWith('https://')) {
  activeTunnelUrl = process.env.S3_TUNNEL_URL.replace(/\/+$/, '')
}

export function setTunnelUrl(url: string | null) {
  if (process.env.S3_DIRECT_LOCAL === 'true') {
    activeTunnelUrl = null
    return
  }
  activeTunnelUrl = url ? url.replace(/\/+$/, '') : null
  console.log('[S3] Updated active HTTPS tunnel URL:', activeTunnelUrl)
  if (activeTunnelUrl) {
    try {
      fs.writeFileSync(TUNNEL_CACHE_FILE, activeTunnelUrl, 'utf8')
    } catch (e) {
      // Ignore cache write error
    }
  }
}

export function getTunnelUrl(): string | null {
  if (process.env.S3_DIRECT_LOCAL === 'true') return null
  return activeTunnelUrl
}

const endpoint = process.env.S3_ENDPOINT || 'http://202.74.241.50:8888'
const publicEndpoint = process.env.S3_PUBLIC_ENDPOINT || endpoint
const region = process.env.S3_REGION || 'us-east-1'
const accessKeyId = process.env.S3_ACCESS_KEY_ID || 'storeadmin'
const secretAccessKey = process.env.S3_SECRET_ACCESS_KEY || 'MinioVault#edc376e29ae4fcd3ba22fb2f61ca9387'
export const S3_BUCKET_NAME = process.env.S3_BUCKET_NAME || 'digital-signage-media'
const forcePathStyle = process.env.S3_FORCE_PATH_STYLE !== 'false'

export const isS3Enabled = true

export const s3Client = isS3Enabled
  ? new S3Client({
      endpoint: endpoint!,
      region,
      credentials: { accessKeyId: accessKeyId!, secretAccessKey: secretAccessKey! },
      forcePathStyle,
    })
  : null

export function getPresignClient(req?: any): S3Client {
  const isHttps = req?.headers?.['x-forwarded-proto'] === 'https' ||
    req?.headers?.['x-client-proto'] === 'https' ||
    req?.headers?.origin?.includes('dash.sbmoffice.net') ||
    req?.headers?.referer?.includes('dash.sbmoffice.net') ||
    (process.env.API_URL && process.env.API_URL.startsWith('https://')) ||
    true

  const clientEndpoint = (isHttps && activeTunnelUrl) ? activeTunnelUrl : publicEndpoint

  return new S3Client({
    endpoint: clientEndpoint!,
    region,
    credentials: { accessKeyId: accessKeyId!, secretAccessKey: secretAccessKey! },
    forcePathStyle,
  })
}

export const presignS3Client = isS3Enabled ? getPresignClient() : null

export async function uploadToS3(
  key: string,
  buffer: Buffer,
  contentType: string
): Promise<string> {
  const client = s3Client
  if (!client) throw new Error('S3 is not configured')
  await client.send(
    new PutObjectCommand({
      Bucket: S3_BUCKET_NAME,
      Key: key,
      Body: buffer,
      ContentType: contentType,
    })
  )
  mediaUploadsTotal.inc()
  return key
}

export async function uploadStreamToS3(
  key: string,
  stream: any,
  contentLength?: number,
  contentType = 'application/octet-stream'
): Promise<string> {
  const client = s3Client
  if (!client) throw new Error('S3 is not configured')
  await client.send(
    new PutObjectCommand({
      Bucket: S3_BUCKET_NAME,
      Key: key,
      Body: stream,
      ContentLength: contentLength && contentLength > 0 ? contentLength : undefined,
      ContentType: contentType,
    })
  )
  mediaUploadsTotal.inc()
  return key
}

export async function setupS3Bucket(): Promise<void> {
  if (!s3Client) return
  try {
    await s3Client.send(new CreateBucketCommand({ Bucket: S3_BUCKET_NAME }))
    console.log(`[S3] Created bucket: ${S3_BUCKET_NAME}`)
  } catch (err: any) {
    if (err.name === 'BucketAlreadyOwnedByYou' || err.name === 'BucketAlreadyExists') {
      console.log(`[S3] Bucket already exists: ${S3_BUCKET_NAME}`)
    } else {
      console.error('[S3] Failed to create bucket:', err.message)
    }
  }

  try {
    const policy = {
      Version: '2012-10-17',
      Statement: [
        {
          Effect: 'Allow',
          Principal: '*',
          Action: 's3:GetObject',
          Resource: `arn:aws:s3:::${S3_BUCKET_NAME}/*`,
        },
      ],
    }
    await s3Client.send(
      new PutBucketPolicyCommand({
        Bucket: S3_BUCKET_NAME,
        Policy: JSON.stringify(policy),
      })
    )
    console.log(`[S3] Bucket ${S3_BUCKET_NAME} is now public-read`)
  } catch (err: any) {
    console.error('[S3] Failed to set bucket policy:', err.message)
  }
}

function getRequestHost(req: any): string | null {
  const forwardedHost = req.headers['x-forwarded-host']
  if (forwardedHost) {
    return String(forwardedHost).split(':')[0]
  }
  const host = req.headers.host
  if (host) {
    return String(host).split(':')[0]
  }
  return null
}

export function getPublicFileUrl(key: string, req?: any): string {
  const isDevice = Boolean(req?.device || req?.headers?.['x-device-token'])
  let cleanKey = key.replace(/^\/+/, '')
  if (cleanKey.includes('/digital-signage-media/')) {
    cleanKey = cleanKey.split('/digital-signage-media/')[1]
  }

  if (process.env.S3_DIRECT_LOCAL === 'true') {
    const base = (process.env.S3_PUBLIC_ENDPOINT || publicEndpoint || endpoint).replace(/\/+$/, '')
    return `${base}/${S3_BUCKET_NAME}/${cleanKey}`
  }

  // Devices (Android TV): use direct VM MinIO endpoint or tunnel
  if (isDevice) {
    let base = process.env.S3_PUBLIC_ENDPOINT || publicEndpoint || endpoint || 'http://202.74.241.50:8888'
    if (base.includes('localhost') && req) {
      const actualHost = getRequestHost(req)
      if (actualHost && actualHost !== 'localhost' && actualHost !== '127.0.0.1') {
        base = base.replace(/localhost/, actualHost)
      }
    }
    return `${base}/${S3_BUCKET_NAME}/${cleanKey}`
  }

  // Web CMS / Browser users: ALWAYS use HTTPS (Cloudflare Tunnel or Backend Stream Proxy)
  if (activeTunnelUrl) {
    return `${activeTunnelUrl}/${S3_BUCKET_NAME}/${cleanKey}`
  }

  const apiBase = (process.env.API_URL || 'https://api.sbmoffice.net').replace(/\/+$/, '')
  return `${apiBase}/api/media/stream/${cleanKey}`
}

export function resolvePublicUrl(url: string, req?: any): string {
  if (!url || !url.includes('localhost') || !req) return url

  const actualHost = getRequestHost(req)
  if (!actualHost || actualHost === 'localhost' || actualHost === '127.0.0.1') return url

  return url.replace(/localhost/, actualHost)
}

export async function getSignedFileUrl(key: string, expiresIn = 604800): Promise<string> {
  if (!s3Client) return getPublicFileUrl(key)
  const command = new GetObjectCommand({ Bucket: S3_BUCKET_NAME, Key: key })
  mediaDownloadsTotal.inc()
  return getSignedUrl(s3Client, command, { expiresIn })
}

/**
 * Returns an accessible URL for a media file stored in the Linux VM MinIO vault.
 */
export async function resolveMediaUrl(key: string, req?: any): Promise<string> {
  let cleanKey = key.replace(/^\/+/, '')
  if (cleanKey.includes('/digital-signage-media/')) {
    cleanKey = cleanKey.split('/digital-signage-media/')[1]
  }
  return getPublicFileUrl(cleanKey, req)
}

/**
 * Generate a pre-signed PUT URL so the browser can upload directly to S3/Tebi
 * without routing through the Node.js/PHP proxy.
 * expiresIn: seconds until the URL expires (default 30 minutes)
 */
export async function generatePresignedUploadUrl(
  key: string,
  contentType: string,
  expiresIn = 1800,
  req?: any
): Promise<string> {
  const isHttps = req?.headers?.['x-forwarded-proto'] === 'https' ||
    req?.headers?.['x-client-proto'] === 'https' ||
    req?.headers?.origin?.includes('dash.sbmoffice.net') ||
    req?.headers?.referer?.includes('dash.sbmoffice.net') ||
    (process.env.API_URL && process.env.API_URL.startsWith('https://')) ||
    true

  if (isHttps && !activeTunnelUrl) {
    const apiBase = (process.env.API_URL || 'https://api.sbmoffice.net').replace(/\/+$/, '')
    return `${apiBase}/api/media/upload-direct/${key}`
  }

  const client = getPresignClient(req)
  const command = new PutObjectCommand({
    Bucket: S3_BUCKET_NAME,
    Key: key,
    ContentType: contentType,
  })
  return getSignedUrl(client, command, { expiresIn })
}

/**
 * Initialize an S3 Multipart Upload
 */
export async function createMultipartUpload(
  key: string,
  contentType: string
): Promise<string> {
  if (!s3Client) throw new Error('S3 is not configured')
  const res = await s3Client.send(
    new CreateMultipartUploadCommand({
      Bucket: S3_BUCKET_NAME,
      Key: key,
      ContentType: contentType,
    })
  )
  if (!res.UploadId) throw new Error('Failed to create multipart upload')
  return res.UploadId
}

/**
 * Generate a presigned PUT URL for a specific part in a multipart upload
 */
export async function generatePresignedPartUrl(
  key: string,
  uploadId: string,
  partNumber: number,
  expiresIn = 7200,
  req?: any
): Promise<string> {
  const client = getPresignClient(req)
  const command = new UploadPartCommand({
    Bucket: S3_BUCKET_NAME,
    Key: key,
    UploadId: uploadId,
    PartNumber: partNumber,
  })
  return getSignedUrl(client, command, { expiresIn })
}

/**
 * Finalize and complete an S3 Multipart Upload
 */
export async function completeMultipartUpload(
  key: string,
  uploadId: string,
  parts: Array<{ PartNumber: number; ETag: string }>
): Promise<void> {
  if (!s3Client) throw new Error('S3 is not configured')
  // S3 requires parts sorted by PartNumber ascending and ETags properly quoted
  const sortedParts = [...parts]
    .sort((a, b) => a.PartNumber - b.PartNumber)
    .map((p) => ({
      PartNumber: p.PartNumber,
      ETag: p.ETag.startsWith('"') && p.ETag.endsWith('"')
        ? p.ETag
        : `"${p.ETag.replace(/^"+|"+$/g, '')}"`,
    }))
  await s3Client.send(
    new CompleteMultipartUploadCommand({
      Bucket: S3_BUCKET_NAME,
      Key: key,
      UploadId: uploadId,
      MultipartUpload: {
        Parts: sortedParts,
      },
    })
  )
  mediaUploadsTotal.inc()
}

/**
 * Abort a multipart upload and clean up all uploaded parts
 */
export async function abortMultipartUpload(
  key: string,
  uploadId: string
): Promise<void> {
  if (!s3Client) return
  try {
    await s3Client.send(
      new AbortMultipartUploadCommand({
        Bucket: S3_BUCKET_NAME,
        Key: key,
        UploadId: uploadId,
      })
    )
  } catch (err: any) {
    console.warn('[S3] Abort multipart upload warning:', err.message)
  }
}

/**
 * Return the public URL for an object on any S3-compatible provider.
 * Virtual-hosted style: https://<endpoint>/<bucket>/<key>
 */
export function getS3PublicUrl(key: string): string {
  const ep = process.env.S3_ENDPOINT || 'https://s3.amazonaws.com'
  const bucket = S3_BUCKET_NAME
  return `${ep}/${bucket}/${key}`
}

/**
 * Configure CORS on the bucket to allow direct browser PUT uploads.
 * Call once during server startup when S3 is enabled.
 */
export async function setupBucketCors(): Promise<void> {
  if (!s3Client) return
  try {
    await s3Client.send(
      new PutBucketCorsCommand({
        Bucket: S3_BUCKET_NAME,
        CORSConfiguration: {
          CORSRules: [
            {
              AllowedOrigins: ['*'],
              AllowedMethods: ['GET', 'PUT', 'POST', 'HEAD'],
              AllowedHeaders: ['*'],
              ExposeHeaders: ['ETag'],
              MaxAgeSeconds: 3600,
            },
          ],
        },
      })
    )
    console.log('[S3] CORS configured for direct browser uploads')
  } catch (err: any) {
    console.warn('[S3] CORS setup warning:', err.message)
  }
}

export async function downloadFromS3(key: string): Promise<Buffer> {
  if (!s3Client) throw new Error('S3 is not configured')
  const command = new GetObjectCommand({ Bucket: S3_BUCKET_NAME, Key: key })
  mediaDownloadsTotal.inc()
  const response = await s3Client.send(command)
  const chunks: Buffer[] = []
  for await (const chunk of response.Body as any) {
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

export async function deleteFromS3(key: string): Promise<void> {
  if (!s3Client) throw new Error('S3 is not configured')
  await s3Client.send(new DeleteObjectCommand({ Bucket: S3_BUCKET_NAME, Key: key }))
}

export async function fileExistsInS3(key: string): Promise<boolean> {
  if (!s3Client) return false
  try {
    await s3Client.send(new HeadObjectCommand({ Bucket: S3_BUCKET_NAME, Key: key }))
    return true
  } catch {
    return false
  }
}
