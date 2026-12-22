import { Router } from 'express'
import jwt from 'jsonwebtoken'
import { prisma } from '../services/prisma'
import { authMiddleware, deviceAuthMiddleware, requireCentralAdmin } from '../middleware/auth'
import { AuthRequest, ROLES, TIERS } from '../types'
import { redis, generatePairingCode } from '../services/redis'
import { logAction } from '../services/audit'
import { isS3Enabled, getPublicFileUrl, resolveMediaUrl, fileExistsInS3, resolvePublicUrl } from '../services/s3'
import { recordPlaybackEvent } from '../services/playback'
import { ioInstance } from '../services/socket'
import { getActiveLiveBroadcastForDevice } from '../services/live'
import path from 'path'
import fs from 'fs'

const router = Router()
const JWT_SECRET = process.env.JWT_SECRET || 'fallback-secret'
const PAIRING_TTL_SECONDS = 300 // 5 minutes

// ── Pairing: Admin generates code for existing device ────────────────────────
router.post('/:id/pair-code', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const id = req.params.id as string
    const { subcenterId: newSubcenterId } = req.body

    if (!redis) {
      return res.status(500).json({ error: 'Redis not available' })
    }

    const device = await prisma.device.findUnique({
      where: { id },
      include: { subcenter: true },
    })
    if (!device) {
      return res.status(404).json({ error: 'Device not found' })
    }

    // RBAC check
    if (
      req.user?.role === ROLES.SUBCENTER_ADMIN &&
      req.user.subcenterId !== device.subcenterId
    ) {
      return res.status(403).json({ error: 'Forbidden' })
    }

    // Allow moving device to different subcenter during pairing
    if (newSubcenterId && newSubcenterId !== device.subcenterId) {
      if (req.user?.role === ROLES.SUBCENTER_ADMIN) {
        return res.status(403).json({ error: 'Forbidden: cannot move device to another subcenter' })
      }
      await prisma.device.update({
        where: { id },
        data: { subcenterId: newSubcenterId },
      })
    }

    const code = generatePairingCode()
    await redis.setex(
      `device_pair:${code}`,
      PAIRING_TTL_SECONDS,
      JSON.stringify({ deviceId: device.id })
    )

    await logAction({
      userId: req.user!.id,
      action: 'PAIR_DEVICE',
      target: `Device:${device.id}`,
      changes: { subcenterName: device.subcenter?.name || null },
      ipAddress: req.ip,
    })

    res.json({ code, deviceName: device.name, subcenter: device.subcenter?.name })
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
})

// ── Pairing: TV confirms code ────────────────────────────────────────────────
router.post('/pair/confirm', async (req, res) => {
  try {
    const { code } = req.body
    if (!code) {
      return res.status(400).json({ error: 'code required' })
    }

    if (!redis) {
      return res.status(500).json({ error: 'Redis not available' })
    }

    const pairData = await redis.get(`device_pair:${code}`)
    if (!pairData) {
      return res.status(404).json({ error: 'Invalid or expired pairing code' })
    }

    const { deviceId } = JSON.parse(pairData)
    const device = await prisma.device.findUnique({
      where: { id: deviceId },
      include: { subcenter: true },
    })
    if (!device) {
      return res.status(404).json({ error: 'Device not found' })
    }

    const token = jwt.sign(
      { deviceId: device.id, name: device.name },
      JWT_SECRET,
      { expiresIn: '365d' }
    )

    // Invalidate pairing code after use
    await redis.del(`device_pair:${code}`)

    res.json({
      status: 'paired',
      deviceId: device.id,
      token,
      name: device.name,
      subcenterName: device.subcenter?.name || null,
    })
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
})

// ── Re-pairing: Admin requests repair code for existing device ───────────────
router.post('/:id/repair', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const id = req.params.id as string
    const { subcenterId: newSubcenterId } = req.body

    if (!redis) {
      return res.status(500).json({ error: 'Redis not available' })
    }

    const device = await prisma.device.findUnique({
      where: { id },
      include: { subcenter: true },
    })
    if (!device) {
      return res.status(404).json({ error: 'Device not found' })
    }

    // RBAC: subcenter admin can only repair devices in their subcenter
    if (
      req.user?.role === ROLES.SUBCENTER_ADMIN &&
      req.user.subcenterId !== device.subcenterId
    ) {
      return res.status(403).json({ error: 'Forbidden' })
    }

    // If admin wants to move device to a different subcenter, update it now
    if (newSubcenterId && newSubcenterId !== device.subcenterId) {
      // Additional RBAC: subcenter admin cannot move devices to other subcenters
      if (req.user?.role === ROLES.SUBCENTER_ADMIN) {
        return res.status(403).json({ error: 'Forbidden: cannot move device to another subcenter' })
      }

      await prisma.device.update({
        where: { id },
        data: { subcenterId: newSubcenterId },
      })
    }

    const code = generatePairingCode()
    await redis.setex(
      `repair:${code}`,
      PAIRING_TTL_SECONDS,
      JSON.stringify({ deviceId: device.id })
    )

    await logAction({
      userId: req.user!.id,
      action: 'REPAIR_DEVICE',
      target: `Device:${device.id}`,
      changes: { subcenterName: device.subcenter?.name || null },
      ipAddress: req.ip,
    })

    res.json({ code, deviceName: device.name })
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
})

// ── Re-pairing: TV confirms repair code ──────────────────────────────────────
router.post('/repair/confirm', async (req, res) => {
  try {
    const { code } = req.body
    if (!code) {
      return res.status(400).json({ error: 'code required' })
    }

    if (!redis) {
      return res.status(500).json({ error: 'Redis not available' })
    }

    const repairData = await redis.get(`repair:${code}`)
    if (!repairData) {
      return res.status(404).json({ error: 'Invalid or expired repair code' })
    }

    const { deviceId } = JSON.parse(repairData)
    const device = await prisma.device.findUnique({
      where: { id: deviceId },
      include: { subcenter: true },
    })
    if (!device) {
      return res.status(404).json({ error: 'Device not found' })
    }

    // Generate new token for existing device
    const token = jwt.sign(
      { deviceId: device.id, name: device.name },
      JWT_SECRET,
      { expiresIn: '365d' }
    )

    // Invalidate repair code
    await redis.del(`repair:${code}`)

    res.json({
      status: 'paired',
      deviceId: device.id,
      token,
      name: device.name,
      subcenterName: device.subcenter?.name || null,
    })
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
})

// ── List devices ─────────────────────────────────────────────────────────────
router.get('/', authMiddleware, async (req: AuthRequest, res) => {
  try {
    if (req.user?.role === ROLES.CENTRAL_ADMIN) {
      const devices = await prisma.device.findMany({
        include: { subcenter: { include: { circle: true } } },
        orderBy: { createdAt: 'desc' },
      })
      return res.json(devices)
    }

    if (req.user?.role === ROLES.COMPANY_ADMIN && req.user.companyId) {
      const devices = await prisma.device.findMany({
        where: {
          subcenter: {
            circle: { companyId: req.user.companyId },
          },
        },
        include: { subcenter: { include: { circle: true } } },
        orderBy: { createdAt: 'desc' },
      })
      return res.json(devices)
    }

    if (req.user?.role === ROLES.CIRCLE_ADMIN && req.user.circleId) {
      const devices = await prisma.device.findMany({
        where: {
          subcenter: { circleId: req.user.circleId },
        },
        include: { subcenter: { include: { circle: true } } },
        orderBy: { createdAt: 'desc' },
      })
      return res.json(devices)
    }

    if (req.user?.role === ROLES.SUBCENTER_ADMIN && req.user.subcenterId) {
      const devices = await prisma.device.findMany({
        where: { subcenterId: req.user.subcenterId },
        include: { subcenter: { include: { circle: true } } },
        orderBy: { createdAt: 'desc' },
      })
      return res.json(devices)
    }

    return res.status(403).json({ error: 'Forbidden' })
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
})

// ── Delete device & POST /:id/delete ─────────────────────────────────────────
const handleDeviceDelete = async (req: AuthRequest, res: any) => {
  try {
    const id = req.params.id as string
    const device = await prisma.device.findUnique({
      where: { id },
      include: { subcenter: true },
    })
    if (!device) {
      return res.status(404).json({ error: 'Device not found' })
    }

    if (
      req.user?.role === ROLES.SUBCENTER_ADMIN &&
      req.user.subcenterId !== device.subcenterId
    ) {
      return res.status(403).json({ error: 'Forbidden' })
    }

    // Check for dependent schedules
    const scheduleCount = await prisma.scheduleItem.count({
      where: { deviceIds: { some: { id } } },
    })
    if (scheduleCount > 0) {
      return res.status(409).json({
        error: `Cannot delete device — it has ${scheduleCount} active schedule(s). Remove from schedules first.`,
      })
    }

    await logAction({
      userId: req.user!.id,
      action: 'DELETE_DEVICE',
      target: `Device:${id}`,
      changes: { subcenterName: device.subcenter?.name || null },
      ipAddress: req.ip,
    })

    await prisma.device.delete({ where: { id } })
    res.json({ message: 'Device deleted' })
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
}

router.delete('/:id', authMiddleware, handleDeviceDelete)
router.post('/:id/delete', authMiddleware, handleDeviceDelete)

// ── Register device (legacy, admin-only) ─────────────────────────────────────
router.post('/register', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const { name, subcenterId } = req.body
    if (!name || !subcenterId) {
      return res.status(400).json({ error: 'Name and subcenterId required' })
    }

    if (
      req.user?.role === ROLES.SUBCENTER_ADMIN &&
      req.user.subcenterId !== subcenterId
    ) {
      return res.status(403).json({ error: 'Forbidden' })
    }

    const device = await prisma.device.create({
      data: {
        name,
        subcenterId,
        isOnline: false,
      },
      include: { subcenter: true },
    })

    await logAction({
      userId: req.user!.id,
      action: 'CREATE_DEVICE',
      target: `Device:${device.id}`,
      changes: { subcenterName: device.subcenter?.name || null },
      ipAddress: req.ip,
    })

    res.status(201).json(device)
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
})

// ── Get device info (protected by device JWT) ────────────────────────────────
router.get('/:id/info', deviceAuthMiddleware, async (req: AuthRequest, res) => {
  try {
    const id = req.params.id as string
    if (req.device?.deviceId !== id) {
      return res.status(403).json({ error: 'Device token mismatch' })
    }
    const device = await prisma.device.findUnique({
      where: { id },
      include: { subcenter: true },
    })
    if (!device) {
      return res.status(404).json({ error: 'Device not found' })
    }
    res.json({
      id: device.id,
      name: device.name,
      subcenterName: device.subcenter?.name || null,
      subcenterId: device.subcenterId,
      pairedAt: device.pairedAt,
    })
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
})

// ── Active live broadcast check (protected by device JWT) ───────────────────
router.get('/:id/live', deviceAuthMiddleware, async (req: AuthRequest, res) => {
  try {
    const id = req.params.id as string
    if (req.device?.deviceId !== id) {
      return res.status(403).json({ error: 'Device token mismatch' })
    }
    const live = await getActiveLiveBroadcastForDevice(id)
    res.json({ active: Boolean(live), live })
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
})

// ── Get schedule (protected by device JWT) ───────────────────────────────────
router.get('/:id/schedule', deviceAuthMiddleware, async (req: AuthRequest, res) => {
  try {
    const id = req.params.id as string

    // Verify the device token matches the requested device
    if (req.device?.deviceId !== id) {
      return res.status(403).json({ error: 'Device token mismatch' })
    }

    // Return all active schedules for this device.
    // Time/date filtering is handled by the TV player in the device's local timezone.
    const schedules = await prisma.scheduleItem.findMany({
      where: {
        deviceIds: { some: { id } },
        isActive: true,
      },
      include: {
        media: {
          include: {
            category: { select: { name: true } },
            contentType: { select: { name: true } },
          },
        },
        items: {
          orderBy: { sortOrder: 'asc' },
          include: {
            media: {
              include: {
                category: { select: { name: true } },
                contentType: { select: { name: true } },
              },
            },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    })

    // Filter out schedules where media is missing or non-recurring schedule has already expired in local timezone (BST)
    const bstParts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Dhaka',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).formatToParts(new Date())
    const part = (type: string) => bstParts.find((p) => p.type === type)?.value || '00'
    const todayStr = `${part('year')}-${part('month')}-${part('day')}`
    const hourNum = Number(part('hour')) % 24
    const nowSecondsBst = hourNum * 3600 + Number(part('minute')) * 60 + Number(part('second'))

    const parseTimeToSeconds = (timeStr: string | null | undefined, defaultSecond: number): number | null => {
      if (!timeStr || !timeStr.trim()) return null
      const parts = timeStr.trim().split(':')
      const h = Number(parts[0])
      if (!Number.isFinite(h)) return null
      const m = parts.length > 1 ? Number(parts[1]) : 0
      const s = parts.length > 2 ? Number(parts[2]) : defaultSecond
      return h * 3600 + (Number.isFinite(m) ? m : 0) * 60 + (Number.isFinite(s) ? s : defaultSecond)
    }

    const isActiveNow = (s: any): boolean => {
      const dateOk = s.isRecurring
        ? true
        : (!s.startDate || new Date(s.startDate).toISOString().slice(0, 10) <= todayStr) &&
          (!s.endDate || new Date(s.endDate).toISOString().slice(0, 10) >= todayStr)
      if (!dateOk) return false
      const startSec = parseTimeToSeconds(s.startTime, 0)
      const endSec = parseTimeToSeconds(s.endTime, 59)
      return (startSec === null || startSec <= nowSecondsBst) && (endSec === null || endSec >= nowSecondsBst)
    }

    const validSchedules = schedules.filter((s) => {
      const hasEntries = (s.items && s.items.some((it) => it.media)) || Boolean(s.media)
      if (!hasEntries) return false
      if (s.isRecurring) return true
      if (!s.endDate) return true
      const endStr = new Date(s.endDate).toISOString().slice(0, 10)
      return endStr >= todayStr
    })

    const baseUrl = process.env.API_URL || 'http://localhost:3001'

    const getDeviceUrl = async (media: any) => {
      if (!media?.url) return null
      // Use TV-optimized version for videos or converted presentations (.pptx -> .mp4) if available
      const hasTv = Boolean(media.tvUrl)
      const mediaUrl = hasTv ? media.tvUrl : media.url
      if (isS3Enabled) {
        return resolveMediaUrl(mediaUrl.replace(/^\//, ''), req)
      }
      return `${resolvePublicUrl(baseUrl, req)}${mediaUrl}`
    }

    const tierOrder: Record<string, number> = { [TIERS.TIER_1]: 1, [TIERS.TIER_2]: 2, [TIERS.TIER_3]: 3 }
    const sortedSchedules = [...validSchedules].sort(
      (a, b) => (tierOrder[a.tier] || 3) - (tierOrder[b.tier] || 3)
    )

    // Legacy native APKs (v1.10 and earlier, lacking X-App-Version >= 12) do not enforce
    // client-side tier precedence in PlayerActivity.filterActiveItems(). Protect them immediately
    // by omitting lower-tier schedules that overlap with a currently active higher-tier schedule.
    // v1.11+ APKs (X-App-Version >= 12) and Web TV browsers receive the full list for offline safety.
    const appVersion = Number(req.headers['x-app-version'] || 0)
    const ua = String(req.headers['user-agent'] || '').toLowerCase()
    const isLegacyNativeApk = appVersion < 12 && ua.includes('okhttp')

    let schedulesForClient = sortedSchedules
    if (isLegacyNativeApk) {
      const activeNow = sortedSchedules.filter(isActiveNow)
      if (activeNow.length > 0) {
        const highestActiveRank = Math.min(...activeNow.map((s) => tierOrder[s.tier] || 3))
        if (highestActiveRank < 3) {
          schedulesForClient = sortedSchedules.filter(
            (s) => !(isActiveNow(s) && (tierOrder[s.tier] || 3) > highestActiveRank)
          )
        }
      }
    }

    const mappedSchedules: any[] = []
    for (const schedule of schedulesForClient) {
      const entries =
        schedule.items && schedule.items.length > 0
          ? schedule.items.filter((it) => it.media)
          : schedule.media
            ? [{ mediaId: schedule.mediaId, sortOrder: 0, durationSec: null, media: schedule.media }]
            : []

      for (let idx = 0; idx < entries.length; idx++) {
        const entry = entries[idx]
        const media = entry.media
        if (!media) continue
        mappedSchedules.push({
          id: entries.length > 1 ? `${schedule.id}:${entry.sortOrder}` : schedule.id,
          scheduleId: schedule.id,
          sortOrder: entry.sortOrder,
          mediaId: media.id,
          durationSec: entry.durationSec ?? null,
          tier: schedule.tier,
          startDate: schedule.startDate,
          endDate: schedule.endDate,
          startTime: schedule.startTime,
          endTime: schedule.endTime,
          isRecurring: schedule.isRecurring,
          url: await getDeviceUrl(media),
          filename: media.filename,
          type: media.tvUrl ? 'video' : (media.type?.toLowerCase() || 'image'),
          size: media.tvUrl ? null : media.size,
          contentName: media.contentName || null,
          categoryName: media.category?.name || null,
          contentTypeName: media.contentType?.name || null,
        })
      }
    }

    res.json(mappedSchedules)
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
})

// ── Heartbeat (protected by device JWT) ──────────────────────────────────────
router.post('/:id/heartbeat', deviceAuthMiddleware, async (req: AuthRequest, res) => {
  try {
    const id = req.params.id as string

    if (req.device?.deviceId !== id) {
      return res.status(403).json({ error: 'Device token mismatch' })
    }

    const now = new Date()

    const device = await prisma.device.update({
      where: { id },
      data: {
        lastHeartbeat: now,
        isOnline: true,
      },
    })

    await prisma.deviceHeartbeat.create({
      data: {
        deviceId: id,
        timestamp: now,
        isOnline: true,
      },
    })

    res.json(device)
  } catch (err: any) {
    if (err.code === 'P2025') {
      return res.status(404).json({ error: 'Device not found' })
    }
    res.status(500).json({ error: err.message })
  }
})

// ── Playback (protected by device JWT) ───────────────────────────────────────
router.post('/:id/playback', deviceAuthMiddleware, async (req: AuthRequest, res) => {
  try {
    const id = req.params.id as string

    if (req.device?.deviceId !== id) {
      return res.status(403).json({ error: 'Device token mismatch' })
    }

    const { mediaId, tier, event, completed } = req.body

    if (!mediaId || !event) {
      return res.status(400).json({ error: 'mediaId and event required' })
    }

    if (event !== 'started' && event !== 'ended') {
      return res.status(400).json({ error: 'event must be started or ended' })
    }

    await recordPlaybackEvent({
      deviceId: id,
      mediaId,
      event,
      tier,
      completed,
    })

    res.json({ message: 'Playback event recorded' })
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
})

// ── Device status (admin only) ───────────────────────────────────────────────
router.get('/:id/status', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const id = req.params.id as string
    const device = await prisma.device.findUnique({
      where: { id },
      include: { subcenter: true },
    })

    if (!device) {
      return res.status(404).json({ error: 'Device not found' })
    }

    if (
      req.user?.role === ROLES.SUBCENTER_ADMIN &&
      device.subcenterId !== req.user.subcenterId
    ) {
      return res.status(403).json({ error: 'Forbidden' })
    }

    res.json(device)
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
})

// ── Sync all online devices immediately (Central Admin) ─────────────────────
router.post('/sync-all', authMiddleware, requireCentralAdmin, async (req: AuthRequest, res) => {
  try {
    if (!ioInstance) {
      return res.status(500).json({ error: 'Socket server not ready' })
    }
    const onlineDevices = await prisma.device.findMany({
      where: { isOnline: true },
      select: { id: true, name: true },
    })
    for (const d of onlineDevices) {
      ioInstance.to(`device:${d.id}`).emit('SYNC_CONTENT')
    }
    res.json({
      success: true,
      syncedCount: onlineDevices.length,
      deviceIds: onlineDevices.map((d) => d.id),
    })
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
})

export { router as deviceRouter }
