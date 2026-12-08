// Pemindaian QR e-tiket untuk check-in (SRS 3.8).
//
// Jalur utama memakai BarcodeDetector bawaan peramban (Chrome/Edge di Android, macOS, ChromeOS).
// Bila API itu tidak ada atau tidak mendukung format qr_code (Safari/iOS, Firefox, Chrome di
// Windows/Linux), frame video disalin ke canvas lalu didekode jsQR di Web Worker (qrWorker.js).
// Worker beserta jsQR berada di chunk terpisah yang baru diunduh saat jalur cadangan dipakai,
// jadi bundle utama tidak membesar.
//
// Isi QR e-tiket adalah kode booking apa adanya: qrPng(r.code) di backend/src/services/ticketPdf.js
// (PDF dan lampiran email) serta <QRCodeSVG value={r.code}> di halaman e-tiket. Kedua jalur
// mengembalikan teks QR mentah; normalisasinya (trim, huruf besar) dilakukan alur check-in.

/** Sisi terpanjang frame yang dikirim ke jsQR. Frame yang lebih besar diperkecil dulu. */
export const MAX_DECODE_SIDE = 800

/** Jeda antar-percobaan dekode jsQR (ms). BarcodeDetector dicoba tiap frame. */
const JSQR_INTERVAL_MS = 100

/** Batas waktu memuat worker jsQR sebelum dianggap gagal (mis. koneksi putus). */
const WORKER_LOAD_TIMEOUT_MS = 20000

function namedError(name, cause) {
  const err = new Error(name, { cause })
  err.name = name
  return err
}

async function createNativeDetector() {
  const Detector = globalThis.BarcodeDetector
  if (typeof Detector?.getSupportedFormats !== 'function') return null
  try {
    if (!(await Detector.getSupportedFormats()).includes('qr_code')) return null
    const detector = new Detector({ formats: ['qr_code'] })
    return {
      engine: 'native',
      interval: 0,
      async detect(video) {
        const [code] = await detector.detect(video)
        return code?.rawValue || null
      },
      dispose() {},
    }
  } catch {
    return null
  }
}

/** Buat worker jsQR dan tunggu sampai skripnya termuat. */
function loadDecoderWorker() {
  return new Promise((resolve, reject) => {
    let worker = null
    const fail = (cause) => {
      clearTimeout(timer)
      worker?.terminate()
      reject(namedError('ScannerLoadError', cause))
    }
    const timer = setTimeout(() => fail(new Error('Waktu memuat worker habis.')), WORKER_LOAD_TIMEOUT_MS)
    try {
      worker = new Worker(new URL('./qrWorker.js', import.meta.url), { type: 'module' })
    } catch (err) {
      fail(err)
      return
    }
    worker.onmessage = () => {
      clearTimeout(timer)
      resolve(worker)
    }
    worker.onerror = (event) => {
      event.preventDefault()
      fail(event)
    }
    worker.postMessage('ping')
  })
}

/** Salin frame video ke canvas (diperkecil bila perlu), lalu ambil piksel RGBA-nya. */
function grabFrame(video, canvas, ctx) {
  const { videoWidth: vw, videoHeight: vh } = video
  if (video.readyState < 2 || !vw || !vh) return null
  const scale = Math.min(1, MAX_DECODE_SIDE / Math.max(vw, vh))
  const w = Math.round(vw * scale)
  const h = Math.round(vh * scale)
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w
    canvas.height = h
  }
  ctx.drawImage(video, 0, 0, w, h)
  return ctx.getImageData(0, 0, w, h)
}

async function createJsQrDetector() {
  const worker = await loadDecoderWorker()
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  return {
    engine: 'jsqr',
    interval: JSQR_INTERVAL_MS,
    detect(video) {
      const frame = grabFrame(video, canvas, ctx)
      if (!frame) return Promise.resolve(null)
      return new Promise((resolve, reject) => {
        worker.onmessage = ({ data }) => resolve(data.text ?? null)
        worker.onerror = reject
        // Buffer piksel dipindahkan (bukan disalin) ke worker.
        worker.postMessage({ buffer: frame.data.buffer, width: frame.width, height: frame.height }, [frame.data.buffer])
      })
    },
    dispose() {
      worker.terminate()
    },
  }
}

/** Pendeteksi terbaik yang tersedia: BarcodeDetector bila mendukung qr_code, selain itu jsQR. */
export async function createQrDetector() {
  return (await createNativeDetector()) ?? createJsQrDetector()
}

async function openCamera() {
  if (!navigator.mediaDevices?.getUserMedia) {
    // Di luar HTTPS/localhost, peramban tidak menyediakan navigator.mediaDevices sama sekali.
    throw namedError(window.isSecureContext === false ? 'InsecureContextError' : 'NotSupportedError')
  }
  return navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false })
}

/**
 * Buka kamera belakang di elemen video dan pindai sampai QR terbaca.
 * onReady(engine) dipanggil saat pemindaian dimulai, onCode(teks) sekali saat QR terbaca,
 * onError(err) bila kamera atau pemindai gagal. Mengembalikan fungsi untuk menghentikan semuanya.
 */
export function startQrScan(video, { onReady, onCode, onError }) {
  let active = true
  let stream = null
  let detector = null
  let raf = 0

  const shutdown = () => {
    active = false
    cancelAnimationFrame(raf)
    stream?.getTracks().forEach((t) => t.stop())
    detector?.dispose()
    detector = null
  }

  // Pendeteksi (termasuk worker jsQR bila perlu) disiapkan bersamaan dengan permintaan izin kamera.
  const detectorReady = createQrDetector().then((d) => {
    if (active) detector = d
    else d.dispose() // Pemindai sudah ditutup sebelum pendeteksi siap.
    return d
  })
  detectorReady.catch(() => {}) // Galatnya ditangani setelah kamera terbuka.

  const run = async () => {
    try {
      stream = await openCamera()
      // Pemindai sudah ditutup sebelum izin kamera diberikan: matikan lagi kameranya.
      if (!active) return shutdown()
      video.srcObject = stream
      video.muted = true
      await video.play()
      await detectorReady
      if (!active) return
      onReady?.(detector.engine)
      let next = 0
      const tick = async (now) => {
        if (!active) return
        if (now >= next) {
          let text = null
          try {
            text = await detector.detect(video)
          } catch {
            // Bingkai belum siap, coba lagi.
          }
          if (!active) return
          if (text) return onCode(text)
          next = performance.now() + detector.interval
        }
        raf = requestAnimationFrame(tick)
      }
      raf = requestAnimationFrame(tick)
    } catch (err) {
      if (!active) return
      shutdown()
      onError?.(err)
    }
  }
  run()

  return shutdown
}

const DENIED = {
  message: 'Izin kamera ditolak. Izinkan akses kamera untuk situs ini di pengaturan peramban, lalu coba lagi.',
  retry: true,
}
const NO_CAMERA = { message: 'Kamera tidak ditemukan di perangkat ini.', retry: true }
const BUSY = {
  message: 'Kamera sedang dipakai aplikasi lain atau tidak dapat dibuka. Tutup aplikasi tersebut, lalu coba lagi.',
  retry: true,
}

const SCANNER_ERRORS = {
  NotAllowedError: DENIED,
  PermissionDeniedError: DENIED, // nama lama di Chrome
  SecurityError: DENIED,
  NotFoundError: NO_CAMERA,
  DevicesNotFoundError: NO_CAMERA, // nama lama di Chrome
  OverconstrainedError: NO_CAMERA,
  NotReadableError: BUSY,
  TrackStartError: BUSY, // nama lama di Chrome
  AbortError: BUSY,
  InsecureContextError: { message: 'Kamera hanya dapat dipakai bila situs dibuka lewat HTTPS.', retry: false },
  NotSupportedError: {
    message: 'Peramban ini tidak mendukung akses kamera. Gunakan Chrome, Safari, Edge, atau Firefox versi terbaru.',
    retry: false,
  },
  ScannerLoadError: { message: 'Pemindai QR gagal dimuat. Periksa koneksi internet, lalu coba lagi.', retry: true },
}

/** Pesan untuk pengelola dari galat kamera/pemindai, beserta apakah tombol "Coba lagi" berguna. */
export function describeScannerError(err) {
  if (Object.hasOwn(SCANNER_ERRORS, err?.name)) return SCANNER_ERRORS[err.name]
  return { message: 'Kamera tidak dapat digunakan. Coba lagi.', retry: true }
}
