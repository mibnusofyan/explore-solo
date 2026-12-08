// Uji dekoder QR cadangan (jsQR) yang dipakai halaman check-in bila BarcodeDetector tidak tersedia
// (SRS 3.8). Sumber QR-nya fungsi asli backend, qrPng() di backend/src/services/ticketPdf.js, yang
// dipakai untuk PDF e-tiket dan lampiran email. Butuh dependensi backend terpasang (npm install).
import { before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { QRCodeSVG } from 'qrcode.react'
import { PNG } from 'pngjs'
import { decodeQr } from '../src/lib/qrDecode.js'
import { describeScannerError, MAX_DECODE_SIDE } from '../src/lib/qrScanner.js'

let qrPng
let bookingCode

before(async () => {
  try {
    ;({ qrPng } = await import('../../backend/src/services/ticketPdf.js'))
    ;({ bookingCode } = await import('../../backend/src/utils/ids.js'))
  } catch (err) {
    throw new Error('Gagal memuat qrPng dari backend. Jalankan "npm install" di folder backend/ dulu.', { cause: err })
  }
})

/** Normalisasi kode yang sama dengan POST /api/manager/check-in (reservationController.checkIn). */
const asCheckInCode = (text) => String(text || '').trim().toUpperCase()

async function ticketQr(code) {
  const png = PNG.sync.read(await qrPng(code))
  return { data: new Uint8ClampedArray(png.data), width: png.width, height: png.height }
}

function toGray({ data, width, height }) {
  const g = new Float32Array(width * height)
  for (let i = 0; i < g.length; i++) g[i] = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2]
  return g
}

function fromGray(gray, width, height) {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let p = 0; p < gray.length; p++) {
    data[p * 4] = gray[p]
    data[p * 4 + 1] = gray[p] * 0.97
    data[p * 4 + 2] = gray[p] * 0.92
    data[p * 4 + 3] = 255
  }
  return { data, width, height }
}

function sample(gray, w, h, x, y) {
  const x0 = Math.max(0, Math.min(w - 1, Math.floor(x)))
  const y0 = Math.max(0, Math.min(h - 1, Math.floor(y)))
  const x1 = Math.min(w - 1, x0 + 1)
  const y1 = Math.min(h - 1, y0 + 1)
  const fx = Math.max(0, Math.min(1, x - x0))
  const fy = Math.max(0, Math.min(1, y - y0))
  const top = gray[y0 * w + x0] * (1 - fx) + gray[y0 * w + x1] * fx
  const bottom = gray[y1 * w + x0] * (1 - fx) + gray[y1 * w + x1] * fx
  return top * (1 - fy) + bottom * fy
}

/** Blur 3×3 (kernel 1-2-1), meniru peredam derau kamera. */
function blur3(gray, w, h) {
  const out = new Float32Array(w * h)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let sum = 0
      let weight = 0
      for (let j = -1; j <= 1; j++) {
        for (let i = -1; i <= 1; i++) {
          const xx = x + i
          const yy = y + j
          if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue
          const k = (i ? 1 : 2) * (j ? 1 : 2)
          sum += gray[yy * w + xx] * k
          weight += k
        }
      }
      out[y * w + x] = sum / weight
    }
  }
  return out
}

function mulberry32(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * Bingkai kamera tiruan: QR di atas kartu putih, diskalakan ke `size` piksel dan diputar `angle`
 * derajat di tengah bingkai, kontras diturunkan ke lo..hi, lalu diberi derau ±noise. `denoise`
 * meniru peredam derau kamera (wajib untuk derau besar; derau mentah sebesar itu tidak realistis).
 */
function cameraFrame(img, { width = 640, height = 480, size = 200, angle = 0, lo = 45, hi = 210, noise = 8, denoise = false, seed = 7 } = {}) {
  const gray = toGray(img)
  const rand = mulberry32(seed)
  let out = new Float32Array(width * height)
  const k = img.width / size
  const rad = (angle * Math.PI) / 180
  const cos = Math.cos(rad)
  const sin = Math.sin(rad)
  const card = img.width * 0.12 // tepi kartu putih di sekitar QR
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const dx = x + 0.5 - width / 2
      const dy = y + 0.5 - height / 2
      const u = (cos * dx + sin * dy) * k + img.width / 2
      const v = (-sin * dx + cos * dy) * k + img.height / 2
      let g = 80 // meja/tangan di belakang kartu
      if (u >= 0 && v >= 0 && u < img.width && v < img.height) g = sample(gray, img.width, img.height, u - 0.5, v - 0.5)
      else if (u > -card && v > -card && u < img.width + card && v < img.height + card) g = 255
      out[y * width + x] = lo + ((hi - lo) * g) / 255 + (rand() - 0.5) * 2 * noise
    }
  }
  if (denoise) out = blur3(out, width, height)
  return fromGray(out, width, height)
}

/** Perkecil seperti ctx.drawImage(video, 0, 0, w, h) di grabFrame (bilinear). */
function downscale(img, width, height) {
  const gray = toGray(img)
  const out = new Float32Array(width * height)
  const sx = img.width / width
  const sy = img.height / height
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) out[y * width + x] = sample(gray, img.width, img.height, (x + 0.5) * sx - 0.5, (y + 0.5) * sy - 0.5)
  }
  return fromGray(out, width, height)
}

/** Rasterisasi <QRCodeSVG> halaman e-tiket (TicketDetail.jsx) menjadi gambar RGBA. */
function renderTicketPageQr(code, pxPerModule = 4) {
  const svg = renderToStaticMarkup(createElement(QRCodeSVG, { value: code, size: 156, marginSize: 1 }))
  const modules = Number(svg.match(/viewBox="0 0 (\d+) \1"/)[1])
  const size = modules * pxPerModule
  const data = new Uint8ClampedArray(size * size * 4).fill(255)
  let runs = 0
  for (const m of svg.matchAll(/M(\d+)[ ,](\d+)\s*h(\d+)v1H\d+z/g)) {
    const [x, y, len] = m.slice(1).map(Number)
    runs++
    for (let py = y * pxPerModule; py < (y + 1) * pxPerModule; py++) {
      for (let px = x * pxPerModule; px < (x + len) * pxPerModule; px++) {
        const i = (py * size + px) * 4
        data[i] = data[i + 1] = data[i + 2] = 0
      }
    }
  }
  assert.ok(runs > 20, 'Format SVG qrcode.react berubah; perbarui rasterisasi di tes ini.')
  return { data, width: size, height: size }
}

describe('Dekoder QR cadangan (jsQR) membaca QR e-tiket asli dari backend', () => {
  test('kode demo check-in terbaca persis dari PNG qrPng()', async () => {
    const text = decodeQr(await ticketQr('ES-HR7K2M'))
    assert.equal(text, 'ES-HR7K2M')
    assert.equal(asCheckInCode(text), 'ES-HR7K2M')
  })

  test('30 kode booking acak dari bookingCode() backend terbaca semuanya', async () => {
    for (let n = 0; n < 30; n++) {
      const code = bookingCode()
      assert.equal(decodeQr(await ticketQr(code)), code)
    }
  })

  test('bingkai kamera 640×480: kontras rendah dan berderau', async () => {
    const qr = await ticketQr('ES-HR7K2M')
    assert.equal(decodeQr(cameraFrame(qr, { noise: 16 })), 'ES-HR7K2M')
  })

  test('QR kecil dan miring, dari berbagai sudut', async () => {
    const qr = await ticketQr('ES-7QX3PA')
    for (const angle of [-35, -12, 5, 20, 45]) {
      assert.equal(decodeQr(cameraFrame(qr, { size: 130, angle, seed: angle + 100 })), 'ES-7QX3PA', `sudut ${angle}°`)
    }
  })

  test('cahaya redup: derau besar setelah peredam derau kamera', async () => {
    const qr = await ticketQr('ES-HR7K2M')
    const frame = cameraFrame(qr, { size: 170, angle: 15, lo: 30, hi: 150, noise: 16, denoise: true, seed: 9 })
    assert.equal(decodeQr(frame), 'ES-HR7K2M')
  })

  test(`bingkai 1280×720 yang diperkecil ke sisi terpanjang ${MAX_DECODE_SIDE} px tetap terbaca`, async () => {
    const qr = await ticketQr('ES-K8M2ZD')
    const frame = cameraFrame(qr, { width: 1280, height: 720, size: 240, angle: -8, seed: 11 })
    const h = Math.round((720 * MAX_DECODE_SIDE) / 1280)
    assert.equal(decodeQr(downscale(frame, MAX_DECODE_SIDE, h)), 'ES-K8M2ZD')
  })

  test('QR di halaman e-tiket (qrcode.react) memberi kode yang sama', async () => {
    const page = renderTicketPageQr('ES-HR7K2M')
    assert.equal(decodeQr(cameraFrame(page, { size: 180, angle: 6, seed: 5 })), 'ES-HR7K2M')
  })

  test('bingkai tanpa QR menghasilkan null', () => {
    const rand = mulberry32(42)
    const gray = new Float32Array(320 * 240).map(() => 100 + rand() * 60)
    assert.equal(decodeQr(fromGray(gray, 320, 240)), null)
  })
})

describe('Pesan galat kamera berbahasa Indonesia', () => {
  test('izin ditolak, kamera tidak ada, kamera sibuk, dan pemindai gagal dimuat dibedakan', () => {
    assert.match(describeScannerError({ name: 'NotAllowedError' }).message, /Izin kamera ditolak/)
    assert.match(describeScannerError({ name: 'NotFoundError' }).message, /Kamera tidak ditemukan/)
    assert.match(describeScannerError({ name: 'NotReadableError' }).message, /dipakai aplikasi lain/)
    assert.match(describeScannerError({ name: 'ScannerLoadError' }).message, /Pemindai QR gagal dimuat/)
  })

  test('halaman non-HTTPS tidak menawarkan coba lagi', () => {
    const err = describeScannerError({ name: 'InsecureContextError' })
    assert.match(err.message, /HTTPS/)
    assert.equal(err.retry, false)
  })

  test('galat lain memakai pesan umum', () => {
    for (const name of [undefined, 'TypeError', 'constructor']) {
      assert.equal(describeScannerError({ name }).message, 'Kamera tidak dapat digunakan. Coba lagi.')
    }
  })
})
