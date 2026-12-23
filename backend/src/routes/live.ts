import { Router } from 'express'
import crypto from 'crypto'
import jwt from 'jsonwebtoken'
import { prisma } from '../services/prisma'
import { authMiddleware } from '../middleware/auth'
import { AuthRequest, ROLES } from '../types'
import { logAction } from '../services/audit'
import { resolveMediaUrl, isS3Enabled } from '../services/s3'
import {
  LIVE_PUBLIC_ORIGIN,
  LIVE_UPLINK_MBPS,
  mintStudioTicket,
  consumeStudioTicket,
  verifyLiveInternalSecret,
  hashPublishToken,
  verifyPublishTokenHash,
  parseDeviceIdList,
  buildLivePayload,
  emitLiveStart,
  emitLiveStop,
  fetchLiveServerStats,
  stopLiveServerStream,
  ingestRecordingToMediaLibrary,
} from '../services/live'

const router = Router()
const JWT_SECRET = process.env.JWT_SECRET || 'fallback-secret'
const VALID_PROFILES = new Set(['hd', 'sd', 'eco'])
const VALID_SCOPES = new Set(['ALL', 'COMPANY', 'CIRCLE', 'DEVICES'])
const STALE_READY_MS = 2 * 60 * 1000

const DEFAULT_LIVE_ALLOWED_EMAILS = ['dipankar.shaha@grameenphone.com']
const LIVE_ALLOWED_EMAILS = new Set(
  (process.env.LIVE_ALLOWED_EMAILS || DEFAULT_LIVE_ALLOWED_EMAILS.join(','))
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean)
)

function hasLiveBroadcastAccess(user?: { role?: string; email?: string } | null): boolean {
  if (!user) return false
  if (user.role === ROLES.CENTRAL_ADMIN) return true
  return Boolean(user.email && LIVE_ALLOWED_EMAILS.has(user.email.trim().toLowerCase()))
}

function requireLiveBroadcaster(req: AuthRequest, res: any, next: any) {
  if (!hasLiveBroadcastAccess(req.user)) {
    return res.status(403).json({ error: 'Forbidden: Live Broadcast access required' })
  }
  next()
}

function sanitizeBroadcast(b: any) {
  if (!b) return b
  const { publishTokenHash, ...rest } = b
  return {
    ...rest,
    targetDeviceIds: parseDeviceIdList(b.targetDeviceIds),
    excludedDeviceIds: parseDeviceIdList(b.excludedDeviceIds),
    hlsUrl: `${LIVE_PUBLIC_ORIGIN}${b.hlsPath?.startsWith('/') ? b.hlsPath : `/${b.hlsPath || ''}`}`,
  }
}

function buildDeviceScopeWhere(user: NonNullable<AuthRequest['user']>) {
  if (hasLiveBroadcastAccess(user)) return {}
  if (user.role === ROLES.COMPANY_ADMIN) {
    return { subcenter: { circle: { companyId: user.companyId || '__none__' } } }
  }
  if (user.role === ROLES.CIRCLE_ADMIN) {
    return { subcenter: { circleId: user.circleId || '__none__' } }
  }
  return { subcenterId: user.subcenterId || '__none__' }
}

function buildBroadcastScopeWhere(user: NonNullable<AuthRequest['user']>) {
  if (hasLiveBroadcastAccess(user)) return {}
  if (user.role === ROLES.COMPANY_ADMIN) {
    return { OR: [{ companyId: user.companyId || '__none__' }, { startedBy: user.id }] }
  }
  if (user.role === ROLES.CIRCLE_ADMIN) {
    return { OR: [{ circleId: user.circleId || '__none__' }, { startedBy: user.id }] }
  }
  return { startedBy: user.id }
}

// ── POST /api/live/studio-ticket (mint 30s single-use cross-origin ticket) ──
router.post('/studio-ticket', authMiddleware, requireLiveBroadcaster, async (req: AuthRequest, res) => {
  try {
    const ticket = mintStudioTicket(req.user!.id)
    const studioUrl = `${LIVE_PUBLIC_ORIGIN}/live-studio?ticket=${ticket}`
    res.json({ ticket, studioUrl, expiresInSec: 30 })
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
})

// ── POST /api/live/exchange-ticket (public, single-use ticket → JWT) ─────────
router.post('/exchange-ticket', async (req, res) => {
  try {
    const ticket = typeof req.body?.ticket === 'string' ? req.body.ticket.trim() : ''
    if (!ticket) {
      return res.status(400).json({ error: 'ticket is required' })
    }
    const userId = consumeStudioTicket(ticket)
    if (!userId) {
      return res.status(401).json({ error: 'Invalid or expired studio ticket' })
    }
    const user = await prisma.user.findUnique({ where: { id: userId } })
    if (!user) {
      return res.status(401).json({ error: 'User not found' })
    }
    if (!hasLiveBroadcastAccess(user)) {
      return res.status(403).json({ error: 'Forbidden: Live Broadcast access required' })
    }
    const token = jwt.sign(
      {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        companyId: user.companyId,
        circleId: user.circleId,
        subcenterId: user.subcenterId,
        mustChangePassword: user.mustChangePassword,
        emailVerified: user.emailVerified,
      },
      JWT_SECRET,
      { expiresIn: '12h' }
    )
    res.json({
      token,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        companyId: user.companyId,
        circleId: user.circleId,
        subcenterId: user.subcenterId,
        mustChangePassword: user.mustChangePassword,
        emailVerified: user.emailVerified,
      },
    })
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
})

// ── GET /api/live/targets (scoped devices, categories, uplink capacity) ─────
router.get('/targets', authMiddleware, requireLiveBroadcaster, async (req: AuthRequest, res) => {
  try {
    const user = req.user!
    const deviceWhere = buildDeviceScopeWhere(user)
    const devices = await prisma.device.findMany({
      where: deviceWhere,
      include: {
        subcenter: {
          include: {
            circle: {
              include: {
                company: { select: { id: true, name: true } },
              },
            },
          },
        },
      },
      orderBy: [{ isOnline: 'desc' }, { name: 'asc' }],
    })

    const categoryWhere =
      hasLiveBroadcastAccess(user)
        ? {}
        : { OR: [{ companyId: null }, { companyId: user.companyId || '__none__' }] }

    const categories = await prisma.mediaCategory.findMany({
      where: categoryWhere,
      include: { types: { orderBy: { name: 'asc' } } },
      orderBy: { name: 'asc' },
    })

    res.json({
      devices: devices.map((d) => ({
        id: d.id,
        name: d.name,
        isOnline: d.isOnline,
        subcenterId: d.subcenterId,
        subcenterName: d.subcenter?.name || null,
        circleId: d.subcenter?.circleId || null,
        circleName: d.subcenter?.circle?.name || null,
        companyId: d.subcenter?.circle?.companyId || null,
        companyName: d.subcenter?.circle?.company?.name || null,
      })),
      categories,
      uplinkCapacityMbps: LIVE_UPLINK_MBPS,
      liveOrigin: LIVE_PUBLIC_ORIGIN,
    })
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
})

// ── POST /api/live/start (create session + one-time publish key) ─────────────
router.post('/start', authMiddleware, requireLiveBroadcaster, async (req: AuthRequest, res) => {
  try {
    const user = req.user!
    const rawTitle = typeof req.body?.title === 'string' ? req.body.title.trim() : ''
    if (!rawTitle || rawTitle.length > 120) {
      return res.status(400).json({ error: 'Title is required (max 120 characters)' })
    }

    const rawSpeakerName = typeof req.body?.speakerName === 'string' ? req.body.speakerName.trim() : ''
    if (!rawSpeakerName || rawSpeakerName.length > 100) {
      return res.status(400).json({ error: 'Speaker Name is required (max 100 characters)' })
    }

    const rawSpeakerDesignation = typeof req.body?.speakerDesignation === 'string' ? req.body.speakerDesignation.trim() : ''
    if (!rawSpeakerDesignation || rawSpeakerDesignation.length > 120) {
      return res.status(400).json({ error: 'Speaker Designation is required (max 120 characters)' })
    }

    const rawSpeakerNotes = typeof req.body?.speakerNotes === 'string' ? req.body.speakerNotes.trim() : ''
    const speakerNotes = rawSpeakerNotes ? rawSpeakerNotes.slice(0, 1000) : null

    const rawProfile = typeof req.body?.profile === 'string' ? req.body.profile.trim().toLowerCase() : 'sd'
    const profile = VALID_PROFILES.has(rawProfile) ? rawProfile : 'sd'

    const rawScope = typeof req.body?.scopeType === 'string' ? req.body.scopeType.trim().toUpperCase() : 'DEVICES'
    const scopeType = VALID_SCOPES.has(rawScope) ? rawScope : 'DEVICES'

    const recordToLibrary = req.body?.recordToLibrary !== false
    const isPublicRecording = Boolean(req.body?.isPublicRecording)
    const categoryId = typeof req.body?.categoryId === 'string' && req.body.categoryId.trim() ? req.body.categoryId.trim() : null
    const contentTypeId = typeof req.body?.contentTypeId === 'string' && req.body.contentTypeId.trim() ? req.body.contentTypeId.trim() : null

    const requestedDeviceIds: string[] = Array.isArray(req.body?.deviceIds)
      ? Array.from(new Set(req.body.deviceIds.filter((id: any): id is string => typeof id === 'string' && id.trim().length > 0)))
      : []
    const excludedSet = new Set<string>(
      Array.isArray(req.body?.excludedDeviceIds)
        ? req.body.excludedDeviceIds.filter((id: any): id is string => typeof id === 'string' && id.trim().length > 0)
        : []
    )

    // Auto-expire stale READY broadcasts older than 2 minutes
    const staleCutoff = new Date(Date.now() - STALE_READY_MS)
    await prisma.liveBroadcast.updateMany({
      where: { status: 'READY', startedAt: { lt: staleCutoff } },
      data: { status: 'FAILED', endReason: 'never_published', endedAt: new Date() },
    })

    // Resolve devices strictly inside caller's RBAC scope
    const scopedWhere: any = buildDeviceScopeWhere(user)
    if (scopeType === 'DEVICES') {
      if (requestedDeviceIds.length === 0) {
        return res.status(400).json({ error: 'Select at least one target device' })
      }
      scopedWhere.id = { in: requestedDeviceIds }
    } else if (scopeType === 'COMPANY' && hasLiveBroadcastAccess(user) && req.body?.companyId) {
      scopedWhere.subcenter = { circle: { companyId: String(req.body.companyId) } }
    } else if (scopeType === 'CIRCLE' && hasLiveBroadcastAccess(user) && req.body?.circleId) {
      scopedWhere.subcenter = { circleId: String(req.body.circleId) }
    }

    const candidates = await prisma.device.findMany({
      where: scopedWhere,
      select: { id: true, isOnline: true },
    })

    const targetDevices = candidates.filter((d) => !excludedSet.has(d.id))
    if (targetDevices.length === 0) {
      return res.status(400).json({ error: 'No eligible target devices remain after exclusions' })
    }
    const targetDeviceIds = targetDevices.map((d) => d.id)
    const targetSet = new Set(targetDeviceIds)

    // Reject overlapping LIVE broadcasts
    const activeLives = await prisma.liveBroadcast.findMany({
      where: { status: 'LIVE' },
      include: { broadcaster: { select: { name: true, email: true } } },
    })
    for (const active of activeLives) {
      const activeTargets = parseDeviceIdList(active.targetDeviceIds)
      if (activeTargets.some((id) => targetSet.has(id))) {
        return res.status(409).json({
          error: `An active live broadcast ("${active.title}") is already targeting one or more selected devices.`,
          activeBroadcast: sanitizeBroadcast(active),
        })
      }
    }

    const streamKey = `live_${crypto.randomBytes(16).toString('hex')}`
    const publishToken = crypto.randomBytes(24).toString('hex')
    const hlsPath = `/live/${streamKey}/index.m3u8`

    const broadcast = await prisma.liveBroadcast.create({
      data: {
        title: rawTitle,
        speakerName: rawSpeakerName,
        speakerDesignation: rawSpeakerDesignation,
        speakerNotes,
        streamKey,
        publishTokenHash: hashPublishToken(publishToken),
        status: 'READY',
        profile,
        recordToLibrary,
        isPublicRecording,
        categoryId,
        contentTypeId,
        scopeType,
        targetDeviceIds: JSON.stringify(targetDeviceIds),
        excludedDeviceIds: JSON.stringify(Array.from(excludedSet)),
        hlsPath,
        startedBy: user.id,
        companyId: user.companyId || null,
        circleId: user.circleId || null,
      },
      include: {
        broadcaster: { select: { id: true, name: true, email: true } },
      },
    })

    await logAction({
      userId: user.id,
      action: 'LIVE_BROADCAST_START',
      target: `LiveBroadcast:${broadcast.id}`,
      changes: {
        title: rawTitle,
        speakerName: rawSpeakerName,
        speakerDesignation: rawSpeakerDesignation,
        profile,
        scopeType,
        targetCount: targetDeviceIds.length,
        recordToLibrary,
      },
      ipAddress: req.ip,
    })

    const wsOrigin = LIVE_PUBLIC_ORIGIN.replace(/^http/i, 'ws')
    const ingestWsUrl = `${wsOrigin}/ingest-ws?stream=${encodeURIComponent(streamKey)}&key=${encodeURIComponent(publishToken)}&profile=${encodeURIComponent(profile)}&record=${recordToLibrary ? '1' : '0'}`
    const onlineTargetCount = targetDevices.filter((d) => d.isOnline).length

    res.status(201).json({
      broadcast: sanitizeBroadcast(broadcast),
      streamKey,
      publishToken,
      ingestWsUrl,
      hlsUrl: `${LIVE_PUBLIC_ORIGIN}${hlsPath}`,
      targetCount: targetDeviceIds.length,
      onlineTargetCount,
    })
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
})

// ── POST /api/live/:id/stop (admin stop) ─────────────────────────────────────
router.post('/:id/stop', authMiddleware, requireLiveBroadcaster, async (req: AuthRequest, res) => {
  try {
    const id = String(req.params.id)
    const user = req.user!
    const broadcast = await prisma.liveBroadcast.findUnique({ where: { id } })
    if (!broadcast) {
      return res.status(404).json({ error: 'Broadcast not found' })
    }

    const canStop =
      hasLiveBroadcastAccess(user) ||
      broadcast.startedBy === user.id ||
      (user.role === ROLES.COMPANY_ADMIN && user.companyId && broadcast.companyId === user.companyId)
    if (!canStop) {
      return res.status(403).json({ error: 'Forbidden' })
    }

    await stopLiveServerStream(broadcast.streamKey)

    let updated = broadcast
    if (broadcast.status === 'READY' || broadcast.status === 'LIVE') {
      const durationSec = Math.max(
        0,
        Math.round((Date.now() - (broadcast.liveAt || broadcast.startedAt).getTime()) / 1000)
      )
      updated = await prisma.liveBroadcast.update({
        where: { id: broadcast.id },
        data: {
          status: 'ENDED',
          endedAt: new Date(),
          endReason: broadcast.endReason || 'admin_stop',
          durationSec: broadcast.durationSec ?? durationSec,
        },
      })
      emitLiveStop(parseDeviceIdList(broadcast.targetDeviceIds), broadcast.id)
    }

    await logAction({
      userId: user.id,
      action: 'LIVE_BROADCAST_STOP',
      target: `LiveBroadcast:${broadcast.id}`,
      changes: { streamKey: broadcast.streamKey },
      ipAddress: req.ip,
    })

    res.json({ ok: true, broadcast: sanitizeBroadcast(updated) })
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
})

// ── GET /api/live/active (active broadcasts + live svc-live telemetry) ──────
router.get('/active', authMiddleware, requireLiveBroadcaster, async (req: AuthRequest, res) => {
  try {
    const user = req.user!
    const staleCutoff = new Date(Date.now() - STALE_READY_MS)
    await prisma.liveBroadcast.updateMany({
      where: { status: 'READY', startedAt: { lt: staleCutoff } },
      data: { status: 'FAILED', endReason: 'never_published', endedAt: new Date() },
    })

    const active = await prisma.liveBroadcast.findMany({
      where: {
        status: { in: ['LIVE', 'READY'] },
        ...buildBroadcastScopeWhere(user),
      },
      include: {
        broadcaster: { select: { id: true, name: true, email: true } },
      },
      orderBy: { startedAt: 'desc' },
    })

    const stats = active.length > 0 ? await fetchLiveServerStats() : null
    const allTargetIds = Array.from(new Set(active.flatMap((b) => parseDeviceIdList(b.targetDeviceIds))))
    const onlineDevices = allTargetIds.length
      ? await prisma.device.findMany({
          where: { id: { in: allTargetIds }, isOnline: true },
          select: { id: true },
        })
      : []
    const onlineSet = new Set(onlineDevices.map((d) => d.id))

    const enriched = active.map((b) => {
      const targetIds = parseDeviceIdList(b.targetDeviceIds)
      const streamStat = stats?.activeStreams?.find((s) => s.streamKey === b.streamKey)
      const pathStat = stats?.paths?.find((p) => p.name === b.streamKey)
      return {
        ...sanitizeBroadcast(b),
        targetCount: targetIds.length,
        onlineTargetCount: targetIds.filter((id) => onlineSet.has(id)).length,
        estimatedKbps: streamStat?.estimatedKbps || 0,
        bytesIngested: streamStat?.bytesIngested ?? b.bytesIngested ?? 0,
        readers: pathStat?.readers || 0,
        liveDurationSec: streamStat?.durationSec ?? (b.liveAt ? Math.max(0, Math.round((Date.now() - b.liveAt.getTime()) / 1000)) : 0),
      }
    })

    res.json({ broadcasts: enriched, uplinkCapacityMbps: LIVE_UPLINK_MBPS })
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
})

// ── GET /api/live/history (last 30 broadcasts) ───────────────────────────────
router.get('/history', authMiddleware, requireLiveBroadcaster, async (req: AuthRequest, res) => {
  try {
    const rows = await prisma.liveBroadcast.findMany({
      where: buildBroadcastScopeWhere(req.user!),
      include: {
        broadcaster: { select: { id: true, name: true, email: true } },
        recordingMedia: {
          select: { id: true, filename: true, url: true, tvUrl: true, size: true, durationSec: true, contentName: true },
        },
      },
      orderBy: { startedAt: 'desc' },
      take: 30,
    })

    const baseUrl = process.env.API_URL || 'http://localhost:3001'
    const items = await Promise.all(
      rows.map(async (b) => {
        const clean = sanitizeBroadcast(b)
        if (clean.recordingMedia?.url) {
          const mediaUrl = clean.recordingMedia.tvUrl || clean.recordingMedia.url
          clean.recordingMedia = {
            ...clean.recordingMedia,
            url: isS3Enabled ? await resolveMediaUrl(mediaUrl.replace(/^\//, ''), req) : `${baseUrl}${mediaUrl}`,
          }
        }
        return clean
      })
    )

    res.json({ broadcasts: items })
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
})

// ── POST /api/live/internal/auth (called by svc-live on WS upgrade) ─────────
router.post('/internal/auth', async (req, res) => {
  if (!verifyLiveInternalSecret(req.headers['x-live-secret'])) {
    return res.status(401).json({ ok: false, error: 'Unauthorized' })
  }
  try {
    const streamKey = typeof req.body?.streamKey === 'string' ? req.body.streamKey.trim() : ''
    const publishToken = typeof req.body?.publishToken === 'string' ? req.body.publishToken.trim() : ''
    if (!streamKey || !publishToken) {
      return res.status(401).json({ ok: false, error: 'Missing credentials' })
    }

    const broadcast = await prisma.liveBroadcast.findUnique({
      where: { streamKey },
      include: { broadcaster: { select: { name: true, email: true } } },
    })
    if (!broadcast || broadcast.status !== 'READY') {
      return res.status(403).json({ ok: false, error: 'Broadcast not ready' })
    }
    if (!verifyPublishTokenHash(publishToken, broadcast.publishTokenHash)) {
      return res.status(403).json({ ok: false, error: 'Invalid publish token' })
    }

    const liveAt = new Date()
    const updated = await prisma.liveBroadcast.update({
      where: { id: broadcast.id },
      data: { status: 'LIVE', liveAt },
      include: { broadcaster: { select: { name: true, email: true } } },
    })

    const targetDeviceIds = parseDeviceIdList(updated.targetDeviceIds)
    const payload = buildLivePayload(updated)

    // Delay LIVE_START by 2.8s so MediaMTX has published the first 1s HLS segment before TVs tune in
    setTimeout(async () => {
      try {
        const fresh = await prisma.liveBroadcast.findUnique({
          where: { id: updated.id },
          select: { status: true },
        })
        if (fresh?.status === 'LIVE') {
          emitLiveStart(targetDeviceIds, payload)
          console.log(`[Live] Emitted LIVE_START for ${updated.id} to ${targetDeviceIds.length} device(s)`)
        }
      } catch (err: any) {
        console.warn(`[Live] Delayed LIVE_START emit failed:`, err.message)
      }
    }, 2800)

    res.json({
      ok: true,
      broadcastId: updated.id,
      profile: updated.profile,
      record: updated.recordToLibrary,
    })
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err.message })
  }
})

// ── POST /api/live/internal/ended (called by svc-live when stream ends) ─────
router.post('/internal/ended', async (req, res) => {
  if (!verifyLiveInternalSecret(req.headers['x-live-secret'])) {
    return res.status(401).json({ ok: false, error: 'Unauthorized' })
  }
  try {
    const streamKey = typeof req.body?.streamKey === 'string' ? req.body.streamKey.trim() : ''
    const broadcastId = typeof req.body?.broadcastId === 'string' ? req.body.broadcastId.trim() : ''
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : 'publisher_closed'
    const durationSec = Number.isFinite(Number(req.body?.durationSec)) ? Math.max(0, Math.round(Number(req.body.durationSec))) : null
    const bytesIngested = Number.isFinite(Number(req.body?.bytesIngested)) ? Math.max(0, Number(req.body.bytesIngested)) : null
    const recordingFilename = typeof req.body?.recordingFilename === 'string' ? req.body.recordingFilename.trim() : ''
    const recordingSizeBytes = Number.isFinite(Number(req.body?.recordingSizeBytes)) ? Math.max(0, Number(req.body.recordingSizeBytes)) : 0

    const broadcast = broadcastId
      ? await prisma.liveBroadcast.findUnique({ where: { id: broadcastId } })
      : streamKey
        ? await prisma.liveBroadcast.findUnique({ where: { streamKey } })
        : null

    if (!broadcast) {
      return res.json({ ok: true, ignored: true })
    }

    await prisma.liveBroadcast.update({
      where: { id: broadcast.id },
      data: {
        status: 'ENDED',
        endedAt: broadcast.endedAt || new Date(),
        endReason: reason,
        durationSec: durationSec ?? broadcast.durationSec,
        bytesIngested: bytesIngested ?? broadcast.bytesIngested,
      },
    })

    emitLiveStop(parseDeviceIdList(broadcast.targetDeviceIds), broadcast.id)

    if (broadcast.recordToLibrary && recordingFilename && !broadcast.recordingMediaId) {
      setImmediate(() => {
        ingestRecordingToMediaLibrary(broadcast.id, recordingFilename, recordingSizeBytes, durationSec).catch((err) => {
          console.error(`[Live] Recording ingest failed for ${broadcast.id}:`, err.message)
        })
      })
    }

    res.json({ ok: true })
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
})

export { router as liveRouter }
