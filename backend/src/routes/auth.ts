import { Router } from 'express'
import bcrypt from 'bcryptjs'
import jwt from 'jsonwebtoken'
import crypto from 'crypto'
import zlib from 'zlib'
import { prisma } from '../services/prisma'
import { redis } from '../services/redis'
import { authMiddleware } from '../middleware/auth'
import { AuthRequest } from '../types'

const router = Router()
const JWT_SECRET = process.env.JWT_SECRET || 'fallback-secret'

router.post('/login', async (req, res) => {
  try {
    const { email, password } = req.body
    if (!email || !password) {
      return res.status(400).json({ error: 'Email and password required' })
    }

    const rateKey = `login_fail:${email.toLowerCase().trim()}`
    let currentFails = 0
    if (redis) {
      currentFails = Number((await redis.get(rateKey)) || 0)
      if (currentFails >= 5) {
        return res.status(429).json({ error: 'Too many failed login attempts. Please wait 10 minutes.' })
      }
    }

    const user = await prisma.user.findUnique({ where: { email } })
    if (!user) {
      if (redis) await redis.setex(rateKey, 600, String(currentFails + 1))
      return res.status(401).json({ error: 'Invalid credentials' })
    }

    const valid = await bcrypt.compare(password, user.passwordHash)
    if (!valid) {
      if (redis) await redis.setex(rateKey, 600, String(currentFails + 1))
      return res.status(401).json({ error: 'Invalid credentials' })
    }

    if (redis) await redis.del(rateKey)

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
      { expiresIn: '7d' }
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

// POST /api/auth/verify — verify email code
router.post('/verify', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const { code } = req.body
    if (!code) return res.status(400).json({ error: 'Code required' })

    const user = await prisma.user.findUnique({ where: { id: req.user!.id } })
    if (!user) return res.status(404).json({ error: 'User not found' })

    if (user.verificationCode !== code) {
      return res.status(400).json({ error: 'Invalid verification code' })
    }

    await prisma.user.update({
      where: { id: user.id },
      data: { emailVerified: true, verificationCode: null },
    })

    res.json({ message: 'Email verified successfully' })
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
})

// POST /api/auth/resend-code — resend verification code email
router.post('/resend-code', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const user = await prisma.user.findUnique({ where: { id: req.user!.id } })
    if (!user) return res.status(404).json({ error: 'User not found' })
    if (user.emailVerified) return res.status(400).json({ error: 'Email already verified' })

    const verificationCode = crypto.randomInt(100000, 1000000).toString()
    await prisma.user.update({
      where: { id: user.id },
      data: { verificationCode },
    })
    if (redis) {
      await redis.setex(`otp_ttl:${user.email.toLowerCase()}`, 600, '1')
      await redis.del(`otp_fail:${user.email.toLowerCase()}`)
    }

    const { sendVerificationMail } = await import('../services/mail')
    await sendVerificationMail(user.email, verificationCode)

    res.json({ message: 'Verification code sent to ' + user.email })
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
})

// POST /api/auth/forgot-password — request password reset OTP
router.post('/forgot-password', async (req, res) => {
  try {
    const { email } = req.body
    if (!email) return res.status(400).json({ error: 'Email address is required' })

    const user = await prisma.user.findUnique({
      where: { email: email.toLowerCase().trim() }
    })

    if (!user) {
      return res.status(404).json({ error: 'No account found with this email address.' })
    }

    if (!user.emailVerified) {
      return res.status(400).json({ error: 'This account has not been activated yet. Please complete your initial verification.' })
    }

    const verificationCode = crypto.randomInt(100000, 1000000).toString()
    await prisma.user.update({
      where: { id: user.id },
      data: { verificationCode },
    })
    if (redis) {
      await redis.setex(`otp_ttl:${user.email.toLowerCase()}`, 600, '1')
      await redis.del(`otp_fail:${user.email.toLowerCase()}`)
    }

    const { sendPasswordResetMail } = await import('../services/mail')
    await sendPasswordResetMail(user.email, verificationCode)

    res.json({ message: 'A 6-digit password reset code has been sent to ' + user.email })
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
})

// POST /api/auth/reset-password — verify OTP and apply new password
router.post('/reset-password', async (req, res) => {
  try {
    const { email, code, newPassword } = req.body
    if (!email || !code || !newPassword) {
      return res.status(400).json({ error: 'Email, verification code, and new password are required' })
    }

    if (newPassword.length < 8) {
      return res.status(400).json({ error: 'Password must be at least 8 characters long' })
    }

    const user = await prisma.user.findUnique({
      where: { email: email.toLowerCase().trim() }
    })

    if (!user) {
      return res.status(404).json({ error: 'User not found' })
    }

    if (!user.verificationCode || user.verificationCode !== code.trim()) {
      if (redis) {
        const failKey = `otp_fail:${user.email.toLowerCase()}`
        const fails = Number((await redis.get(failKey)) || 0) + 1
        await redis.setex(failKey, 600, String(fails))
        if (fails >= 5) {
          await prisma.user.update({ where: { id: user.id }, data: { verificationCode: null } })
          return res.status(429).json({ error: 'Too many invalid attempts. Verification code has been invalidated.' })
        }
      }
      return res.status(400).json({ error: 'Invalid or expired verification code' })
    }
    if (redis) {
      const ttl = await redis.get(`otp_ttl:${user.email.toLowerCase()}`)
      if (!ttl) {
        await prisma.user.update({ where: { id: user.id }, data: { verificationCode: null } })
        return res.status(400).json({ error: 'Verification code has expired. Please request a new code.' })
      }
      await redis.del(`otp_ttl:${user.email.toLowerCase()}`)
      await redis.del(`otp_fail:${user.email.toLowerCase()}`)
    }

    const passwordHash = await bcrypt.hash(newPassword, 10)
    await prisma.user.update({
      where: { id: user.id },
      data: {
        passwordHash,
        verificationCode: null,
        mustChangePassword: false
      },
    })

    const { logAction } = await import('../services/audit')
    await logAction({
      userId: user.id,
      action: 'RESET_PASSWORD',
      target: `User:${user.id}`,
      ipAddress: req.ip,
    })

    res.json({ message: 'Password has been reset successfully! You can now log in.' })
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
})

// POST /api/auth/change-password — force change
router.post('/change-password', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const { newPassword } = req.body
    if (!newPassword || newPassword.length < 8) {
      return res.status(400).json({ error: 'New password must be at least 8 characters' })
    }

    const passwordHash = await bcrypt.hash(newPassword, 10)
    await prisma.user.update({
      where: { id: req.user!.id },
      data: { passwordHash, mustChangePassword: false },
    })

    const { logAction } = await import('../services/audit')
    await logAction({
      userId: req.user!.id,
      action: 'CHANGE_PASSWORD',
      target: `User:${req.user!.id}`,
      ipAddress: req.ip,
    })

    res.json({ message: 'Password updated successfully' })
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
})

router.get('/me', authMiddleware, async (req: AuthRequest, res) => {
  try {
    if (!req.user) {
      return res.status(401).json({ error: 'Unauthorized' })
    }
    const user = await prisma.user.findUnique({
      where: { id: req.user.id },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        companyId: true,
        circleId: true,
        subcenterId: true,
        mustChangePassword: true,
        emailVerified: true,
      },
    })
    if (!user) {
      return res.status(404).json({ error: 'User not found' })
    }
    res.json({ user })
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
})

// GET /api/auth/backup-vault — AES-256-GCM Encrypted Database Backup for GitHub Sync
router.get('/backup-vault', async (req, res) => {
  try {
    const providedKey = String(req.headers['x-backup-key'] || '')
    const masterSecret = process.env.BACKUP_VAULT_SECRET || process.env.JWT_SECRET || ''
    if (!providedKey || !masterSecret || providedKey.length < 16) {
      return res.status(403).json({ error: 'Forbidden' })
    }
    const a = Buffer.from(crypto.createHash('sha256').update(providedKey).digest())
    const b = Buffer.from(crypto.createHash('sha256').update(masterSecret).digest())
    if (!crypto.timingSafeEqual(a, b)) {
      return res.status(403).json({ error: 'Forbidden' })
    }

    const [
      Company,
      Circle,
      Subcenter,
      User,
      Device,
      MediaCategory,
      MediaContentType,
      Media,
      ScheduleItem,
      AuditLog,
    ] = await Promise.all([
      prisma.company.findMany(),
      prisma.circle.findMany(),
      prisma.subcenter.findMany(),
      prisma.user.findMany(),
      prisma.device.findMany(),
      prisma.mediaCategory.findMany(),
      prisma.mediaContentType.findMany(),
      prisma.media.findMany(),
      prisma.scheduleItem.findMany({ include: { deviceIds: { select: { id: true } } } }),
      prisma.auditLog.findMany({ orderBy: { timestamp: 'desc' }, take: 500 }),
    ])

    const payload = JSON.stringify({
      exportedAt: new Date().toISOString(),
      Company,
      Circle,
      Subcenter,
      User,
      Device,
      MediaCategory,
      MediaContentType,
      Media,
      ScheduleItem,
      AuditLog,
    })

    const key = crypto.createHash('sha256').update(masterSecret + ':vault-aes-256').digest()
    const iv = crypto.randomBytes(12)
    const compressed = zlib.deflateRawSync(Buffer.from(payload, 'utf8'), { level: 9 })
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
    const encrypted = Buffer.concat([cipher.update(compressed), cipher.final()])
    const tag = cipher.getAuthTag()
    const vaultBuffer = Buffer.concat([iv, tag, encrypted])

    res.setHeader('Content-Type', 'application/octet-stream')
    res.setHeader('Content-Disposition', 'attachment; filename="db-vault.enc"')
    res.send(vaultBuffer)
  } catch (err: any) {
    res.status(500).json({ error: 'Backup generation failed' })
  }
})

export { router as authRouter }
