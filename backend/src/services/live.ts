import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import { prisma } from './prisma'
import { ioInstance } from './socket'
import { uploadStreamToS3 } from './s3'
import { extractAndSaveMediaDuration } from './mediaDuration'
import { logAction } from './audit'
import { MEDIA_TYPES, ROLES } from '../types'

export const LIVE_PUBLIC_ORIGIN = (
  process.env.LIVE_PUBLIC_ORIGIN || 'https://live.sbmoffice.net:8888'
).replace(/\/+$/, '')

export const LIVE_SERVER_INTERNAL_URL = (
  process.env.LIVE_SERVER_INTERNAL_URL || 'http://svc-live:8080'
).replace(/\/+$/, '')

export const LIVE_RECORDINGS_DIR =
  process.env.LIVE_RECORDINGS_DIR || '/app/live-recordings'

export const LIVE_UPLINK_MBPS = Number(process.env.LIVE_UPLINK_MBPS || 41)

export const STUDIO_TICKET_TTL_MS = 30_000

const studioTickets = new Map<string, { userId: string; expiresAt: number }>()

function pruneExpiredTickets() {
  const now = Date.now()
  for (const [k, v] of studioTickets.entries()) {
    if (v.expiresAt <= now) {
      studioTickets.delete(k)
    }
  }
}

export function mintStudioTicket(userId: string): string {
  pruneExpiredTickets()
  const ticket = crypto.randomBytes(32).toString('hex')
  studioTickets.set(ticket, {
    userId,
    expiresAt: Date.now() + STUDIO_TICKET_TTL_MS,
  })
  return ticket
}

export function consumeStudioTicket(ticket: string): string | null {
  pruneExpiredTickets()
  if (!ticket || typeof ticket !== 'string') return null
  const entry = studioTickets.get(ticket)
  if (!entry) return null
  studioTickets.delete(ticket)
  if (entry.expiresAt <= Date.now()) return null
  return entry.userId
}

export function verifyLiveInternalSecret(headerVal: unknown): boolean {
  const secret = process.env.LIVE_INTERNAL_SECRET || ''
  if (!secret || typeof headerVal !== 'string' || !headerVal) return false
  const a = Buffer.from(headerVal)
  const b = Buffer.from(secret)
  if (a.length !== b.length) return false
  return crypto.timingSafeEqual(a, b)
}

export function hashPublishToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex')
}

export function verifyPublishTokenHash(token: string, expectedHash: string): boolean {
  if (!token || !expectedHash) return false
  const computed = Buffer.from(hashPublishToken(token), 'hex')
  let expected: Buffer
  try {
    expected = Buffer.from(expectedHash, 'hex')
  } catch {
    return false
  }
  if (computed.length !== expected.length) return false
  return crypto.timingSafeEqual(computed, expected)
}

export function parseDeviceIdList(raw: string | null | undefined): string[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return Array.from(
      new Set(parsed.filter((item): item is string => typeof item === 'string' && item.trim().length > 0))
    )
  } catch {
    return []
  }
}

export function buildLivePayload(broadcast: {
  id: string
  title: string
  speakerName?: string | null
  speakerDesignation?: string | null
  speakerNotes?: string | null
  streamKey: string
  hlsPath: string
  profile: string
  liveAt?: Date | null
  startedAt: Date
  broadcaster?: { name?: string | null; email?: string | null } | null
}) {
  const hlsPath = broadcast.hlsPath.startsWith('/') ? broadcast.hlsPath : `/${broadcast.hlsPath}`
  return {
    broadcastId: broadcast.id,
    title: broadcast.title,
    speakerName: broadcast.speakerName || null,
    speakerDesignation: broadcast.speakerDesignation || null,
    speakerNotes: broadcast.speakerNotes || null,
    streamKey: broadcast.streamKey,
    hlsUrl: `${LIVE_PUBLIC_ORIGIN}${hlsPath}`,
    profile: broadcast.profile,
    startedAt: (broadcast.liveAt || broadcast.startedAt).toISOString(),
    broadcasterName: broadcast.broadcaster?.name || broadcast.broadcaster?.email || 'Admin',
  }
}

export async function getActiveLiveBroadcastForDevice(deviceId: string) {
  const active = await prisma.liveBroadcast.findMany({
    where: { status: 'LIVE' },
    include: {
      broadcaster: { select: { name: true, email: true } },
    },
    orderBy: [{ liveAt: 'desc' }, { startedAt: 'desc' }],
  })
  for (const b of active) {
    const targets = parseDeviceIdList(b.targetDeviceIds)
    if (targets.includes(deviceId)) {
      return buildLivePayload(b)
    }
  }
  return null
}

export function emitLiveStart(targetDeviceIds: string[], payload: ReturnType<typeof buildLivePayload>) {
  if (!ioInstance) return
  for (const deviceId of targetDeviceIds) {
    ioInstance.to(`device:${deviceId}`).emit('LIVE_START', payload)
  }
}

export function emitLiveStop(targetDeviceIds: string[], broadcastId: string) {
  if (!ioInstance) return
  for (const deviceId of targetDeviceIds) {
    ioInstance.to(`device:${deviceId}`).emit('LIVE_STOP', { broadcastId })
  }
}

export interface LiveServerStreamStat {
  streamKey: string
  broadcastId: string | null
  profile: string
  record: boolean
  startedAt: string
  durationSec: number
  bytesIngested: number
  droppedChunks: number
  estimatedKbps: number
}

export interface LiveServerPathStat {
  name: string
  ready: boolean
  readers: number
  bytesReceived: number
  bytesSent: number
}

export interface LiveServerStats {
  activeStreams: LiveServerStreamStat[]
  paths: LiveServerPathStat[]
}

export async function fetchLiveServerStats(): Promise<LiveServerStats | null> {
  const secret = process.env.LIVE_INTERNAL_SECRET || ''
  if (!secret) return null
  try {
    const resp = await fetch(`${LIVE_SERVER_INTERNAL_URL}/internal/stats`, {
      method: 'GET',
      headers: { 'X-Live-Secret': secret },
      signal: AbortSignal.timeout(2500),
    })
    if (!resp.ok) return null
    return (await resp.json()) as LiveServerStats
  } catch {
    return null
  }
}

export async function stopLiveServerStream(streamKey: string): Promise<boolean> {
  const secret = process.env.LIVE_INTERNAL_SECRET || ''
  if (!secret || !streamKey) return false
  try {
    const resp = await fetch(`${LIVE_SERVER_INTERNAL_URL}/internal/stop`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Live-Secret': secret,
      },
      body: JSON.stringify({ streamKey }),
      signal: AbortSignal.timeout(4000),
    })
    return resp.ok
  } catch (err: any) {
    console.warn(`[Live] Failed to call svc-live /internal/stop for ${streamKey}:`, err.message)
    return false
  }
}

export async function ingestRecordingToMediaLibrary(
  broadcastId: string,
  recordingFilename: string,
  recordingSizeBytes?: number,
  durationSec?: number | null
): Promise<string | null> {
  const safeInputName = path.basename(recordingFilename || '')
  if (!safeInputName || safeInputName === '.' || safeInputName === '..') {
    console.warn(`[Live] Invalid recordingFilename for broadcast ${broadcastId}`)
    return null
  }

  const fullPath = path.join(LIVE_RECORDINGS_DIR, safeInputName)
  if (!fs.existsSync(fullPath)) {
    console.warn(`[Live] Recording file not found: ${fullPath}`)
    return null
  }

  const stat = fs.statSync(fullPath)
  const actualSize = stat.size > 0 ? stat.size : Number(recordingSizeBytes || 0)
  if (actualSize <= 0) {
    console.warn(`[Live] Recording file empty: ${fullPath}`)
    return null
  }

  const broadcast = await prisma.liveBroadcast.findUnique({
    where: { id: broadcastId },
    include: { broadcaster: { select: { id: true, role: true } } },
  })
  if (!broadcast) {
    console.warn(`[Live] Broadcast ${broadcastId} not found during recording ingest`)
    return null
  }
  if (broadcast.recordingMediaId) {
    return broadcast.recordingMediaId
  }

  const safeFilename = `live-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.mp4`
  const s3Key = `uploads/${safeFilename}`

  await uploadStreamToS3(s3Key, fs.createReadStream(fullPath), actualSize, 'video/mp4')

  const role = broadcast.broadcaster?.role || ROLES.SUBCENTER_ADMIN
  const publishedBy =
    role === ROLES.CENTRAL_ADMIN || role === ROLES.COMPANY_ADMIN
      ? 'COMPANY'
      : role === ROLES.CIRCLE_ADMIN
        ? 'CIRCLE'
        : 'SUBCENTER'

  const media = await prisma.media.create({
    data: {
      filename: safeFilename,
      url: `/uploads/${safeFilename}`,
      tvFilename: safeFilename,
      tvUrl: `/uploads/${safeFilename}`,
      type: MEDIA_TYPES.VIDEO,
      size: Math.min(actualSize, 2_147_483_647),
      durationSec: durationSec && durationSec > 0 ? Math.round(durationSec) : null,
      uploadedBy: broadcast.startedBy,
      companyId: broadcast.companyId,
      circleId: broadcast.circleId,
      isPublic: broadcast.isPublicRecording,
      publishedBy,
      categoryId: broadcast.categoryId || null,
      contentTypeId: broadcast.contentTypeId || null,
      contentName: `${broadcast.title} (Live Replay)`,
    },
  })

  await extractAndSaveMediaDuration(media.id)

  await prisma.liveBroadcast.update({
    where: { id: broadcast.id },
    data: { recordingMediaId: media.id },
  })

  await logAction({
    userId: broadcast.startedBy,
    action: 'LIVE_RECORDING_SAVED',
    target: `LiveBroadcast:${broadcast.id}`,
    changes: { mediaId: media.id, filename: safeFilename, sizeBytes: actualSize },
  })

  try {
    fs.unlinkSync(fullPath)
  } catch (err: any) {
    console.warn(`[Live] Could not remove staging file ${fullPath}:`, err.message)
  }

  console.log(`[Live] Ingested recording for broadcast ${broadcast.id} -> Media ${media.id}`)
  return media.id
}
