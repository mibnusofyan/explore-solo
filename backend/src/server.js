import { config } from './config/index.js'
import { createApp } from './app.js'
import { pool } from './db/pool.js'
import { migrate } from './db/migrate.js'
import { expireStaleReservations } from './models/reservationModel.js'
import { purgeExpiredSessions } from './middleware/sessionStore.js'

await migrate()
const app = createApp()

// Lepas kuota reservasi yang tidak dibayar dalam 60 menit, dan bersihkan sesi kedaluwarsa.
const timer = setInterval(() => {
  expireStaleReservations().catch((e) => console.error('[expire]', e.message))
  purgeExpiredSessions().catch((e) => console.error('[sessions]', e.message))
}, 60_000)

// Express 5 juga memanggil callback ini bila listen gagal (mis. port sudah dipakai). Tanpa exit, proses tetap
// hidup karena timer di atas tetapi tidak melayani apa pun, dan systemd menganggapnya berjalan normal.
const server = app.listen(config.port, config.host, (err) => {
  if (err) {
    console.error(`Gagal membuka port ${config.host ?? '*'}:${config.port}: ${err.code || err.message}`)
    process.exit(1)
  }
  console.log(`Explore Solo API berjalan di http://${config.host ?? 'localhost'}:${config.port} (${config.env})`)
  console.log(`Pembayaran: ${config.midtrans.enabled ? 'Midtrans' : config.paymentSimulation ? 'simulasi (tanpa Midtrans)' : 'nonaktif'}`)
  if (config.midtrans.enabled && !config.midtrans.signatureKeySet) {
    console.warn(
      'PERINGATAN: MIDTRANS_SIGNATURE_KEY kosong, notifikasi diverifikasi dengan Server Key. Sejak 28 Oktober 2026 ' +
        'Midtrans menandatanganinya dengan Signature Secret Key, jadi notifikasi akun baru akan ditolak (403).',
    )
  }
})

function shutdown() {
  clearInterval(timer)
  server.close(() => pool.end().then(() => process.exit(0)))
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
