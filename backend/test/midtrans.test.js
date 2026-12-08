// Jalur Midtrans (SRS 3.6) tanpa memanggil server Midtrans: kunci palsu mengaktifkan mode Midtrans,
// transaksi Snap dicatat langsung ke tabel payments, lalu notifikasi ditandatangani seperti oleh Midtrans.
import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { format } from 'node:util'

const SERVER_KEY = 'SB-Mid-server-uji-lokal'
// Sejak 28 Oktober 2026 notifikasi ditandatangani dengan Signature Secret Key yang terpisah dari Server Key.
// Dua kunci (baru,lama) meniru masa rotasi.
const SIGNATURE_KEY = 'uji-signature-secret-baru'
const OLD_SIGNATURE_KEY = 'uji-signature-secret-lama'
process.env.MIDTRANS_SERVER_KEY = SERVER_KEY
process.env.MIDTRANS_SIGNATURE_KEY = `${SIGNATURE_KEY}, ${OLD_SIGNATURE_KEY}`
process.env.MIDTRANS_CLIENT_KEY = 'SB-Mid-client-uji-lokal'
process.env.MIDTRANS_IS_PRODUCTION = 'false'
// Config dibaca saat modul aplikasi dimuat, jadi helpers di-import setelah kunci di atas terpasang.
const { ACCOUNTS, agent, app, nextOpenDay, outbox, pool, resetDatabase } = await import('./helpers.js')
const { ensureSnapPayment } = await import('../src/services/paymentService.js')
const { errorHandler } = await import('../src/middleware/error.js')
const { midtransTime, snapRequest } = await import('../src/services/midtrans.js')
const { default: request } = await import('supertest')

before(resetDatabase)
after(() => pool.end())

const date = () => nextOpenDay([5])
const sign = (n, key = SIGNATURE_KEY) =>
  createHash('sha512').update(`${n.order_id}${n.status_code}${n.gross_amount}${key}`).digest('hex')

/** Reservasi baru yang menunggu pembayaran, belum punya transaksi Snap. */
async function newReservation(w) {
  const res = await w.post('/api/reservations').send({
    destinationId: 'dst_keraton',
    date: date(),
    quantities: { 'krt-dewasa': 2, 'krt-anak': 1 },
    contact: { name: 'Dimas Prasetyo', email: 'wisatawan@exploresolo.id', phone: '081234567890' },
  })
  assert.equal(res.status, 201)
  return res.body.reservation
}

/** Reservasi menunggu pembayaran beserta transaksi Snap-nya (seperti hasil POST /payment). */
async function pendingReservation(w) {
  const r = await newReservation(w)
  const orderId = `${r.code}-1`
  await pool.query(
    `INSERT INTO payments (id, reservation_id, order_id, provider, status, gross_amount, snap_token)
     VALUES (?, ?, ?, 'midtrans', 'PENDING', ?, ?)`,
    [`pay_uji_${r.code}`, r.id, orderId, r.total, `snap-${r.code}`],
  )
  return { r, orderId }
}

/** Kirim notifikasi HTTP seperti Midtrans: tanpa sesi dan tanpa token CSRF. */
function notify(orderId, total, fields = {}, key = SIGNATURE_KEY) {
  const n = { order_id: orderId, status_code: '200', gross_amount: `${total}.00`, ...fields }
  return request(app)
    .post('/api/payments/midtrans/notification')
    .send({ ...n, signature_key: fields.signature_key ?? sign(n, key) })
}

const statusOf = async (w, r) => (await w.get(`/api/reservations/${r.id}`)).body.reservation
const remaining = async () =>
  (await request(app).get(`/api/destinations/keraton-kasunanan-surakarta/availability?date=${date()}`)).body.availability.remaining

describe('Pembayaran Midtrans (SRS 3.6)', () => {
  test('token Snap yang masih berlaku dipakai ulang dan simulasi dimatikan', async () => {
    const w = await agent(...ACCOUNTS.wisatawan)
    const { r } = await pendingReservation(w)
    const start = await w.post(`/api/reservations/${r.id}/payment`)
    assert.equal(start.status, 200)
    assert.equal(start.body.mode, 'midtrans')
    assert.equal(start.body.token, `snap-${r.code}`)
    assert.equal(start.body.snapUrl, 'https://app.sandbox.midtrans.com/snap/snap.js')
    assert.equal(start.body.clientKey, 'SB-Mid-client-uji-lokal')
    assert.equal((await w.post(`/api/reservations/${r.id}/payment/simulate`).send({ method: 'qris' })).status, 403)
  })

  test('permintaan token bersamaan hanya membuat satu transaksi Snap', async () => {
    const w = await agent(...ACCOUNTS.wisatawan)
    const r = await newReservation(w)
    // Seperti dua tab (atau efek ganda React StrictMode) yang meminta token pada saat yang sama.
    // Midtrans menolak order_id yang sama, jadi transaksi Snap hanya boleh dibuat sekali.
    const created = []
    const fakeSnap = async ({ orderId }) => {
      created.push(orderId)
      await new Promise((done) => setTimeout(done, 50))
      return { token: `snap-${created.length}` }
    }
    const tokens = await Promise.all([ensureSnapPayment(r, fakeSnap), ensureSnapPayment(r, fakeSnap)])
    assert.deepEqual(created, [`${r.code}-1`])
    assert.deepEqual(tokens, ['snap-1', 'snap-1'])
    const [rows] = await pool.query('SELECT order_id, snap_token FROM payments WHERE reservation_id = ?', [r.id])
    assert.deepEqual(
      rows.map((p) => [p.order_id, p.snap_token]),
      [[`${r.code}-1`, 'snap-1']],
    )
    assert.equal((await w.post(`/api/reservations/${r.id}/payment`)).body.token, 'snap-1')
  })

  test('batas bayar Snap dihitung sejak token dibuat, bukan sejak metode bayar dipilih', () => {
    assert.equal(midtransTime(new Date('2026-12-08T06:41:12Z')), '2026-12-08 13:41:12 +0700')
    const now = new Date('2026-12-08T06:41:12Z')
    const body = snapRequest({
      orderId: 'ES-UJI-1',
      reservation: { id: 'rsv_uji', total: 50000, items: [], contact: { name: 'Uji', email: 'uji@contoh.id', phone: '08' } },
      destinationName: 'Keraton',
      minutesLeft: 59,
      now,
    })
    // Kedaluwarsa = 13:41:12 + 59 menit = 14:40:12 WIB, tidak melewati masa tahan kuota (14:41:12).
    assert.deepEqual(body.expiry, { start_time: '2026-12-08 13:41:12 +0700', unit: 'minute', duration: 59 })
  })

  test('log galat server tidak memuat header Authorization dari MidtransError', () => {
    const secret = Buffer.from(`${SERVER_KEY}:`).toString('base64')
    const err = Object.assign(new Error('Midtrans API is returning API error. HTTP status code: 400.'), {
      httpStatusCode: 400,
      rawHttpClientData: { request: { _header: `POST /snap/v1/transactions HTTP/1.1\r\nAuthorization: Basic ${secret}\r\n` } },
    })
    const logged = []
    const original = console.error
    console.error = (...args) => logged.push(format(...args))
    let status
    try {
      errorHandler(err, { method: 'POST', originalUrl: '/api/reservations/x/payment' }, {
        status: (s) => ((status = s), { json: () => {} }),
      })
    } finally {
      console.error = original
    }
    assert.equal(status, 500)
    assert.match(logged.join('\n'), /Midtrans API is returning API error/)
    assert.ok(!logged.join('\n').includes(secret), 'server key (base64) tidak boleh tercetak di log')
  })

  test('notifikasi dengan signature salah, nominal berbeda, atau order asing ditolak', async () => {
    const w = await agent(...ACCOUNTS.wisatawan)
    const { r, orderId } = await pendingReservation(w)
    const forged = await notify(orderId, r.total, { transaction_status: 'settlement', signature_key: 'a'.repeat(128) })
    assert.equal(forged.status, 403)
    const cheaper = await notify(orderId, r.total - 10000, { transaction_status: 'settlement' })
    assert.equal(cheaper.status, 400)
    const unknown = await notify('ES-TIDAKADA-1', r.total, { transaction_status: 'settlement' })
    assert.equal(unknown.status, 404)
    assert.equal((await statusOf(w, r)).status, 'MENUNGGU_PEMBAYARAN')
  })

  test('settlement: Lunas, e-tiket terkirim sekali walau notifikasi diulang', async () => {
    const w = await agent(...ACCOUNTS.wisatawan)
    const { r, orderId } = await pendingReservation(w)
    outbox.length = 0
    const paid = { transaction_status: 'settlement', payment_type: 'bank_transfer', transaction_id: 'trx-uji-1' }
    assert.equal((await notify(orderId, r.total, paid)).status, 200)
    const view = await statusOf(w, r)
    assert.equal(view.status, 'LUNAS')
    assert.equal(view.payment.method, 'bank_transfer')
    const [[p]] = await pool.query('SELECT status, transaction_id, raw_response FROM payments WHERE order_id = ?', [orderId])
    assert.equal(p.status, 'BERHASIL')
    assert.equal(p.transaction_id, 'trx-uji-1')
    assert.equal(p.raw_response.transaction_status, 'settlement')
    assert.equal(outbox.length, 1)
    assert.deepEqual(outbox[0].attachments, [`e-tiket-${r.code}.pdf`, `qr-${r.code}.png`])

    assert.equal((await notify(orderId, r.total, paid)).status, 200)
    assert.equal(outbox.length, 1)
  })

  test('signature diverifikasi dengan Signature Secret Key, bukan Server Key', async () => {
    const w = await agent(...ACCOUNTS.wisatawan)
    const { r, orderId } = await pendingReservation(w)
    const pending = { transaction_status: 'pending', status_code: '201' }
    assert.equal((await notify(orderId, r.total, pending, SERVER_KEY)).status, 403)
    assert.equal((await notify(orderId, r.total, pending)).status, 200)
    // Masa rotasi: notifikasi ulang yang masih ditandatangani kunci lama tetap diterima.
    assert.equal((await notify(orderId, r.total, pending, OLD_SIGNATURE_KEY)).status, 200)
    assert.equal((await notify(orderId, r.total, { ...pending, signature_key: 'pendek' })).status, 403)
  })

  test('notifikasi pending yang transaction_status-nya diubah tidak dianggap lunas', async () => {
    // Signature Midtrans hanya mencakup order_id, status_code, dan gross_amount. Notifikasi pending asli
    // (status_code 201) yang transaction_status-nya diganti menjadi settlement tetap lolos cek signature.
    const w = await agent(...ACCOUNTS.wisatawan)
    const { r, orderId } = await pendingReservation(w)
    outbox.length = 0
    assert.equal((await notify(orderId, r.total, { transaction_status: 'settlement', status_code: '201' })).status, 200)
    assert.equal(
      (await notify(orderId, r.total, { transaction_status: 'capture', fraud_status: 'accept', status_code: '201' })).status,
      200,
    )
    assert.equal((await statusOf(w, r)).status, 'MENUNGGU_PEMBAYARAN')
    assert.equal(outbox.length, 0)
  })

  test('pending dan capture yang ditahan fraud check belum mengubah status', async () => {
    const w = await agent(...ACCOUNTS.wisatawan)
    const { r, orderId } = await pendingReservation(w)
    assert.equal((await notify(orderId, r.total, { transaction_status: 'pending', status_code: '201' })).status, 200)
    assert.equal((await notify(orderId, r.total, { transaction_status: 'capture', fraud_status: 'challenge' })).status, 200)
    assert.equal((await statusOf(w, r)).status, 'MENUNGGU_PEMBAYARAN')
  })

  test('expire dan deny membatalkan reservasi dan mengembalikan kuota', async () => {
    const w = await agent(...ACCOUNTS.wisatawan)
    const before = await remaining()
    const a = await pendingReservation(w)
    const b = await pendingReservation(w)
    assert.equal(await remaining(), before - 6)
    assert.equal((await notify(a.orderId, a.r.total, { transaction_status: 'expire', status_code: '407' })).status, 200)
    assert.equal((await notify(b.orderId, b.r.total, { transaction_status: 'deny', status_code: '202' })).status, 200)
    const va = await statusOf(w, a.r)
    const vb = await statusOf(w, b.r)
    assert.equal(va.status, 'DIBATALKAN')
    assert.equal(va.cancelReason, 'Batas waktu pembayaran terlewati')
    assert.equal(vb.status, 'DIBATALKAN')
    assert.equal(vb.cancelReason, 'Pembayaran ditolak oleh payment gateway')
    assert.equal(await remaining(), before)
  })

  test('dana yang masuk setelah reservasi batal tidak menghidupkan reservasi lagi', async () => {
    const w = await agent(...ACCOUNTS.wisatawan)
    const { r, orderId } = await pendingReservation(w)
    await pool.query('UPDATE reservations SET expires_at = UTC_TIMESTAMP() - INTERVAL 1 MINUTE WHERE id = ?', [r.id])
    assert.equal((await statusOf(w, r)).status, 'DIBATALKAN')
    outbox.length = 0
    assert.equal((await notify(orderId, r.total, { transaction_status: 'settlement' })).status, 200)
    assert.equal((await statusOf(w, r)).status, 'DIBATALKAN')
    const [[p]] = await pool.query('SELECT status FROM payments WHERE order_id = ?', [orderId])
    assert.equal(p.status, 'BERHASIL')
    assert.equal(outbox.length, 0)
  })
})
