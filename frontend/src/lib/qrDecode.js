import jsQR from 'jsqr'

// Hanya di-import oleh worker pemindai (qrWorker.js) dan tes. Jangan di-import langsung dari
// halaman: jsQR harus tetap berada di chunk worker yang terpisah dari bundle utama.

/**
 * Dekode gambar RGBA (ImageData atau { data, width, height }) dengan jsQR.
 * Mengembalikan teks QR apa adanya, atau null bila tidak ada QR yang terbaca.
 */
export function decodeQr({ data, width, height }) {
  // QR e-tiket selalu gelap di atas latar terang, jadi percobaan warna terbalik dilewati.
  // Dekode jadi hampir dua kali lebih cepat.
  const hit = jsQR(data, width, height, { inversionAttempts: 'dontInvert' })
  return hit?.data || null
}
