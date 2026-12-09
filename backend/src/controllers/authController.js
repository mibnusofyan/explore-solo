import { unlink } from 'node:fs/promises'
import { join } from 'node:path'
import bcrypt from 'bcryptjs'
import { config } from '../config/index.js'
import { ensureCsrfToken } from '../middleware/csrf.js'
import { destroyUserSessions } from '../middleware/sessionStore.js'
import { publicUploadUrl } from '../middleware/upload.js'
import {
  createGoogleUser, createUser, emailTaken, findUserAuthByEmail, findUserByGoogleSubject, findUserById,
  getPasswordHash, linkGoogleAccount, updateUser, verifyEmailByToken,
} from '../models/userModel.js'
import { googleAuthorizationUrl, googleIdentity } from '../services/googleAuth.js'
import { sendMail } from '../services/mailer.js'
import { newId, token } from '../utils/ids.js'
import { conflict, forbidden, unauthorized, unprocessable } from '../utils/httpError.js'

const BCRYPT_COST = config.isTest ? 4 : 10
// Hash pembanding agar waktu respons login sama untuk email terdaftar maupun tidak.
const DUMMY_HASH = bcrypt.hashSync('explore-solo-dummy', BCRYPT_COST)
const GOOGLE_FLOW_TTL = 10 * 60_000

function pendingGoogleLink(req) {
  const link = req.session.googleLink
  return config.google.enabled && link?.expiresAt > Date.now() ? link : null
}

export function csrf(req, res) {
  res.json({ csrfToken: ensureCsrfToken(req) })
}

export function me(req, res) {
  res.set('Cache-Control', 'no-store').json({
    user: req.user || null,
    csrfToken: ensureCsrfToken(req),
    googleEnabled: config.google.enabled,
    googleLinkEmail: pendingGoogleLink(req)?.email ?? null,
  })
}

async function sendVerificationEmail({ name, email }, verifyToken) {
  const link = `${config.appUrl}/api/auth/verify-email?token=${verifyToken}`
  await sendMail({
    to: email,
    subject: 'Verifikasi email akun Explore Solo',
    text: `Halo ${name},\n\nTerima kasih telah mendaftar di Explore Solo. Konfirmasi alamat email Anda melalui tautan berikut:\n${link}\n\nAbaikan email ini bila Anda tidak merasa mendaftar.`,
  })
}

async function startUserSession(req, userId) {
  // Ganti ID sesi setelah login untuk mencegah session fixation.
  await new Promise((resolve, reject) => req.session.regenerate((err) => (err ? reject(err) : resolve())))
  req.session.userId = userId
}

function saveSession(req) {
  return new Promise((resolve, reject) => req.session.save((err) => (err ? reject(err) : resolve())))
}

/** SRS 3.2 Registrasi: akun Wisatawan + email verifikasi. */
export async function register(req, res) {
  const { name, email, phone, password } = req.body
  if (await emailTaken(email)) throw unprocessable('Periksa kembali data Anda.', { email: 'Email sudah terdaftar.' })
  const verifyToken = token(24)
  const user = await createUser({
    id: newId('usr'),
    name,
    email,
    phone,
    passwordHash: await bcrypt.hash(password, BCRYPT_COST),
    role: 'wisatawan',
    verifyToken,
  })
  await sendVerificationEmail(user, verifyToken)
  res.status(201).json({ user })
}

/** SRS 3.1 Login: verifikasi email, password, dan status akun. */
export async function login(req, res) {
  const { email, password, linkGoogle } = req.body
  const found = await findUserAuthByEmail(email)
  const ok = await bcrypt.compare(password, found?.passwordHash || DUMMY_HASH)
  if (!found?.passwordHash || !ok) throw unauthorized('Email atau password salah.')
  if (!found.active) throw forbidden('Akun Anda tidak aktif. Hubungi admin Explore Solo.')
  if (linkGoogle) {
    const link = pendingGoogleLink(req)
    if (link?.userId !== found.id || link.email !== found.email) {
      throw conflict('Sesi penautan Google sudah berakhir. Pilih Masuk dengan Google untuk mencoba lagi.')
    }
    if (!(await linkGoogleAccount(found, link.subject))) {
      throw conflict('Akun Google tidak dapat ditautkan. Anda tetap dapat masuk dengan email dan password.')
    }
  }
  await startUserSession(req, found.id)
  const user = await findUserById(found.id)
  res.json({ user, csrfToken: ensureCsrfToken(req) })
}

function safeNext(value) {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return ''
  const base = new URL(config.appUrl)
  const url = new URL(value, base)
  return url.origin !== base.origin || url.pathname.startsWith('//') ? '' : `${url.pathname}${url.search}${url.hash}`
}

function googleReturn(res, status, next = '') {
  const url = new URL('/masuk', config.appUrl)
  url.searchParams.set('google', status)
  if (next) url.searchParams.set('next', next)
  return res.redirect(url.href)
}

export async function startGoogle(req, res) {
  res.set('Cache-Control', 'no-store')
  const next = safeNext(req.query.next)
  if (!config.google.enabled) return googleReturn(res, 'unavailable', next)

  const state = token(32)
  const nonce = token(32)
  const { url, codeVerifier } = await googleAuthorizationUrl({ state, nonce })
  delete req.session.googleLink
  req.session.googleFlow = { state, nonce, codeVerifier, next, expiresAt: Date.now() + GOOGLE_FLOW_TTL }
  await saveSession(req)
  res.redirect(url)
}

export async function googleCallback(req, res) {
  res.set('Cache-Control', 'no-store')
  const flow = req.session.googleFlow
  if (!config.google.enabled) return googleReturn(res, 'unavailable')
  if (!flow || req.query.state !== flow.state) return googleReturn(res, 'expired')

  delete req.session.googleFlow
  try {
    await saveSession(req)
    if (flow.expiresAt <= Date.now()) return googleReturn(res, 'expired', flow.next)
    if (req.query.error === 'access_denied') return googleReturn(res, 'cancelled', flow.next)
    if (typeof req.query.code !== 'string' || !req.query.code) return googleReturn(res, 'failed', flow.next)

    const identity = await googleIdentity(req.query.code, flow).catch(() => null)
    if (!identity) return googleReturn(res, 'failed', flow.next)

    let user = await findUserByGoogleSubject(identity.subject)
    if (!user && !(await emailTaken(identity.email))) {
      const verifyToken = identity.verified ? null : token(24)
      try {
        user = await createGoogleUser({ ...identity, id: newId('usr'), verifyToken }, identity.subject)
        if (verifyToken) {
          await sendVerificationEmail(user, verifyToken).catch(() => console.error('Email verifikasi akun Google gagal dikirim.'))
        }
      } catch (err) {
        if (err.code !== 'ER_DUP_ENTRY') throw err
        user = await findUserByGoogleSubject(identity.subject)
      }
    }

    if (!user) {
      const existing = await findUserAuthByEmail(identity.email)
      if (!existing?.active || !existing.passwordHash || existing.email !== identity.email) {
        return googleReturn(res, 'conflict', flow.next)
      }
      req.session.googleLink = { userId: existing.id, email: existing.email, subject: identity.subject, expiresAt: Date.now() + GOOGLE_FLOW_TTL }
      await saveSession(req)
      return googleReturn(res, 'link', flow.next)
    }
    if (!user.active) return googleReturn(res, 'inactive', flow.next)

    await startUserSession(req, user.id)
    await saveSession(req)
    const home = { admin: '/admin', pengelola: '/pengelola', wisatawan: '/' }[user.role]
    const next = user.role !== 'wisatawan' && flow.next.startsWith('/pesan') ? '' : flow.next
    return res.redirect(new URL(next || home, config.appUrl).href)
  } catch (err) {
    console.error('Masuk dengan Google gagal.', err.code || err.name)
    return googleReturn(res, 'failed', flow.next)
  }
}

export async function logout(req, res) {
  await new Promise((resolve) => req.session.destroy(() => resolve()))
  res.clearCookie('es.sid')
  res.status(204).end()
}

export async function verifyEmail(req, res) {
  const ok = typeof req.query.token === 'string' && (await verifyEmailByToken(req.query.token))
  res.redirect(`${config.appUrl}/masuk?verifikasi=${ok ? 'berhasil' : 'gagal'}`)
}

/** SRS 3.12 Profile Page. */
export async function updateProfile(req, res) {
  await updateUser(req.user.id, { name: req.body.name, phone: req.body.phone })
  res.json({ user: await findUserById(req.user.id) })
}

export async function changePassword(req, res) {
  const { oldPassword, newPassword } = req.body
  const passwordHash = await getPasswordHash(req.user.id)
  if (!passwordHash) throw forbidden('Akun ini menggunakan Google untuk masuk.')
  const ok = await bcrypt.compare(oldPassword, passwordHash)
  if (!ok) throw unprocessable('Password lama salah.', { oldPassword: 'Password lama salah.' })
  await updateUser(req.user.id, { passwordHash: await bcrypt.hash(newPassword, BCRYPT_COST) })
  await destroyUserSessions(req.user.id, req.sessionID)
  res.status(204).end()
}

export async function uploadAvatar(req, res) {
  if (!req.file) throw unprocessable('Pilih foto profil.', { avatar: 'Pilih foto profil.' })
  const old = req.user.avatar
  await updateUser(req.user.id, { avatar: publicUploadUrl('avatars', req.file.filename) })
  if (old?.startsWith('/uploads/avatars/')) await unlink(join(config.uploadDir, old.replace('/uploads/', ''))).catch(() => {})
  res.json({ user: await findUserById(req.user.id) })
}
