// Worker pemindai QR cadangan. jsQR dijalankan di luar thread utama karena satu bingkai gelap
// atau berderau bisa memakan ratusan milidetik; di thread utama, tombol halaman akan macet.
import { decodeQr } from './qrDecode'

self.onmessage = ({ data: msg }) => {
  if (msg === 'ping') {
    self.postMessage({ ready: true })
    return
  }
  let text = null
  try {
    text = decodeQr({ data: new Uint8ClampedArray(msg.buffer), width: msg.width, height: msg.height })
  } catch {
    // Bingkai tidak valid: anggap tidak ada QR.
  }
  self.postMessage({ text })
}
