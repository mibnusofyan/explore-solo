// Seluruh konfigurasi dibaca dari variabel lingkungan (lihat .env.example).
import { fileURLToPath } from 'node:url'

const env = process.env

function bool(v, fallback = false) {
  if (v == null || v === '') return fallback
  return ['1', 'true', 'yes'].includes(String(v).toLowerCase())
}

/**
 * Nilai `trust proxy` Express: siapa yang boleh mengisi X-Forwarded-For dan X-Forwarded-Proto.
 * Bawaannya 'loopback', yaitu hanya Nginx di mesin yang sama (127.0.0.1 atau ::1). Angka berarti
 * jumlah hop proksi, selain itu daftar alamat/subnet dipisah koma (mis. "loopback, 10.0.0.0/8").
 */
export function parseTrustProxy(v) {
  const s = (v ?? '').trim()
  if (s === '') return 'loopback'
  if (/^\d+$/.test(s)) return Number(s)
  if (s.toLowerCase() === 'false') return false
  if (s.toLowerCase() === 'true') {
    // true memercayai siapa pun, jadi IP klien (dan batas percobaan login) bisa dipalsukan lewat header.
    throw new Error('TRUST_PROXY=true tidak aman. Isi alamat proksi, mis. "loopback", atau jumlah hop.')
  }
  return s.split(',').map((x) => x.trim()).filter(Boolean)
}

const isProduction = env.NODE_ENV === 'production'
const midtransServerKey = env.MIDTRANS_SERVER_KEY || ''
const googleClientId = env.GOOGLE_CLIENT_ID?.trim() || ''
const googleClientSecret = env.GOOGLE_CLIENT_SECRET?.trim() || ''

export const config = {
  env: env.NODE_ENV || 'development',
  isProduction,
  isTest: env.NODE_ENV === 'test',
  port: Number(env.PORT || 4000),
  // Di produksi Node hanya mendengarkan 127.0.0.1: semua akses dari luar wajib lewat Nginx (HTTPS).
  // Kosong di luar produksi = semua antarmuka, seperti bawaan Node.
  host: env.HOST || (isProduction ? '127.0.0.1' : undefined),
  trustProxy: parseTrustProxy(env.TRUST_PROXY),
  appUrl: (env.APP_URL || 'http://localhost:5173').replace(/\/$/, ''),
  corsOrigins: (env.CORS_ORIGIN || env.APP_URL || 'http://localhost:5173').split(',').map((s) => s.trim()),
  sessionSecret: env.SESSION_SECRET || (isProduction ? '' : 'dev-only-secret-ganti-di-produksi'),
  sessionMaxAgeHours: Number(env.SESSION_MAX_AGE_HOURS || 24 * 7),
  google: {
    clientId: googleClientId,
    clientSecret: googleClientSecret,
    enabled: Boolean(googleClientId && googleClientSecret),
  },
  db: {
    host: env.DB_HOST || '127.0.0.1',
    port: Number(env.DB_PORT || 3306),
    user: env.DB_USER || 'explore_solo',
    password: env.DB_PASSWORD || '',
    database: env.DB_NAME || 'explore_solo',
  },
  // fileURLToPath, bukan .pathname: di Windows .pathname menghasilkan "/E:/..." dan spasi menjadi %20.
  uploadDir: env.UPLOAD_DIR || fileURLToPath(new URL('../../uploads/', import.meta.url)),
  frontendDist: env.FRONTEND_DIST || fileURLToPath(new URL('../../../frontend/dist/', import.meta.url)),
  paymentWindowMinutes: Number(env.PAYMENT_WINDOW_MINUTES || 60),
  midtrans: {
    serverKey: midtransServerKey,
    clientKey: env.MIDTRANS_CLIENT_KEY || '',
    // Signature Secret Key untuk memverifikasi notifikasi. Sejak 28 Oktober 2026 Midtrans memisahkannya
    // dari Server Key; bila kosong, Server Key yang dipakai (nilainya sama untuk akun lama). Saat rotasi,
    // isi "baru,lama" agar notifikasi ulang yang masih ditandatangani kunci lama tetap diterima.
    signatureKeys: (env.MIDTRANS_SIGNATURE_KEY || midtransServerKey)
      .split(',')
      .map((k) => k.trim())
      .filter(Boolean),
    // Untuk peringatan saat start: tanpa Signature Secret Key, notifikasi akun baru ditolak (403).
    signatureKeySet: Boolean(env.MIDTRANS_SIGNATURE_KEY?.trim()),
    isProduction: bool(env.MIDTRANS_IS_PRODUCTION),
    enabled: Boolean(midtransServerKey),
  },
  // Simulasi pembayaran hanya aktif bila Midtrans belum dikonfigurasi dan bukan produksi.
  paymentSimulation: bool(env.PAYMENT_SIMULATION, !midtransServerKey && !isProduction),
  mail: {
    host: env.SMTP_HOST || '',
    port: Number(env.SMTP_PORT || 587),
    secure: bool(env.SMTP_SECURE),
    user: env.SMTP_USER || '',
    pass: env.SMTP_PASS || '',
    from: env.MAIL_FROM || 'Explore Solo <no-reply@exploresolo.id>',
  },
}

if (isProduction && !config.sessionSecret) {
  throw new Error('SESSION_SECRET wajib diisi di produksi.')
}
