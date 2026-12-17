import { Router } from 'express'
import { prisma } from '../services/prisma'
import { authMiddleware } from '../middleware/auth'
import { AuthRequest, ROLES } from '../types'

const router = Router()

// Resolve audit log targets (e.g. "Device:uuid") to human-readable names
async function resolveAuditNames(logs: Array<{ target: string }>): Promise<Map<string, string>> {
  const nameMap = new Map<string, string>()

  // Parse targets into buckets by type
  const buckets: Record<string, string[]> = {}
  logs.forEach((log) => {
    const match = log.target.match(/^(User|Device|Media|Schedule|Company|Circle|Subcenter):(.*)$/)
    if (match) {
      const [, type, id] = match
      if (!buckets[type]) buckets[type] = []
      buckets[type].push(id)
    }
  })

  // Batch fetch names for each type
  if (buckets.Device?.length) {
    const items = await prisma.device.findMany({
      where: { id: { in: buckets.Device } },
      select: { id: true, name: true },
    })
    items.forEach((d) => nameMap.set(`Device:${d.id}`, d.name))
  }
  if (buckets.User?.length) {
    const items = await prisma.user.findMany({
      where: { id: { in: buckets.User } },
      select: { id: true, name: true, email: true },
    })
    items.forEach((u) => nameMap.set(`User:${u.id}`, u.name || u.email))
  }
  if (buckets.Media?.length) {
    const items = await prisma.media.findMany({
      where: { id: { in: buckets.Media } },
      select: { id: true, filename: true },
    })
    items.forEach((m) => nameMap.set(`Media:${m.id}`, m.filename))
  }
  if (buckets.Schedule?.length) {
    const items = await prisma.scheduleItem.findMany({
      where: { id: { in: buckets.Schedule } },
      include: { media: { select: { filename: true } } },
    })
    items.forEach((s) => nameMap.set(`Schedule:${s.id}`, s.media?.filename || 'schedule'))
  }
  if (buckets.Company?.length) {
    const items = await prisma.company.findMany({
      where: { id: { in: buckets.Company } },
      select: { id: true, name: true },
    })
    items.forEach((c) => nameMap.set(`Company:${c.id}`, c.name))
  }
  if (buckets.Circle?.length) {
    const items = await prisma.circle.findMany({
      where: { id: { in: buckets.Circle } },
      select: { id: true, name: true },
    })
    items.forEach((c) => nameMap.set(`Circle:${c.id}`, c.name))
  }
  if (buckets.Subcenter?.length) {
    const items = await prisma.subcenter.findMany({
      where: { id: { in: buckets.Subcenter } },
      select: { id: true, name: true },
    })
    items.forEach((s) => nameMap.set(`Subcenter:${s.id}`, s.name))
  }

  return nameMap
}

// Format audit log action + target into a human-readable sentence
function formatAuditMessage(
  action: string,
  target: string,
  nameMap: Map<string, string>,
  changes?: Record<string, any> | null
): string {
  const actionMap: Record<string, string> = {
    LOGIN: 'logged in',
    LOGOUT: 'logged out',
    CREATE_USER: 'created user',
    DELETE_USER: 'deleted user',
    CREATE_DEVICE: 'registered device',
    DELETE_DEVICE: 'deleted device',
    PAIR_DEVICE: 'paired device',
    REPAIR_DEVICE: 'generated repair code for',
    CREATE_MEDIA: 'uploaded media',
    DELETE_MEDIA: 'deleted media',
    CREATE_SCHEDULE: 'created schedule',
    UPDATE_SCHEDULE: 'updated schedule',
    DELETE_SCHEDULE: 'deleted schedule',
    TOGGLE_SCHEDULE: 'toggled schedule',
    OVERRIDE_SCHEDULE: 'triggered emergency override',
    CREATE_COMPANY: 'created company',
    DELETE_COMPANY: 'deleted company',
    CREATE_CIRCLE: 'created circle',
    DELETE_CIRCLE: 'deleted circle',
    CREATE_SUBCENTER: 'created subcenter',
    DELETE_SUBCENTER: 'deleted subcenter',
    CHANGE_PASSWORD: 'changed password',
  }
  const verb = actionMap[action] || action.toLowerCase().replace(/_/g, ' ')
  const resolvedName = nameMap.get(target)
  const scName = changes?.subcenterName || null

  // Build parent context string from changes
  const buildContext = (): string => {
    const parts: string[] = []
    if (changes?.circleName) parts.push(changes.circleName)
    if (changes?.companyName) parts.push(changes.companyName)
    if (changes?.subcenterName) parts.push(changes.subcenterName)
    return parts.join(' / ')
  }

  const context = buildContext()

  // Helper to append hierarchy context
  const withContext = (msg: string): string => {
    if (!context) return msg

    if (action === 'DELETE_DEVICE') return `${msg} from ${context}`
    if (action === 'PAIR_DEVICE') return `${msg} with ${context}`
    if (action === 'REPAIR_DEVICE') return `${msg} with ${context}`
    if (action === 'CREATE_DEVICE') return `${msg} in ${context}`

    if (action === 'CREATE_USER' || action === 'DELETE_USER') return `${msg} in ${context}`
    if (action === 'CREATE_CIRCLE' || action === 'DELETE_CIRCLE') return `${msg} in ${context}`
    if (action === 'CREATE_SUBCENTER' || action === 'DELETE_SUBCENTER') return `${msg} in ${context}`

    return msg
  }

  if (resolvedName) {
    return withContext(`${verb} ${resolvedName}`)
  }

  // If entity was deleted, we can't resolve its name — show a clean fallback
  const typeMatch = target.match(/^(User|Device|Media|Schedule|Company|Circle|Subcenter):/)
  if (typeMatch) {
    const type = typeMatch[1].toLowerCase()
    // Strip the entity type from the verb to avoid duplication, e.g. "deleted device" → "deleted a device"
    const cleanVerb = verb.replace(new RegExp(`\\s${type}$`), '').trim()
    return withContext(`${cleanVerb || verb} a ${type}`)
  }

  return `${verb} ${target}`
}

const BST_OFFSET_MS = 6 * 60 * 60 * 1000
const DAY_MS = 24 * 60 * 60 * 1000
const HEARTBEAT_INTERVAL_MS = 60 * 1000
const SESSION_GAP_MS = 3 * 60 * 1000
const ONLINE_THRESHOLD_MS = 5 * 60 * 1000

/** Convert a Date to YYYY-MM-DD in Bangladesh Standard Time (UTC+06:00). */
function toBSTDateKey(date: Date): string {
  return new Date(date.getTime() + BST_OFFSET_MS).toISOString().slice(0, 10)
}

/** Return BST start/end Date bounds for the current BST calendar day. */
function getTodayRangeBST(now = new Date()): { todayStr: string; start: Date; end: Date } {
  const todayStr = toBSTDateKey(now)
  return {
    todayStr,
    start: new Date(`${todayStr}T00:00:00.000+06:00`),
    end: new Date(`${todayStr}T23:59:59.999+06:00`),
  }
}

/** Parse optional YYYY-MM-DD query dates into inclusive BST day boundaries. */
function parseDateRangeBST(
  startDate?: string,
  endDate?: string
): { start: Date | null; end: Date | null; startStr: string | null; endStr: string | null } {
  let start: Date | null = null
  let end: Date | null = null
  const startStr = startDate && startDate.trim() ? startDate.trim().slice(0, 10) : null
  const endStr = endDate && endDate.trim() ? endDate.trim().slice(0, 10) : null

  if (startStr && /^\d{4}-\d{2}-\d{2}$/.test(startStr)) {
    start = new Date(`${startStr}T00:00:00.000+06:00`)
  }
  if (endStr && /^\d{4}-\d{2}-\d{2}$/.test(endStr)) {
    end = new Date(`${endStr}T23:59:59.999+06:00`)
  }
  return { start, end, startStr, endStr }
}

function clipDurationMs(startMs: number, endMs: number, winStartMs: number, winEndMs: number): number {
  const s = Math.max(startMs, winStartMs)
  const e = Math.min(endMs, winEndMs)
  return e > s ? e - s : 0
}

/** Attribute an interval [startMs, endMs] across BST calendar day keys. */
function splitByBSTDay(startMs: number, endMs: number, onSlice: (dateKey: string, ms: number) => void): void {
  if (endMs <= startMs) return
  let cursor = startMs
  while (cursor < endMs) {
    const dayKey = toBSTDateKey(new Date(cursor))
    const nextMidnightMs = new Date(`${dayKey}T00:00:00.000+06:00`).getTime() + DAY_MS
    const sliceEnd = Math.min(endMs, nextMidnightMs)
    onSlice(dayKey, sliceEnd - cursor)
    cursor = sliceEnd
  }
}

interface ReconstructedSession {
  id: string
  deviceId: string
  onAtMs: number
  offAtMs: number | null
  effectiveEndMs: number
  heartbeats: number
  isActive: boolean
}

/** Reconstruct contiguous ON/OFF power sessions from a device's sorted heartbeats. */
function reconstructDeviceSessions(
  device: { id: string; isOnline: boolean },
  heartbeatsSorted: Array<{ id: string; timestamp: Date; isOnline: boolean }>,
  nowMs: number
): ReconstructedSession[] {
  const sessions: ReconstructedSession[] = []
  let startMs: number | null = null
  let lastOnMs: number | null = null
  let hbCount = 0
  let firstId = ''

  const pushClosed = (endMs: number) => {
    if (startMs === null || lastOnMs === null) return
    const safeEnd = Math.max(endMs, startMs + HEARTBEAT_INTERVAL_MS)
    sessions.push({
      id: firstId || `${device.id}-${startMs}`,
      deviceId: device.id,
      onAtMs: startMs,
      offAtMs: safeEnd,
      effectiveEndMs: safeEnd,
      heartbeats: hbCount,
      isActive: false,
    })
    startMs = null
    lastOnMs = null
    hbCount = 0
    firstId = ''
  }

  for (const hb of heartbeatsSorted) {
    const t = hb.timestamp.getTime()
    if (hb.isOnline) {
      if (startMs === null) {
        startMs = t
        lastOnMs = t
        hbCount = 1
        firstId = hb.id
      } else if (lastOnMs !== null && t - lastOnMs <= SESSION_GAP_MS) {
        lastOnMs = t
        hbCount += 1
      } else if (lastOnMs !== null) {
        pushClosed(lastOnMs + HEARTBEAT_INTERVAL_MS)
        startMs = t
        lastOnMs = t
        hbCount = 1
        firstId = hb.id
      }
    } else if (startMs !== null && lastOnMs !== null) {
      const explicitEnd = t - lastOnMs <= SESSION_GAP_MS ? t : lastOnMs + HEARTBEAT_INTERVAL_MS
      pushClosed(explicitEnd)
    }
  }

  if (startMs !== null && lastOnMs !== null) {
    const stillOnline = device.isOnline && nowMs - lastOnMs <= SESSION_GAP_MS
    if (stillOnline) {
      sessions.push({
        id: firstId || `${device.id}-${startMs}`,
        deviceId: device.id,
        onAtMs: startMs,
        offAtMs: null,
        effectiveEndMs: Math.max(nowMs, startMs + HEARTBEAT_INTERVAL_MS),
        heartbeats: hbCount,
        isActive: true,
      })
    } else {
      pushClosed(lastOnMs + HEARTBEAT_INTERVAL_MS)
    }
  }

  return sessions
}

/** Calculate total duration in hours from PlaybackLog rows. */
function calculatePlaybackHours(
  logs: Array<{ deviceId: string; startedAt: Date; endedAt: Date | null }>,
  devices: Array<{ id: string; isOnline: boolean; lastHeartbeat: Date }>,
  nowMs = Date.now()
): number {
  const deviceMap = new Map(devices.map((d) => [d.id, d]))
  let totalMs = 0

  for (const log of logs) {
    if (log.endedAt) {
      const delta = log.endedAt.getTime() - log.startedAt.getTime()
      if (delta > 0) totalMs += delta
    } else {
      const device = deviceMap.get(log.deviceId)
      const isOnline =
        device?.isOnline && nowMs - new Date(device.lastHeartbeat).getTime() < ONLINE_THRESHOLD_MS
      if (isOnline) {
        const delta = nowMs - log.startedAt.getTime()
        if (delta > 0) totalMs += delta
      }
    }
  }

  return totalMs / (1000 * 60 * 60)
}

// Helper function to resolve role-scoped device filters
function getDeviceWhereForUser(user?: AuthRequest['user']): any {
  if (!user) return { id: 'none' }
  if (user.role === ROLES.CENTRAL_ADMIN) {
    return {}
  }
  if (user.role === ROLES.COMPANY_ADMIN && user.companyId) {
    return {
      subcenter: {
        circle: { companyId: user.companyId },
      },
    }
  }
  if (user.role === ROLES.CIRCLE_ADMIN && user.circleId) {
    return {
      subcenter: { circleId: user.circleId },
    }
  }
  if (user.role === ROLES.SUBCENTER_ADMIN && user.subcenterId) {
    return { subcenterId: user.subcenterId }
  }
  return { id: 'none' }
}

function getCategoryWhereForUser(user?: AuthRequest['user']): any {
  if (!user || user.role === ROLES.CENTRAL_ADMIN) return {}
  return {
    OR: [
      { companyId: null },
      { companyId: user.companyId || undefined },
      { media: { some: { isPublic: true } } },
    ],
  }
}

router.get('/dashboard', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const now = new Date()
    const nowMs = now.getTime()
    const deviceWhere = getDeviceWhereForUser(req.user)

    const totalDevices = await prisma.device.count({ where: deviceWhere })
    const onlineDevicesCount = await prisma.device.count({
      where: { ...deviceWhere, isOnline: true },
    })
    const offlineDevices = totalDevices - onlineDevicesCount

    const devices = await prisma.device.findMany({
      where: deviceWhere,
      select: { id: true, name: true, isOnline: true, lastHeartbeat: true },
    })

    const deviceIds = devices.map((d) => d.id)
    const playbackWhere = { deviceId: { in: deviceIds } }
    const { start: bstTodayStart, end: bstTodayEnd } = getTodayRangeBST(now)

    const [allLogs, todayLogs, allDeviceHeartbeats] = await Promise.all([
      prisma.playbackLog.findMany({ where: playbackWhere }),
      prisma.playbackLog.findMany({
        where: {
          ...playbackWhere,
          startedAt: { gte: bstTodayStart, lte: bstTodayEnd },
        },
      }),
      deviceIds.length
        ? prisma.deviceHeartbeat.findMany({
            where: { deviceId: { in: deviceIds } },
            select: { id: true, deviceId: true, timestamp: true, isOnline: true },
            orderBy: { timestamp: 'asc' },
          })
        : Promise.resolve([]),
    ])

    const hbByDevice = new Map<string, Array<{ id: string; timestamp: Date; isOnline: boolean }>>()
    for (const hb of allDeviceHeartbeats) {
      const arr = hbByDevice.get(hb.deviceId) || []
      arr.push(hb)
      hbByDevice.set(hb.deviceId, arr)
    }

    let totalHeartbeatMs = 0
    let todayHeartbeatMs = 0
    for (const d of devices) {
      const sessions = reconstructDeviceSessions(d, hbByDevice.get(d.id) || [], nowMs)
      for (const s of sessions) {
        totalHeartbeatMs += s.effectiveEndMs - s.onAtMs
        todayHeartbeatMs += clipDurationMs(s.onAtMs, s.effectiveEndMs, bstTodayStart.getTime(), bstTodayEnd.getTime())
      }
    }

    const totalScreenTimeHrs = Math.max(
      calculatePlaybackHours(allLogs, devices, nowMs),
      totalHeartbeatMs / (1000 * 60 * 60)
    )
    const todayScreenTimeHrs = Math.max(
      calculatePlaybackHours(todayLogs, devices, nowMs),
      todayHeartbeatMs / (1000 * 60 * 60)
    )

    const topMedia = await prisma.media.findMany({
      where: deviceIds.length
        ? {
            playbackLogs: {
              some: {
                deviceId: { in: deviceIds },
              },
            },
          }
        : undefined,
      include: {
        category: { select: { name: true } },
        contentType: { select: { name: true } },
        _count: {
          select: { playbackLogs: true },
        },
      },
      orderBy: {
        playbackLogs: { _count: 'desc' },
      },
      take: 5,
    })

    const formattedTopMedia = topMedia.map((m) => ({
      id: m.id,
      contentName: m.contentName || m.filename,
      filename: m.filename,
      categoryName: m.category?.name || null,
      contentTypeName: m.contentType?.name || null,
      url: m.url,
      type: m.type,
      playCount: m._count.playbackLogs,
    }))

    const sevenDaysAgo = new Date(bstTodayStart.getTime() - 6 * DAY_MS)
    const plays = await prisma.playbackLog.findMany({
      where: {
        ...playbackWhere,
        startedAt: { gte: sevenDaysAgo },
      },
      select: { startedAt: true },
    })

    const playsMap = new Map<string, number>()
    for (let i = 6; i >= 0; i--) {
      playsMap.set(toBSTDateKey(new Date(nowMs - i * DAY_MS)), 0)
    }
    for (const p of plays) {
      const key = toBSTDateKey(p.startedAt)
      if (playsMap.has(key)) {
        playsMap.set(key, (playsMap.get(key) || 0) + 1)
      }
    }

    const playsOverTime = Array.from(playsMap.entries())
      .map(([date, count]) => ({ date, count }))
      .sort((a, b) => a.date.localeCompare(b.date))

    const twentyFourHoursAgo = new Date(nowMs - DAY_MS)
    const recentHeartbeats = allDeviceHeartbeats.filter((h) => h.timestamp >= twentyFourHoursAgo)
    const heartbeatGroups = new Map<string, Array<{ isOnline: boolean }>>()
    for (const hb of recentHeartbeats) {
      const arr = heartbeatGroups.get(hb.deviceId) || []
      arr.push(hb)
      heartbeatGroups.set(hb.deviceId, arr)
    }

    const deviceUptime = devices.map((device) => {
      const heartbeats = heartbeatGroups.get(device.id) || []
      const total = heartbeats.length || 1
      const onlineCount = heartbeats.filter((h) => h.isOnline).length
      return {
        deviceId: device.id,
        deviceName: device.name,
        uptime: Math.round((onlineCount / total) * 100),
      }
    })

    const totalHeartbeats = recentHeartbeats.length
    const onlineHeartbeats = recentHeartbeats.filter((h) => h.isOnline).length
    const networkQuality = totalHeartbeats > 0 ? Math.round((onlineHeartbeats / totalHeartbeats) * 100) : 0

    const schedules = await prisma.scheduleItem.findMany({
      where: deviceIds.length ? { deviceIds: { some: { id: { in: deviceIds } } } } : undefined,
      select: { deviceIds: { select: { id: true } } },
    })
    const syncedDeviceIds = new Set<string>()
    schedules.forEach((s) => {
      s.deviceIds.forEach((d) => {
        if (deviceIds.includes(d.id)) syncedDeviceIds.add(d.id)
      })
    })
    const syncStatus = totalDevices > 0 ? Math.round((syncedDeviceIds.size / totalDevices) * 100) : 0

    const todayDeviceIds = new Set(todayLogs.map((l) => l.deviceId))
    for (const d of devices) {
      const sessions = reconstructDeviceSessions(d, hbByDevice.get(d.id) || [], nowMs)
      if (sessions.some((s) => clipDurationMs(s.onAtMs, s.effectiveEndMs, bstTodayStart.getTime(), bstTodayEnd.getTime()) > 0)) {
        todayDeviceIds.add(d.id)
      }
    }
    const contentDelivery = totalDevices > 0 ? Math.round((todayDeviceIds.size / totalDevices) * 100) : 0

    // Recent Activity: last 15 audit logs with resolved names
    const auditLogs = await prisma.auditLog.findMany({
      orderBy: { timestamp: 'desc' },
      take: 15,
    })
    const nameMap = await resolveAuditNames(auditLogs)
    const recentActivity = auditLogs.map((log) => ({
      id: log.id,
      message: formatAuditMessage(log.action, log.target, nameMap, log.changes as Record<string, any> | null),
      timestamp: log.timestamp.toISOString(),
    }))

    res.json({
      totalDevices,
      onlineDevices: onlineDevicesCount,
      offlineDevices,
      totalPlays: allLogs.length,
      totalScreenTimeHrs,
      todayScreenTimeHrs,
      topMedia: formattedTopMedia,
      playsOverTime,
      deviceUptime,
      networkQuality,
      syncStatus,
      contentDelivery,
      recentActivity,
    })
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
})

router.get('/notifications', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const auditLogs = await prisma.auditLog.findMany({
      orderBy: { timestamp: 'desc' },
      take: 20,
    })
    const nameMap = await resolveAuditNames(auditLogs)
    const formatted = auditLogs.map((log) => {
      const text = formatAuditMessage(log.action, log.target, nameMap, log.changes as Record<string, any> | null)
      
      let type = 'info'
      if (log.action.startsWith('CREATE') || log.action.startsWith('PAIR') || log.action.startsWith('LOGIN')) {
        type = 'success'
      } else if (log.action.startsWith('DELETE') || log.action.startsWith('CHANGE_PASSWORD')) {
        type = 'warning'
      }

      return {
        id: log.id,
        text,
        type,
        timestamp: log.timestamp.toISOString(),
      }
    })
    res.json(formatted)
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
})

router.get('/reports', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const { startDate, endDate, subcenterId, deviceId, categoryId } = req.query
    const now = new Date()
    const nowMs = now.getTime()
    const { todayStr, start: bstTodayStart, end: bstTodayEnd } = getTodayRangeBST(now)
    const bstTodayStartMs = bstTodayStart.getTime()
    const bstTodayEndMs = bstTodayEnd.getTime()

    const parsed = parseDateRangeBST(
      typeof startDate === 'string' ? startDate : undefined,
      typeof endDate === 'string' ? endDate : undefined
    )
    const rangeStartMs = parsed.start ? parsed.start.getTime() : 0
    const rangeEndMs = parsed.end ? Math.min(parsed.end.getTime(), nowMs) : nowMs

    // 1. Always enforce RBAC scope first
    const authorizedDevices = await prisma.device.findMany({
      where: getDeviceWhereForUser(req.user),
      include: {
        subcenter: {
          include: {
            circle: {
              include: { company: true },
            },
          },
        },
      },
      orderBy: { name: 'asc' },
    })

    // Extract unique subcenters within the user's authorized fleet
    const subcenterMap = new Map<string, { id: string; name: string; circleName?: string }>()
    for (const d of authorizedDevices) {
      if (d.subcenter && !subcenterMap.has(d.subcenter.id)) {
        subcenterMap.set(d.subcenter.id, {
          id: d.subcenter.id,
          name: d.subcenter.name,
          circleName: d.subcenter.circle?.name,
        })
      }
    }

    const categories = await prisma.mediaCategory.findMany({
      where: getCategoryWhereForUser(req.user),
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    })

    // 2. Apply user filters strictly inside the authorized device list
    const filteredDevices = authorizedDevices.filter((d) => {
      if (deviceId && typeof deviceId === 'string' && d.id !== deviceId) return false
      if (subcenterId && typeof subcenterId === 'string' && d.subcenterId !== subcenterId) return false
      return true
    })
    const filteredDeviceIds = filteredDevices.map((d) => d.id)

    // 3. Query heartbeats (buffered +/- 1 day so sessions crossing midnight clip cleanly)
    let hbStartFilter: Date | undefined
    if (parsed.start) {
      const minStart = Math.min(parsed.start.getTime() - DAY_MS, bstTodayStartMs - DAY_MS)
      hbStartFilter = new Date(minStart)
    }

    const [heartbeats, allFilteredLogs, todayPlaybackLogs] = await Promise.all([
      filteredDeviceIds.length
        ? prisma.deviceHeartbeat.findMany({
            where: {
              deviceId: { in: filteredDeviceIds },
              ...(hbStartFilter || parsed.end
                ? {
                    timestamp: {
                      ...(hbStartFilter ? { gte: hbStartFilter } : {}),
                      ...(parsed.end ? { lte: new Date(Math.max(parsed.end.getTime(), bstTodayEndMs) + DAY_MS) } : {}),
                    },
                  }
                : {}),
            },
            select: { id: true, deviceId: true, timestamp: true, isOnline: true },
            orderBy: { timestamp: 'asc' },
          })
        : Promise.resolve([]),
      filteredDeviceIds.length
        ? prisma.playbackLog.findMany({
            where: {
              deviceId: { in: filteredDeviceIds },
              ...(parsed.start || parsed.end
                ? {
                    startedAt: {
                      ...(parsed.start ? { gte: parsed.start } : {}),
                      ...(parsed.end ? { lte: parsed.end } : {}),
                    },
                  }
                : {}),
              ...(categoryId && typeof categoryId === 'string'
                ? { media: { categoryId } }
                : {}),
            },
            include: {
              device: { include: { subcenter: { include: { circle: true } } } },
              media: {
                include: {
                  category: { select: { id: true, name: true } },
                  contentType: { select: { id: true, name: true } },
                },
              },
            },
            orderBy: { startedAt: 'desc' },
          })
        : Promise.resolve([]),
      filteredDeviceIds.length
        ? prisma.playbackLog.findMany({
            where: {
              deviceId: { in: filteredDeviceIds },
              startedAt: { gte: bstTodayStart, lte: bstTodayEnd },
              ...(categoryId && typeof categoryId === 'string'
                ? { media: { categoryId } }
                : {}),
            },
            select: { deviceId: true, startedAt: true, endedAt: true },
          })
        : Promise.resolve([]),
    ])

    // 4. Reconstruct ON/OFF sessions per device and accumulate daily + device metrics
    const hbByDevice = new Map<string, Array<{ id: string; timestamp: Date; isOnline: boolean }>>()
    for (const hb of heartbeats) {
      const list = hbByDevice.get(hb.deviceId) || []
      list.push(hb)
      hbByDevice.set(hb.deviceId, list)
    }

    const dailyMap = new Map<
      string,
      { runningMs: number; playTimeMs: number; playCount: number; devices: Set<string> }
    >()
    const ensureDay = (dateKey: string) => {
      let entry = dailyMap.get(dateKey)
      if (!entry) {
        entry = { runningMs: 0, playTimeMs: 0, playCount: 0, devices: new Set<string>() }
        dailyMap.set(dateKey, entry)
      }
      return entry
    }

    // Pre-fill bounded date range (up to 35 days) or ensure today in All Time
    if (parsed.start && parsed.end) {
      const spanDays = Math.ceil((parsed.end.getTime() - parsed.start.getTime()) / DAY_MS)
      if (spanDays <= 35) {
        let cursor = parsed.start.getTime()
        const limitEnd = Math.min(parsed.end.getTime(), bstTodayEndMs)
        while (cursor <= limitEnd) {
          ensureDay(toBSTDateKey(new Date(cursor)))
          cursor += DAY_MS
        }
      }
    } else if (!parsed.start && !parsed.end) {
      ensureDay(todayStr)
    }

    const isSingleDay = Boolean(parsed.startStr && parsed.endStr && parsed.startStr === parsed.endStr)
    const singleDayStartMs = isSingleDay && parsed.start ? parsed.start.getTime() : 0
    const hourlyBuckets = isSingleDay
      ? Array.from({ length: 24 }, (_, h) => ({
          hour: String(h).padStart(2, '0'),
          label: h === 0 ? '12a' : h < 12 ? `${h}a` : h === 12 ? '12p' : `${h - 12}p`,
          ms: 0,
          devices: new Set<string>(),
        }))
      : null

    const onOffHistory: Array<{
      id: string
      deviceId: string
      deviceName: string
      subcenterName: string
      circleName: string
      onAt: string
      offAt: string | null
      durationHrs: number
      durationMinutes: number
      heartbeats: number
      status: 'Online' | 'Offline'
    }> = []

    const devicePlayStats = new Map<string, { playMs: number; playCount: number }>()
    const contentMap = new Map<
      string,
      {
        mediaId: string
        contentName: string
        filename: string
        categoryName: string
        contentTypeName: string
        mediaType: string
        playCount: number
        totalDurationMs: number
        devices: Set<string>
        lastPlayedMs: number
      }
    >()

    const deviceStatusMap = new Map(filteredDevices.map((d) => [d.id, d]))
    let totalPlayTimeMs = 0

    for (const log of allFilteredLogs) {
      const startMs = log.startedAt.getTime()
      let durationMs = 0
      if (log.endedAt) {
        durationMs = Math.max(0, log.endedAt.getTime() - startMs)
      } else {
        const dev = deviceStatusMap.get(log.deviceId)
        const devOnline = dev?.isOnline && nowMs - dev.lastHeartbeat.getTime() < ONLINE_THRESHOLD_MS
        if (devOnline) durationMs = Math.max(0, nowMs - startMs)
      }

      totalPlayTimeMs += durationMs
      const dp = devicePlayStats.get(log.deviceId) || { playMs: 0, playCount: 0 }
      dp.playMs += durationMs
      dp.playCount += 1
      devicePlayStats.set(log.deviceId, dp)

      const logDayKey = toBSTDateKey(log.startedAt)
      const dayEntry = ensureDay(logDayKey)
      dayEntry.playCount += 1
      dayEntry.playTimeMs += durationMs
      dayEntry.devices.add(log.deviceId)

      const contentName = log.media.contentName || log.media.filename
      const categoryName = log.media.category?.name || 'Uncategorized'
      const contentTypeName = log.media.contentType?.name || '—'
      const existingContent = contentMap.get(log.mediaId)
      if (existingContent) {
        existingContent.playCount += 1
        existingContent.totalDurationMs += durationMs
        existingContent.devices.add(log.deviceId)
        if (startMs > existingContent.lastPlayedMs) existingContent.lastPlayedMs = startMs
      } else {
        contentMap.set(log.mediaId, {
          mediaId: log.mediaId,
          contentName,
          filename: log.media.filename,
          categoryName,
          contentTypeName,
          mediaType: log.media.type,
          playCount: 1,
          totalDurationMs: durationMs,
          devices: new Set([log.deviceId]),
          lastPlayedMs: startMs,
        })
      }
    }

    let totalRunningMs = 0
    let todayRunningMs = 0

    const deviceBreakdown = filteredDevices.map((device) => {
      const sessions = reconstructDeviceSessions(device, hbByDevice.get(device.id) || [], nowMs)
      let devRangeMs = 0
      let devTodayMs = 0
      let devSessionsCount = 0
      const devDayKeys = new Set<string>()

      for (const s of sessions) {
        const todayOverlap = clipDurationMs(s.onAtMs, s.effectiveEndMs, bstTodayStartMs, bstTodayEndMs)
        devTodayMs += todayOverlap

        const rangeOverlap = clipDurationMs(s.onAtMs, s.effectiveEndMs, rangeStartMs, rangeEndMs)
        if (rangeOverlap > 0) {
          devRangeMs += rangeOverlap
          devSessionsCount += 1

          const clippedStart = Math.max(s.onAtMs, rangeStartMs)
          const clippedEnd = Math.min(s.effectiveEndMs, rangeEndMs)
          splitByBSTDay(clippedStart, clippedEnd, (dayKey, sliceMs) => {
            const dEntry = ensureDay(dayKey)
            dEntry.runningMs += sliceMs
            dEntry.devices.add(device.id)
            if (sliceMs > 0) devDayKeys.add(dayKey)
          })

          if (hourlyBuckets) {
            for (let h = 0; h < 24; h++) {
              const hStart = singleDayStartMs + h * 3600_000
              const hEnd = hStart + 3600_000
              const hOverlap = clipDurationMs(clippedStart, clippedEnd, hStart, hEnd)
              if (hOverlap > 0) {
                hourlyBuckets[h].ms += hOverlap
                hourlyBuckets[h].devices.add(device.id)
              }
            }
          }

          onOffHistory.push({
            id: s.id,
            deviceId: device.id,
            deviceName: device.name,
            subcenterName: device.subcenter?.name || 'Unassigned',
            circleName: device.subcenter?.circle?.name || '—',
            onAt: new Date(s.onAtMs).toISOString(),
            offAt: s.isActive ? null : new Date(s.offAtMs || s.effectiveEndMs).toISOString(),
            durationHrs: Number(((s.effectiveEndMs - s.onAtMs) / (1000 * 60 * 60)).toFixed(2)),
            durationMinutes: Math.max(1, Math.round((s.effectiveEndMs - s.onAtMs) / 60000)),
            heartbeats: s.heartbeats,
            status: s.isActive ? 'Online' : 'Offline',
          })
        }
      }

      totalRunningMs += devRangeMs
      todayRunningMs += devTodayMs

      const earliestAnchor = sessions.length
        ? sessions[0].onAtMs
        : device.createdAt.getTime()
      const uptimeWinStart = parsed.start ? rangeStartMs : Math.min(earliestAnchor, nowMs - DAY_MS)
      const uptimeWinSpan = Math.max(60_000, rangeEndMs - uptimeWinStart)
      const uptimePct = Math.min(100, Math.round((devRangeMs / uptimeWinSpan) * 1000) / 10)

      const lastSession = sessions.length ? sessions[sessions.length - 1] : null
      const dp = devicePlayStats.get(device.id) || { playMs: 0, playCount: 0 }

      const devRunningHrs = Number((devRangeMs / (1000 * 60 * 60)).toFixed(2))
      const devActiveDays = devDayKeys.size

      return {
        deviceId: device.id,
        deviceName: device.name,
        subcenterId: device.subcenterId,
        subcenterName: device.subcenter?.name || 'Unassigned',
        circleName: device.subcenter?.circle?.name || '—',
        companyName: device.subcenter?.circle?.company?.name || '—',
        isOnline: device.isOnline,
        lastHeartbeat: device.lastHeartbeat.toISOString(),
        runningHours: devRunningHrs,
        todayRunningHours: Number((devTodayMs / (1000 * 60 * 60)).toFixed(2)),
        activeDays: devActiveDays,
        avgDailyHours: devActiveDays > 0 ? Number((devRunningHrs / devActiveDays).toFixed(2)) : 0,
        playTimeHours: Number((dp.playMs / (1000 * 60 * 60)).toFixed(2)),
        playCount: dp.playCount,
        sessionsCount: devSessionsCount,
        lastOnAt: lastSession ? new Date(lastSession.onAtMs).toISOString() : null,
        lastOffAt: lastSession && !lastSession.isActive && lastSession.offAtMs
          ? new Date(lastSession.offAtMs).toISOString()
          : null,
        uptimePct,
      }
    })

    deviceBreakdown.sort((a, b) => b.runningHours - a.runningHours || Number(b.isOnline) - Number(a.isOnline))
    onOffHistory.sort((a, b) => new Date(b.onAt).getTime() - new Date(a.onAt).getTime())

    const contentBreakdown = Array.from(contentMap.values())
      .map((c) => ({
        mediaId: c.mediaId,
        contentName: c.contentName,
        filename: c.filename,
        categoryName: c.categoryName,
        contentTypeName: c.contentTypeName,
        mediaType: c.mediaType,
        playCount: c.playCount,
        totalDurationHrs: Number((c.totalDurationMs / (1000 * 60 * 60)).toFixed(2)),
        uniqueDevices: c.devices.size,
        lastPlayedAt: new Date(c.lastPlayedMs).toISOString(),
      }))
      .sort((a, b) => b.totalDurationHrs - a.totalDurationHrs || b.playCount - a.playCount)

    const dailyTrend = Array.from(dailyMap.entries())
      .map(([date, v]) => ({
        date,
        runningHours: Number((v.runningMs / (1000 * 60 * 60)).toFixed(2)),
        playTimeHours: Number((v.playTimeMs / (1000 * 60 * 60)).toFixed(2)),
        playCount: v.playCount,
        activeDevices: v.devices.size,
      }))
      .sort((a, b) => a.date.localeCompare(b.date))

    const reportLogs = allFilteredLogs.slice(0, 500).map((log) => {
      const startMs = log.startedAt.getTime()
      let durationMs = 0
      if (log.endedAt) {
        durationMs = Math.max(0, log.endedAt.getTime() - startMs)
      } else {
        const dev = deviceStatusMap.get(log.deviceId)
        if (dev?.isOnline && nowMs - dev.lastHeartbeat.getTime() < ONLINE_THRESHOLD_MS) {
          durationMs = Math.max(0, nowMs - startMs)
        }
      }
      const contentName = log.media.contentName || log.media.filename
      return {
        id: log.id,
        date: toBSTDateKey(log.startedAt),
        startedAt: log.startedAt.toISOString(),
        endedAt: log.endedAt ? log.endedAt.toISOString() : null,
        deviceId: log.deviceId,
        deviceName: log.device.name,
        subcenterName: log.device.subcenter?.name || 'Unassigned',
        circleName: log.device.subcenter?.circle?.name || '—',
        mediaId: log.mediaId,
        contentName,
        filename: log.media.filename,
        mediaName: contentName,
        mediaType: log.media.type,
        categoryName: log.media.category?.name || 'Uncategorized',
        contentTypeName: log.media.contentType?.name || '—',
        tier: log.tier,
        durationHrs: Number((durationMs / (1000 * 60 * 60)).toFixed(3)),
        durationMinutes: Math.max(0, Math.round(durationMs / 60000)),
        status: log.endedAt ? ('Completed' as const) : ('Playing' as const),
      }
    })

    const todayPlayTimeHours = Number(calculatePlaybackHours(todayPlaybackLogs, filteredDevices, nowMs).toFixed(2))
    const totalRunningHours = Number((totalRunningMs / (1000 * 60 * 60)).toFixed(2))
    const todayRunningHours = Number((todayRunningMs / (1000 * 60 * 60)).toFixed(2))
    const totalPlayTimeHours = Number((totalPlayTimeMs / (1000 * 60 * 60)).toFixed(2))
    const onlineDevicesCount = filteredDevices.filter((d) => d.isOnline).length
    const avgUptimePct = deviceBreakdown.length
      ? Number((deviceBreakdown.reduce((acc, d) => acc + d.uptimePct, 0) / deviceBreakdown.length).toFixed(1))
      : 0
    const activeDays = dailyTrend.filter((d) => d.runningHours > 0).length
    const avgDailyHours = activeDays > 0 ? Number((totalRunningHours / activeDays).toFixed(2)) : 0
    const activeDevicesInRange = deviceBreakdown.filter((d) => d.runningHours > 0 || d.playCount > 0).length

    const hourlyTrend = hourlyBuckets
      ? hourlyBuckets.map((b) => ({
          hour: b.hour,
          label: b.label,
          runningMinutes: Math.round(b.ms / 60000),
          runningHours: Number((b.ms / (1000 * 60 * 60)).toFixed(2)),
          activeDevices: b.devices.size,
        }))
      : undefined

    res.json({
      range: {
        startDate: parsed.startStr,
        endDate: parsed.endStr,
        todayDate: todayStr,
        timezone: 'Asia/Dhaka',
      },
      summary: {
        totalRunningHours,
        todayRunningHours,
        totalPlayTimeHours,
        todayPlayTimeHours,
        totalPlays: allFilteredLogs.length,
        uniqueContents: contentBreakdown.length,
        totalSessions: onOffHistory.length,
        totalDevices: filteredDevices.length,
        onlineDevices: onlineDevicesCount,
        offlineDevices: filteredDevices.length - onlineDevicesCount,
        avgUptimePct,
        activeDays,
        avgDailyHours,
        activeDevicesInRange,
      },
      totalHours: totalRunningHours,
      dailyTrend,
      ...(hourlyTrend ? { hourlyTrend } : {}),
      deviceBreakdown,
      onOffHistory: onOffHistory.slice(0, 500),
      contentBreakdown,
      logs: reportLogs,
      filters: {
        subcenters: Array.from(subcenterMap.values()).sort((a, b) => a.name.localeCompare(b.name)),
        categories,
      },
    })
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
})

router.get('/device/:id', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const id = req.params.id as string

    const device = await prisma.device.findUnique({
      where: { id },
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

    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)

    const logs = await prisma.playbackLog.findMany({
      where: {
        deviceId: id,
        startedAt: { gte: thirtyDaysAgo },
      },
      include: { media: true },
      orderBy: { startedAt: 'desc' },
    })

    res.json(logs)
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
})

export { router as analyticsRouter }
