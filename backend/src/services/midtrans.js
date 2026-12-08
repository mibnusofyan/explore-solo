import { createHash, timingSafeEqual } from 'node:crypto'
import midtransClient from 'midtrans-client'
import { config } from '../config/index.js'

let snap
let core

function clients() {
  if (!config.midtrans.enabled) throw new Error('Midtrans belum dikonfigurasi.')
  snap ??= new midtransClient.Snap({
    isProduction: config.midtrans.isProduction,
    serverKey: config.midtrans.serverKey,
    clientKey: config.midtrans.clientKey,
  })
  core ??= new midtransClient.CoreApi({
    isProduction: config.midtrans.isProduction,
    serverKey: config.midtrans.serverKey,
    clientKey: config.midtrans.clientKey,
  })
  return { snap, core }
}

export const snapScriptUrl = () =>
  config.midtrans.isProduction ? 'https://app.midtrans.com/snap/snap.js' : 'https://app.sandbox.midtrans.com/snap/snap.js'

/** Waktu dalam format expiry Midtrans, "yyyy-MM-dd HH:mm:ss +0700" (WIB). */
export function midtransTime(date = new Date()) {
  return `${new Date(date.getTime() + 7 * 3_600_000).toISOString().slice(0, 19).replace('T', ' ')} +0700`
}

/** Buat transaksi Snap untuk satu reservasi; kedaluwarsa mengikuti sisa waktu tahan kuota. */
export async function createSnapTransaction(params) {
  const { snap } = clients()
  return snap.createTransaction(snapRequest(params))
}

/** Isi permintaan transaksi Snap. Dipisah agar bisa diuji tanpa memanggil Midtrans. */
export function snapRequest({ orderId, reservation, destinationName, minutesLeft, now = new Date() }) {
  return {
    transaction_details: { order_id: orderId, gross_amount: reservation.total },
    item_details: reservation.items.map((i) => ({
      id: i.ticketId,
      price: i.price,
      quantity: i.qty,
      name: `${i.name} - ${destinationName}`.slice(0, 50),
    })),
    customer_details: {
      first_name: reservation.contact.name.slice(0, 50),
      email: reservation.contact.email,
      phone: reservation.contact.phone,
    },
    // Tanpa start_time, Midtrans baru menghitung mundur saat pelanggan memilih metode bayar, sehingga VA
    // bisa tetap berlaku setelah masa tahan kuota habis dan reservasi sudah dibatalkan otomatis.
    expiry: { start_time: midtransTime(now), unit: 'minute', duration: Math.max(1, minutesLeft) },
    callbacks: { finish: `${config.appUrl}/reservasi/${reservation.id}` },
  }
}

export async function fetchTransactionStatus(orderId) {
  const { core } = clients()
  return core.transaction.status(orderId)
}

/** Verifikasi signature_key notifikasi Midtrans: SHA512(order_id + status_code + gross_amount + Signature Secret Key). */
export function verifySignature(n) {
  if (typeof n.signature_key !== 'string') return false
  const received = Buffer.from(n.signature_key)
  return config.midtrans.signatureKeys.some((key) => {
    const expected = Buffer.from(
      createHash('sha512').update(`${n.order_id}${n.status_code}${n.gross_amount}${key}`).digest('hex'),
    )
    return expected.length === received.length && timingSafeEqual(expected, received)
  })
}

/** Petakan status transaksi Midtrans menjadi hasil: 'paid' | 'failed' | 'pending'. */
export function outcomeOf(n) {
  const s = n.transaction_status
  // Signature hanya mencakup order_id, status_code, dan gross_amount, jadi transaction_status bisa diubah
  // tanpa merusak signature. Status lunas karena itu juga harus ber-status_code 200: notifikasi pending
  // asli (201) yang transaction_status-nya diganti menjadi settlement tidak dianggap lunas.
  const success = String(n.status_code) === '200'
  if (success && (s === 'settlement' || (s === 'capture' && (!n.fraud_status || n.fraud_status === 'accept')))) return 'paid'
  if (['deny', 'cancel', 'expire', 'failure'].includes(s)) return 'failed'
  return 'pending'
}
