import express from 'express'
import { createServer } from 'http'
import { Server } from 'socket.io'
import dotenv from 'dotenv'
import path from 'path'

dotenv.config()

process.on('uncaughtException', (err) => {
  console.error('[FATAL] Uncaught Exception:', err)
})

process.on('unhandledRejection', (reason) => {
  console.error('[FATAL] Unhandled Rejection:', reason)
})

import { prisma } from './services/prisma'
import { authMiddleware, requireCompanyAdmin } from './middleware/auth'
import { authRouter } from './routes/auth'
import { userRouter } from './routes/users'
import { deviceRouter } from './routes/devices'
import { mediaRouter } from './routes/media'
import { scheduleRouter } from './routes/schedules'
import { analyticsRouter } from './routes/analytics'
import { subcenterRouter } from './routes/subcenters'
import { circleRouter } from './routes/circles'
import { companyRouter } from './routes/companies'
import { auditRouter } from './routes/audit'
import { healthRouter } from './routes/health'
import { appUpdateRouter } from './routes/appUpdate'
import { liveRouter } from './routes/live'
import { setupSocketHandlers } from './services/socket'
import { isS3Enabled, setupS3Bucket, setupBucketCors } from './services/s3'
import { register, activeDevicesGauge } from './services/metrics'
import { metricsMiddleware } from './middleware/metrics'

const app = express()
const httpServer = createServer(app)
const io = new Server(httpServer, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST'],
  },
})

app.use((req, res, next) => {
  const origin = req.headers.origin
  if (origin) {
    res.header('Access-Control-Allow-Origin', origin)
    res.header('Vary', 'Origin')
    res.header('Access-Control-Allow-Credentials', 'true')
  } else {
    res.header('Access-Control-Allow-Origin', '*')
  }
  res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS, PATCH')
  res.header('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept, Authorization, x-device-token')
  res.header('Access-Control-Max-Age', '86400')
  if (req.method === 'OPTIONS') {
    return res.sendStatus(204)
  }
  next()
})
app.use(express.json())
app.use(metricsMiddleware)
if (!isS3Enabled) {
  app.use('/uploads', express.static(path.join(__dirname, '../uploads')))
}

app.use('/api/auth', authRouter)
app.use('/api/users', userRouter)
app.use('/api/devices', deviceRouter)
app.use('/api/media', mediaRouter)
app.use('/api/schedules', scheduleRouter)
app.use('/api/analytics', analyticsRouter)
app.use('/api/subcenters', subcenterRouter)
app.use('/api/circles', circleRouter)
app.use('/api/companies', companyRouter)
app.use('/api/audit-logs', auditRouter)
app.use('/api/app', appUpdateRouter)
app.use('/api/live', liveRouter)
app.use('/health', healthRouter)
app.use('/api/health', healthRouter)
app.get('/metrics', authMiddleware, requireCompanyAdmin, async (req, res) => {
  res.set('Content-Type', register.contentType)
  res.end(await register.metrics())
})

app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
  console.error('Unhandled Server Error:', err)
  const origin = req.headers.origin
  if (origin) {
    res.header('Access-Control-Allow-Origin', origin)
    res.header('Vary', 'Origin')
    res.header('Access-Control-Allow-Credentials', 'true')
  } else {
    res.header('Access-Control-Allow-Origin', '*')
  }
  res.status(err.status || 500).json({ error: err.message || 'Internal Server Error' })
})

setupSocketHandlers(io)

const PORT = process.env.PORT || 3001

httpServer.on('error', (err: NodeJS.ErrnoException) => {
  console.error('[HTTP] Server error:', err)
  if (err.code === 'EADDRINUSE') {
    process.exit(1)
  }
})

httpServer.listen(PORT, async () => {
  console.log(`Server running on http://localhost:${PORT}`)
  // Setup S3 bucket (create + public read policy + CORS for direct browser uploads)
  if (isS3Enabled && process.env.SKIP_S3_STARTUP_SETUP !== 'true' && !process.env.WORKER_HMAC_SECRET) {
    await setupS3Bucket()
    await setupBucketCors()
  }
  // Reset all devices to offline on startup (stale state from previous session)
  try {
    await prisma.device.updateMany({ data: { isOnline: false, socketId: null } })
    console.log('Reset all devices to offline')
  } catch (err) {
    console.error('Failed to reset device online status:', err)
  }
})

// Periodically update active devices gauge
setInterval(async () => {
  try {
    const count = await prisma.device.count({ where: { isOnline: true } })
    activeDevicesGauge.set(count)
  } catch {
    // ignore
  }
}, 30000)

// Auto-mark devices offline if heartbeat is older than 2 minutes
const HEARTBEAT_TIMEOUT_MS = 2 * 60 * 1000
setInterval(async () => {
  try {
    const cutoff = new Date(Date.now() - HEARTBEAT_TIMEOUT_MS)
    const timedOut = await prisma.device.findMany({
      where: {
        isOnline: true,
        lastHeartbeat: { lt: cutoff },
      },
      select: { id: true, lastHeartbeat: true },
    })

    if (timedOut.length > 0) {
      await prisma.device.updateMany({
        where: { id: { in: timedOut.map((d) => d.id) } },
        data: { isOnline: false, socketId: null },
      })
      await prisma.deviceHeartbeat.createMany({
        data: timedOut.map((d) => ({
          deviceId: d.id,
          timestamp: new Date(d.lastHeartbeat.getTime() + 60_000),
          isOnline: false,
        })),
      })
      console.log(`Auto-marked ${timedOut.length} device(s) offline (heartbeat timeout)`)
    }
  } catch {
    // ignore
  }
}, 30000)
