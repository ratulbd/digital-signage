import { Router } from 'express'
import { prisma } from '../services/prisma'
import { authMiddleware } from '../middleware/auth'
import { AuthRequest, ROLES, TIERS, rolePowerLevel } from '../types'
import { ioInstance } from '../services/socket'
import { logAction } from '../services/audit'
import { resolvePublicUrl, isS3Enabled, resolveMediaUrl } from '../services/s3'

const router = Router()

interface ParsedScheduleMediaItem {
  mediaId: string
  durationSec: number | null
}

function parseScheduleMediaItems(body: any): { items: ParsedScheduleMediaItem[]; error?: string } {
  const rawList: any[] = Array.isArray(body.mediaItems)
    ? body.mediaItems
    : body.mediaId
      ? [{ mediaId: body.mediaId, durationSec: null }]
      : []

  if (rawList.length === 0) {
    return { items: [], error: 'At least one media item is required' }
  }

  const parsed: ParsedScheduleMediaItem[] = []
  const seen = new Set<string>()

  for (const entry of rawList) {
    const mediaId = typeof entry === 'string' ? entry.trim() : String(entry?.mediaId || '').trim()
    if (!mediaId) {
      return { items: [], error: 'Each media item must include a valid mediaId' }
    }
    if (seen.has(mediaId)) {
      return { items: [], error: 'Duplicate media is not allowed in the same schedule' }
    }
    seen.add(mediaId)

    let durationSec: number | null = null
    if (entry && typeof entry === 'object' && entry.durationSec !== undefined && entry.durationSec !== null && entry.durationSec !== '') {
      const n = Number(entry.durationSec)
      if (!Number.isInteger(n) || n < 3 || n > 3600) {
        return { items: [], error: 'Image duration must be a whole number between 3 and 3600 seconds' }
      }
      durationSec = n
    }

    parsed.push({ mediaId, durationSec })
  }

  return { items: parsed }
}

const MEDIA_INCLUDE = {
  include: {
    category: { select: { name: true } },
    contentType: { select: { name: true } },
  },
}

const SCHEDULE_INCLUDE = {
  media: MEDIA_INCLUDE,
  items: {
    orderBy: { sortOrder: 'asc' as const },
    include: {
      media: MEDIA_INCLUDE,
    },
  },
  deviceIds: true,
}

async function resolveMediaForClient(m: any, req: any) {
  if (!m) return m
  const API_URL = process.env.API_URL || 'http://localhost:3001'
  let url = m.url
  if (url && (url.includes('/digital-signage-media/') || url.includes('202.74.241.50') || !url.startsWith('http'))) {
    url = isS3Enabled ? await resolveMediaUrl(url, req) : `${resolvePublicUrl(API_URL, req)}${url}`
  }
  let tvUrl = m.tvUrl
  if (tvUrl && (tvUrl.includes('/digital-signage-media/') || tvUrl.includes('202.74.241.50') || !tvUrl.startsWith('http'))) {
    tvUrl = isS3Enabled ? await resolveMediaUrl(tvUrl, req) : `${resolvePublicUrl(API_URL, req)}${tvUrl}`
  }
  return { ...m, url, tvUrl }
}

async function formatScheduleResponse(s: any, req: any) {
  const rawItems =
    Array.isArray(s.items) && s.items.length > 0
      ? s.items.filter((it: any) => it.media)
      : s.media
        ? [
            {
              id: `${s.id}:0`,
              scheduleId: s.id,
              mediaId: s.mediaId,
              sortOrder: 0,
              durationSec: null,
              media: s.media,
            },
          ]
        : []

  const items = await Promise.all(
    rawItems.map(async (it: any) => ({
      ...it,
      media: await resolveMediaForClient(it.media, req),
    }))
  )

  const primary = items[0]
  const fallbackMedia = s.media ? await resolveMediaForClient(s.media, req) : null
  return {
    ...s,
    mediaId: primary?.mediaId || s.mediaId,
    media: primary?.media || fallbackMedia,
    items,
    devices: s.deviceIds,
    deviceIds: s.deviceIds?.map((d: any) => d.id) || [],
  }
}

function parseHHmmToMinutes(t: string): number | null {
  if (!t || !t.includes(':')) return null
  const [hStr, mStr] = t.trim().split(':')
  const h = parseInt(hStr, 10)
  const m = parseInt(mStr, 10)
  if (isNaN(h) || isNaN(m)) return null
  return h * 60 + m
}

function formatTotalSecShort(sec: number): string {
  const s = Math.round(sec)
  if (s < 60) return `${s}s`
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const rem = s % 60
  if (h > 0) return rem > 0 ? `${h}h ${m}m ${rem}s` : m > 0 ? `${h}h ${m}m` : `${h}h`
  return rem > 0 ? `${m}m ${rem}s` : `${m}m`
}

function validateDurationAgainstContent(
  mediaItems: ParsedScheduleMediaItem[],
  mediaRecords: Array<{ id: string; type: string; durationSec: number | null }>,
  startTime: string | null | undefined,
  endTime: string | null | undefined,
  isSameDayOrRec: boolean
): string | null {
  if (!isSameDayOrRec || !startTime || !endTime) return null
  const startM = parseHHmmToMinutes(startTime)
  const endM = parseHHmmToMinutes(endTime)
  if (startM === null || endM === null) return null

  const byId = new Map(mediaRecords.map((m) => [m.id, m]))
  let totalContentSec = 0
  for (const entry of mediaItems) {
    const rec = byId.get(entry.mediaId)
    if (!rec) continue
    if (String(rec.type).toUpperCase() === 'VIDEO' && rec.durationSec && rec.durationSec > 0) {
      totalContentSec += rec.durationSec
    } else if (String(rec.type).toUpperCase() === 'IMAGE') {
      totalContentSec += entry.durationSec && entry.durationSec > 0 ? entry.durationSec : 10
    }
  }
  if (totalContentSec <= 0) return null

  const windowMins = endM - startM
  const minMins = Math.ceil(totalContentSec / 60)
  if (windowMins < minMins) {
    return `End time cannot be shorter than total content length (${formatTotalSecShort(totalContentSec)}). Minimum schedule duration is ${minMins}m.`
  }
  return null
}

// Helper: minimum tier a role can create
function minTierForRole(role: string): string {
  switch (role) {
    case ROLES.CENTRAL_ADMIN:  return TIERS.TIER_1
    case ROLES.COMPANY_ADMIN:  return TIERS.TIER_1
    case ROLES.CIRCLE_ADMIN:   return TIERS.TIER_2
    default:                   return TIERS.TIER_3
  }
}

// Helper: tiers that a role can override (i.e., tiers strictly below theirs)
function overridableTiers(role: string): string[] {
  switch (role) {
    case ROLES.CENTRAL_ADMIN: return [TIERS.TIER_1, TIERS.TIER_2, TIERS.TIER_3]
    case ROLES.COMPANY_ADMIN: return [TIERS.TIER_2, TIERS.TIER_3]
    case ROLES.CIRCLE_ADMIN:  return [TIERS.TIER_3]
    default:                  return []
  }
}

// GET /api/schedules — scoped
router.get('/', authMiddleware, async (req: AuthRequest, res) => {
  try {
    let where: any = {}

    if (req.user?.role === ROLES.CENTRAL_ADMIN) {
      // sees everything
    } else if (req.user?.role === ROLES.COMPANY_ADMIN && req.user.companyId) {
      where = { companyId: req.user.companyId }
    } else if (req.user?.role === ROLES.CIRCLE_ADMIN && req.user.circleId) {
      where = {
        OR: [
          { circleId: req.user.circleId },
          // Also see company-level schedules (TIER_1) affecting their circle
          { tier: TIERS.TIER_1, companyId: req.user.companyId || undefined },
        ],
      }
    } else if (req.user?.role === ROLES.SUBCENTER_ADMIN) {
      // Resolve their subcenter
      const subcenterId = req.user.subcenterId
      const userFull = await prisma.user.findUnique({
        where: { id: req.user.id },
        include: { subcenter: { include: { circle: true } } },
      })
      const circleId = req.user.circleId || userFull?.subcenter?.circleId
      const companyId = req.user.companyId || userFull?.subcenter?.circle?.companyId

      where = {
        OR: [
          // Their own TIER_3 schedules
          { createdBy: req.user.id, tier: TIERS.TIER_3 },
          // TIER_2 from their circle
          { tier: TIERS.TIER_2, circleId: circleId || undefined },
          // TIER_1 from their company
          { tier: TIERS.TIER_1, companyId: companyId || undefined },
        ],
      }
    } else {
      return res.status(403).json({ error: 'Forbidden' })
    }

    const schedules = await prisma.scheduleItem.findMany({
      where,
      include: SCHEDULE_INCLUDE,
      orderBy: { createdAt: 'desc' },
    })

    const mapped = (await Promise.all(schedules.map((s) => formatScheduleResponse(s, req))))
      .filter((s: any) => s.media || s.items.length > 0)

    res.json(mapped)
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
})

// POST /api/schedules — create schedule
router.post('/', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const { tier, deviceIds, startDate, endDate, startTime, endTime, isRecurring } = req.body
    const { items: mediaItems, error: mediaErr } = parseScheduleMediaItems(req.body)

    if (mediaErr) {
      return res.status(400).json({ error: mediaErr })
    }

    if (!tier || !deviceIds || !Array.isArray(deviceIds) || deviceIds.length === 0) {
      return res.status(400).json({ error: 'mediaItems (or mediaId), tier, and non-empty deviceIds[] required' })
    }

    const mediaRecords = await prisma.media.findMany({
      where: { id: { in: mediaItems.map((m) => m.mediaId) } },
      select: { id: true, type: true, durationSec: true },
    })
    if (mediaRecords.length !== mediaItems.length) {
      return res.status(400).json({ error: 'One or more selected media items do not exist' })
    }

    if (isRecurring && (!startTime || !endTime)) {
      return res.status(400).json({ error: 'Recurring schedules require startTime and endTime' })
    }

    if (startDate && endDate && String(endDate).slice(0, 10) < String(startDate).slice(0, 10)) {
      return res.status(400).json({ error: 'End date cannot be earlier than start date' })
    }

    const isSameDayOrRec = !startDate || !endDate || String(startDate).slice(0, 10) === String(endDate).slice(0, 10) || isRecurring
    if (startTime && endTime && isSameDayOrRec && String(endTime) <= String(startTime)) {
      return res.status(400).json({ error: 'End time must be after start time' })
    }

    const minDurErr = validateDurationAgainstContent(mediaItems, mediaRecords, startTime, endTime, isSameDayOrRec)
    if (minDurErr) {
      return res.status(400).json({ error: minDurErr })
    }

    const role = req.user!.role
    const allowedTiers =
      role === ROLES.CENTRAL_ADMIN ? [TIERS.TIER_1, TIERS.TIER_2, TIERS.TIER_3] :
      role === ROLES.COMPANY_ADMIN  ? [TIERS.TIER_1, TIERS.TIER_2, TIERS.TIER_3] :
      role === ROLES.CIRCLE_ADMIN   ? [TIERS.TIER_2, TIERS.TIER_3] :
                                      [TIERS.TIER_3]

    if (!allowedTiers.includes(tier)) {
      return res.status(403).json({ error: `Your role can only create: ${allowedTiers.join(', ')}` })
    }

    // SUBCENTER_ADMIN — must own all devices
    if (role === ROLES.SUBCENTER_ADMIN) {
      const devices = await prisma.device.findMany({ where: { id: { in: deviceIds } } })
      const unauthorized = devices.some((d) => d.subcenterId !== req.user!.subcenterId)
      if (unauthorized) {
        return res.status(403).json({ error: 'Can only schedule for devices in your subcenter' })
      }
    }

    // CIRCLE_ADMIN — devices must be in their circle's subcenters
    if (role === ROLES.CIRCLE_ADMIN) {
      const devices = await prisma.device.findMany({
        where: { id: { in: deviceIds } },
        include: { subcenter: true },
      })
      const unauthorized = devices.some((d) => d.subcenter.circleId !== req.user!.circleId)
      if (unauthorized) {
        return res.status(403).json({ error: 'Can only schedule for devices in your circle' })
      }
    }

    // COMPANY_ADMIN — devices must be in their company's circles
    if (role === ROLES.COMPANY_ADMIN) {
      const devices = await prisma.device.findMany({
        where: { id: { in: deviceIds } },
        include: { subcenter: { include: { circle: true } } },
      })
      const unauthorized = devices.some((d) => !d.subcenter.circle || d.subcenter.circle.companyId !== req.user!.companyId)
      if (unauthorized) {
        return res.status(403).json({ error: 'Can only schedule for devices in your company' })
      }
    }

    // Note: Multiple schedules can coexist across tiers. The player runtime precedence
    // engine plays higher tiers first (TIER_1 > TIER_2 > TIER_3) and loops items within the same tier.

    // Resolve hierarchy IDs for this schedule
    const userFull = await prisma.user.findUnique({
      where: { id: req.user!.id },
      include: { subcenter: { include: { circle: true } }, circle: true },
    })
    const companyId = req.user!.companyId
      || userFull?.circle?.companyId
      || userFull?.subcenter?.circle?.companyId
      || null
    const circleId = req.user!.circleId
      || userFull?.subcenter?.circleId
      || null

    const schedule = await prisma.scheduleItem.create({
      data: {
        mediaId: mediaItems[0].mediaId,
        tier,
        startDate: startDate ? new Date(startDate) : null,
        endDate: endDate ? new Date(endDate) : null,
        startTime: startTime || null,
        endTime: endTime || null,
        isRecurring: isRecurring || false,
        isActive: true,
        createdBy: req.user!.id,
        companyId,
        circleId,
        deviceIds: { connect: deviceIds.map((id: string) => ({ id })) },
        items: {
          create: mediaItems.map((m, idx) => ({
            mediaId: m.mediaId,
            sortOrder: idx,
            durationSec: m.durationSec,
          })),
        },
      },
      include: SCHEDULE_INCLUDE,
    })

    await logAction({
      userId: req.user!.id,
      action: 'CREATE_SCHEDULE',
      target: `Schedule:${schedule.id}`,
      changes: { mediaId: mediaItems[0].mediaId, mediaItems, tier, deviceIds },
      ipAddress: req.ip,
    })

    // Notify affected devices to re-fetch their schedule
    if (ioInstance) {
      for (const dId of deviceIds as string[]) {
        ioInstance.to(`device:${dId}`).emit('SYNC_CONTENT')
      }
    }

    res.status(201).json(await formatScheduleResponse(schedule, req))
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
})

// PUT /api/schedules/:id & POST /api/schedules/:id/update
const handleScheduleUpdate = async (req: AuthRequest, res: any) => {
  try {
    const id = req.params.id as string
    const { mediaId, mediaItems: rawMediaItems, tier, deviceIds, startDate, endDate, startTime, endTime, isRecurring, isActive } = req.body

    const existing = await prisma.scheduleItem.findUnique({
      where: { id },
      include: { deviceIds: true, items: { orderBy: { sortOrder: 'asc' } } },
    })
    if (!existing) return res.status(404).json({ error: 'Schedule not found' })

    const role = req.user!.role
    const power = rolePowerLevel(role)
    // Must own the schedule OR be higher power
    if (existing.createdBy !== req.user!.id && power <= rolePowerLevel(ROLES.SUBCENTER_ADMIN)) {
      return res.status(403).json({ error: 'Can only edit your own schedules' })
    }

    let parsedItems: ParsedScheduleMediaItem[] | null = null
    if (rawMediaItems !== undefined || mediaId !== undefined) {
      const parsed = parseScheduleMediaItems(req.body)
      if (parsed.error) {
        return res.status(400).json({ error: parsed.error })
      }
      const existsCheck = await prisma.media.findMany({
        where: { id: { in: parsed.items.map((m) => m.mediaId) } },
        select: { id: true },
      })
      if (existsCheck.length !== parsed.items.length) {
        return res.status(400).json({ error: 'One or more selected media items do not exist' })
      }
      parsedItems = parsed.items
    }

    const effectiveStartDate = startDate !== undefined ? (startDate ? String(startDate).slice(0, 10) : null) : (existing.startDate ? existing.startDate.toISOString().slice(0, 10) : null)
    const effectiveEndDate = endDate !== undefined ? (endDate ? String(endDate).slice(0, 10) : null) : (existing.endDate ? existing.endDate.toISOString().slice(0, 10) : null)
    const effectiveStartTime = startTime !== undefined ? (startTime || null) : existing.startTime
    const effectiveEndTime = endTime !== undefined ? (endTime || null) : existing.endTime
    const effectiveRecurring = isRecurring !== undefined ? Boolean(isRecurring) : existing.isRecurring

    if (effectiveRecurring && (!effectiveStartTime || !effectiveEndTime)) {
      return res.status(400).json({ error: 'Recurring schedules require startTime and endTime' })
    }
    if (effectiveStartDate && effectiveEndDate && effectiveEndDate < effectiveStartDate) {
      return res.status(400).json({ error: 'End date cannot be earlier than start date' })
    }
    const isSameDayOrRec = !effectiveStartDate || !effectiveEndDate || effectiveStartDate === effectiveEndDate || effectiveRecurring
    if (effectiveStartTime && effectiveEndTime && isSameDayOrRec && effectiveEndTime <= effectiveStartTime) {
      return res.status(400).json({ error: 'End time must be after start time' })
    }

    const effectiveMediaItems: ParsedScheduleMediaItem[] = parsedItems
      ?? (existing.items && existing.items.length > 0
        ? existing.items.map((it) => ({ mediaId: it.mediaId, durationSec: it.durationSec ?? null }))
        : [{ mediaId: existing.mediaId, durationSec: null }])

    const effectiveMediaRecords = await prisma.media.findMany({
      where: { id: { in: effectiveMediaItems.map((m) => m.mediaId) } },
      select: { id: true, type: true, durationSec: true },
    })
    const minDurErr = validateDurationAgainstContent(
      effectiveMediaItems,
      effectiveMediaRecords,
      effectiveStartTime,
      effectiveEndTime,
      isSameDayOrRec
    )
    if (minDurErr) {
      return res.status(400).json({ error: minDurErr })
    }

    const updateData: any = {}
    if (parsedItems && parsedItems.length > 0) updateData.mediaId = parsedItems[0].mediaId
    if (tier) updateData.tier = tier
    if (startDate !== undefined) updateData.startDate = startDate ? new Date(startDate) : null
    if (endDate !== undefined) updateData.endDate = endDate ? new Date(endDate) : null
    if (startTime !== undefined) updateData.startTime = startTime || null
    if (endTime !== undefined) updateData.endTime = endTime || null
    if (isRecurring !== undefined) updateData.isRecurring = isRecurring
    if (isActive !== undefined) updateData.isActive = isActive
    if (deviceIds && Array.isArray(deviceIds)) {
      updateData.deviceIds = { set: deviceIds.map((dId: string) => ({ id: dId })) }
    }

    const schedule = await prisma.$transaction(async (tx) => {
      if (parsedItems) {
        await tx.scheduleMediaItem.deleteMany({ where: { scheduleId: id } })
        await tx.scheduleMediaItem.createMany({
          data: parsedItems.map((m, idx) => ({
            scheduleId: id,
            mediaId: m.mediaId,
            sortOrder: idx,
            durationSec: m.durationSec,
          })),
        })
      }
      return tx.scheduleItem.update({
        where: { id },
        data: updateData,
        include: SCHEDULE_INCLUDE,
      })
    })

    await logAction({
      userId: req.user!.id,
      action: 'UPDATE_SCHEDULE',
      target: `Schedule:${id}`,
      changes: parsedItems ? { ...updateData, mediaItems: parsedItems } : updateData,
      ipAddress: req.ip,
    })

    // Notify affected devices to re-fetch their schedule (both previously and newly assigned)
    if (ioInstance) {
      const targetDeviceIds = new Set<string>(existing.deviceIds.map((d: any) => d.id))
      for (const d of schedule.deviceIds) {
        targetDeviceIds.add(d.id)
      }
      for (const dId of targetDeviceIds) {
        ioInstance.to(`device:${dId}`).emit('SYNC_CONTENT')
      }
    }

    res.json(await formatScheduleResponse(schedule, req))
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
}

router.put('/:id', authMiddleware, handleScheduleUpdate)
router.post('/:id/update', authMiddleware, handleScheduleUpdate)
router.post('/:id', authMiddleware, handleScheduleUpdate)

// POST /api/schedules/:id/toggle
router.post('/:id/toggle', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const id = req.params.id as string
    const existing = await prisma.scheduleItem.findUnique({ where: { id } })
    if (!existing) return res.status(404).json({ error: 'Schedule not found' })

    const role = req.user!.role
    const power = rolePowerLevel(role)
    if (existing.createdBy !== req.user!.id && power <= rolePowerLevel(ROLES.SUBCENTER_ADMIN)) {
      return res.status(403).json({ error: 'Can only toggle your own schedules' })
    }

    const schedule = await prisma.scheduleItem.update({
      where: { id },
      data: { isActive: !existing.isActive },
      include: SCHEDULE_INCLUDE,
    })

    await logAction({
      userId: req.user!.id,
      action: 'TOGGLE_SCHEDULE',
      target: `Schedule:${id}`,
      changes: { isActive: schedule.isActive },
      ipAddress: req.ip,
    })

    // Notify affected devices to re-fetch their schedule
    if (ioInstance) {
      for (const d of schedule.deviceIds) {
        ioInstance.to(`device:${d.id}`).emit('SYNC_CONTENT')
      }
    }

    res.json(await formatScheduleResponse(schedule, req))
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
})

// POST /api/schedules/:id/override — push emergency override to devices
router.post('/:id/override', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const id = req.params.id as string
    const { deviceIds } = req.body
    const role = req.user!.role

    // Only CIRCLE_ADMIN+ can override
    if (rolePowerLevel(role) < rolePowerLevel(ROLES.CIRCLE_ADMIN)) {
      return res.status(403).json({ error: 'Forbidden: Circle Admin or above required' })
    }

    if (!deviceIds || !Array.isArray(deviceIds)) {
      return res.status(400).json({ error: 'deviceIds[] required' })
    }

    const schedule = await prisma.scheduleItem.findUnique({
      where: { id },
      include: {
        items: { orderBy: { sortOrder: 'asc' } },
      },
    })
    if (!schedule) return res.status(404).json({ error: 'Schedule not found' })

    const targetMediaId = schedule.items?.[0]?.mediaId || schedule.mediaId
    const media = await prisma.media.findUnique({ where: { id: targetMediaId } })
    if (!media) return res.status(404).json({ error: 'Media not found' })

    // Scope: CIRCLE_ADMIN can only override TIER_3 schedules
    if (role === ROLES.CIRCLE_ADMIN && schedule.tier === TIERS.TIER_1) {
      return res.status(403).json({ error: 'Circle Admin cannot override Company-level schedules' })
    }
    // COMPANY_ADMIN cannot override CENTRAL_ADMIN (TIER_1 from central) — but can set TIER_1 themselves
    // CENTRAL_ADMIN can override everything

    const API_URL = process.env.API_URL || 'http://localhost:3001'
    const useTvUrl = Boolean(media.tvUrl)
    const sourceUrl = useTvUrl ? media.tvUrl : media.url
    let mediaUrl = sourceUrl?.startsWith('http') ? sourceUrl : `${resolvePublicUrl(API_URL, req)}${sourceUrl}`
    if (isS3Enabled && sourceUrl) {
      mediaUrl = await resolveMediaUrl(sourceUrl.replace(/^\//, ''), req)
    }

    if (ioInstance) {
      for (const deviceId of deviceIds as string[]) {
        ioInstance.to(`device:${deviceId}`).emit('PLAY_OVERRIDE', {
          mediaId: targetMediaId,
          url: mediaUrl,
          tier: role === ROLES.CIRCLE_ADMIN ? TIERS.TIER_2 : TIERS.TIER_1,
        })
      }
    }

    await logAction({
      userId: req.user!.id,
      action: 'OVERRIDE_SCHEDULE',
      target: `Schedule:${id}`,
      changes: { deviceIds },
      ipAddress: req.ip,
    })

    res.json({ message: 'Override triggered', scheduleId: id, deviceIds })
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
})

// DELETE /api/schedules/:id & POST /api/schedules/:id/delete
const handleScheduleDelete = async (req: AuthRequest, res: any) => {
  try {
    const id = req.params.id as string
    const schedule = await prisma.scheduleItem.findUnique({ where: { id }, include: { deviceIds: true } })
    if (!schedule) return res.status(404).json({ error: 'Schedule not found' })

    const role = req.user!.role
    const power = rolePowerLevel(role)
    if (schedule.createdBy !== req.user!.id && power <= rolePowerLevel(ROLES.SUBCENTER_ADMIN)) {
      return res.status(403).json({ error: 'Forbidden' })
    }

    // Notify affected devices to re-fetch their schedule
    if (ioInstance) {
      for (const d of schedule.deviceIds) {
        ioInstance.to(`device:${d.id}`).emit('SYNC_CONTENT')
      }
    }

    await logAction({
      userId: req.user!.id,
      action: 'DELETE_SCHEDULE',
      target: `Schedule:${id}`,
      ipAddress: req.ip,
    })

    await prisma.scheduleItem.delete({ where: { id } })
    res.json({ message: 'Schedule deleted' })
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
}

router.delete('/:id', authMiddleware, handleScheduleDelete)
router.post('/:id/delete', authMiddleware, handleScheduleDelete)

export { router as scheduleRouter }
