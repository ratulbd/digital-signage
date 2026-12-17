import { prisma } from './prisma'
import { normalizeTier } from '../types'

const STALE_PLAYBACK_WINDOW_MS = 4 * 60 * 60 * 1000
const FALLBACK_STALE_DURATION_MS = 60 * 1000

/** Record a device playback start/end event cleanly, normalizing tier and closing stale open logs. */
export async function recordPlaybackEvent(params: {
  deviceId: string
  mediaId: string
  event: 'started' | 'ended'
  tier?: unknown
  completed?: boolean
}): Promise<void> {
  const { deviceId, mediaId, event, tier, completed } = params
  const now = new Date()

  if (event === 'started') {
    const openLogs = await prisma.playbackLog.findMany({
      where: { deviceId, endedAt: null },
      select: { id: true, startedAt: true },
    })

    for (const stale of openLogs) {
      const elapsed = now.getTime() - stale.startedAt.getTime()
      const closedAt =
        elapsed > 0 && elapsed <= STALE_PLAYBACK_WINDOW_MS
          ? now
          : new Date(stale.startedAt.getTime() + FALLBACK_STALE_DURATION_MS)
      await prisma.playbackLog.update({
        where: { id: stale.id },
        data: { endedAt: closedAt, completed: false },
      })
    }

    await prisma.playbackLog.create({
      data: {
        deviceId,
        mediaId,
        tier: normalizeTier(tier),
        startedAt: now,
        completed: false,
      },
    })
    return
  }

  // Prefer the latest still-open log for this media; fallback to most recent log
  const openLog = await prisma.playbackLog.findFirst({
    where: { deviceId, mediaId, endedAt: null },
    orderBy: { startedAt: 'desc' },
  })
  const target =
    openLog ||
    (await prisma.playbackLog.findFirst({
      where: { deviceId, mediaId },
      orderBy: { startedAt: 'desc' },
    }))

  if (target) {
    await prisma.playbackLog.update({
      where: { id: target.id },
      data: {
        endedAt: now,
        completed: completed ?? true,
      },
    })
  }
}
