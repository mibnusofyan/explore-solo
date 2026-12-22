# Pengujian Cypress Explore Solo

Suite menguji build React dan API Express pada origin lokal yang sama. Cypress memakai katalog dan akun wisatawan dari seed proyek. Gunakan database uji yang terpisah.

1. Jalankan `npm run setup` dan `npm run build` dari root proyek.
2. Siapkan database MySQL/MariaDB khusus pengujian. Di `backend/.env.test`, sesuaikan DB_HOST, DB_PORT, DB_USER, DB_PASSWORD dan DB_NAME. Pastikan NODE_ENV bernilai test.
3. Untuk database uji **baru dan kosong**, jalankan dari folder backend:

   ```powershell
   node --env-file=.env.test src/db/migrate.js
   node --env-file=.env.test src/db/seed.js
   ```

   Seed menulis ulang data. Lewati langkah ini bila data demo sudah tersedia.

4. Dari folder backend, jalankan aplikasi:

   ```powershell
   $env:HOST = '127.0.0.1'
   $env:PORT = '4187'
   node --env-file=.env.test src/server.js
   ```

5. Dari terminal kedua di root, jalankan `npm run test:cypress`. Jika menjalankan dari terminal dengan variabel ELECTRON_RUN_AS_NODE aktif, kosongkan dahulu dengan `Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue`.

Setiap run mengganti screenshot dan rekap mesin dalam `cypress/hasil`. Laporan Word mendokumentasikan run yang tertera pada halaman rekap. Simpan salinan bukti sebelum menjalankan suite kembali bila perlu membandingkan dua run.

## Menjalankan suite pada production

Dari root proyek, jalankan perintah berikut. Cypress menggunakan URL deployment untuk halaman dan API. Skenario BE04 menggunakan akun wisatawan demo dari seed proyek.

```powershell
npm run test:cypress -- --config "baseUrl=https://exploresolo.pantaugizi.com,screenshotsFolder=cypress/hasil-production/screenshots"
```

Screenshot dan `run.json` untuk perintah ini tersimpan di `cypress/hasil-production`.
