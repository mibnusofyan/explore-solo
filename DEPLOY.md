# Panduan Deploy Explore Solo

Panduan ini membawa Explore Solo dari server Ubuntu kosong sampai berjalan di `https://<domain-anda>`, sesuai lingkungan operasi SRS 2.4:

| Komponen | Versi |
|---|---|
| Sistem operasi | Ubuntu Server 22.04 LTS (SRS 2.4), juga 24.04 LTS |
| Web server | Nginx (reverse proxy + HTTPS Let's Encrypt) |
| Basis data | MySQL 8.0 |
| Runtime | Node.js 24 LTS (Express 5 melayani API dan hasil build React) |
| Proses | systemd |

Semua berkas konfigurasi ada di folder [`deploy/`](deploy/):

| Berkas | Isi |
|---|---|
| [`deploy/nginx/explore-solo.conf`](deploy/nginx/explore-solo.conf) | Situs Nginx: pengalihan HTTP→HTTPS, sertifikat Let's Encrypt, reverse proxy ke Node, batas unggahan 6 MB |
| [`deploy/systemd/explore-solo.service`](deploy/systemd/explore-solo.service) | Layanan systemd untuk backend, dengan pengamanan proses |
| [`deploy/production.env.example`](deploy/production.env.example) | Contoh `backend/.env` produksi |
| [`deploy/backup.sh`](deploy/backup.sh) | Cadangan database dan folder unggahan |
| [`deploy/update.sh`](deploy/update.sh) | Memperbarui aplikasi ke versi terbaru |

## Gambaran arsitektur

```
Pengunjung ─┐                    ┌─ :80  tantangan Let's Encrypt, sisanya dialihkan ke HTTPS
Midtrans ───┴── internet ──▶ Nginx ─┤
                                    └─ :443 HTTPS ──▶ Node.js 127.0.0.1:4000 (layanan explore-solo)
                                                        ├─▶ MySQL 8.0 127.0.0.1:3306
                                                        └─▶ /var/lib/explore-solo/uploads (foto)
```

- Hanya port 22, 80, dan 443 yang terbuka ke internet. Node dan MySQL hanya mendengarkan `127.0.0.1`.
- Nginx meneruskan `X-Forwarded-Proto` dan `X-Forwarded-For`. Express memercayai header itu hanya dari loopback (`trust proxy` = `loopback`), sehingga cookie sesi bertanda **Secure** dan batas percobaan login dihitung per IP pengunjung, bukan per Nginx.

Nama dan jalur yang dipakai di seluruh panduan:

| Hal | Nilai |
|---|---|
| Domain | `explore-solo.example.com`, ganti dengan domain Anda |
| Folder aplikasi | `/var/www/explore-solo`, dimiliki pengguna SSH Anda |
| Pengguna layanan | `explore-solo` (pengguna sistem tanpa login) |
| Folder unggahan | `/var/lib/explore-solo/uploads` |
| Basis data dan pengguna MySQL | `explore_solo` dan `explore_solo` |

## 0. Prasyarat

1. **VPS Ubuntu Server 22.04 atau 24.04 LTS** dengan IP publik. SRS 2.4 menyebut minimal 2 vCPU, RAM 4 GB, dan penyimpanan 20 GB. Dengan RAM 1–2 GB, tambahkan swap (langkah 1) agar `npm ci` dan build tidak kehabisan memori.
2. **Akses SSH dengan pengguna biasa yang punya `sudo`**, misalnya `ubuntu` atau `deploy`. Bila penyedia hanya memberi akun `root`, buat pengguna dulu, lalu masuk ulang dengan pengguna itu:

   ```bash
   adduser deploy
   usermod -aG sudo deploy
   ```

3. **Domain atau subdomain** dengan **record A** yang menunjuk ke IP publik VPS. Jangan membuat record AAAA kecuali IPv6 di server memang aktif, karena Let's Encrypt akan mencoba IPv6 lebih dulu.
4. **Firewall di panel penyedia** (security group), bila ada, membuka port 22, 80, dan 443.
5. **Kunci Midtrans** (sandbox untuk demo) dan, bila ingin email sungguhan terkirim, **akun SMTP**.

Setiap kali membuka sesi SSH baru untuk mengikuti panduan ini, jalankan dua baris berikut dengan domain Anda:

```bash
export DOMAIN=explore-solo.example.com
export APP_DIR=/var/www/explore-solo
```

## 1. Siapkan server

```bash
sudo apt update && sudo apt -y upgrade
sudo apt install -y git curl ca-certificates ufw
```

Bila muncul dialog "Which services should be restarted?", cukup tekan Enter. Bila setelahnya ada berkas `/var/run/reboot-required`, jalankan `sudo reboot` lalu masuk lagi.

Aktifkan firewall. Izinkan SSH **sebelum** `ufw enable`, agar sesi Anda tidak terputus:

```bash
sudo ufw allow OpenSSH
sudo ufw allow 80,443/tcp
sudo ufw enable
sudo ufw status
```

Zona waktu server boleh tetap UTC. Aplikasi menghitung WIB sendiri, dan MySQL diatur ke UTC di langkah 5.

Hanya bila RAM di bawah 4 GB, tambahkan swap 2 GB:

```bash
sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile
sudo mkswap /swapfile && sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
```

## 2. Pasang Node.js 24 LTS, MySQL 8.0, Nginx, dan Certbot

Node.js dari repositori resmi NodeSource. Paket `nodejs` bawaan Ubuntu terlalu lama.

```bash
curl -fsSL https://deb.nodesource.com/setup_24.x -o /tmp/nodesource_setup.sh
sudo -E bash /tmp/nodesource_setup.sh
sudo apt install -y nodejs mysql-server nginx certbot
```

Periksa versinya:

```bash
node -v           # v24.x
mysql --version   # 8.0.x
nginx -v          # 1.18 di Ubuntu 22.04, 1.24 di Ubuntu 24.04
systemctl is-active mysql nginx
```

Node.js 24 adalah versi yang dipakai saat pengembangan dan pengujian, dengan dukungan keamanan sampai April 2028. Node.js 26 LTS juga bisa dipakai (ganti `setup_24.x` menjadi `setup_26.x`), tetapi jalankan `npm test` dulu di versi itu.

Sekarang buka `http://<domain-anda>` di peramban. Halaman "Welcome to nginx!" berarti DNS, firewall, dan Nginx sudah benar. Langkah HTTPS nanti membutuhkan halaman ini.

## 3. Ambil kode dan build frontend

```bash
sudo mkdir -p $APP_DIR
sudo chown $USER:$USER $APP_DIR
git clone https://github.com/mibnusofyan/explore-solo.git $APP_DIR
cd $APP_DIR
npm --prefix backend ci --omit=dev
npm --prefix frontend ci
npm --prefix frontend run build
```

`--omit=dev` melewatkan alat pengembangan backend (ESLint, supertest). Frontend butuh devDependencies (Vite, Tailwind) untuk build. Hasilnya ada di `frontend/dist/` dan dilayani Express.

Bila repositori privat, jangan menaruh token di URL. Pakai **deploy key** yang hanya bisa membaca:

```bash
ssh-keygen -t ed25519 -C "server explore-solo" -f ~/.ssh/id_ed25519 -N ""
cat ~/.ssh/id_ed25519.pub
```

Tambahkan kunci publik itu di GitHub, **Settings → Deploy keys → Add deploy key**, tanpa mencentang "Allow write access". Lalu clone lewat SSH: `git clone git@github.com:mibnusofyan/explore-solo.git $APP_DIR`.

## 4. Konfigurasi `backend/.env`

Salin contoh produksi, isi domain, lalu buat dua rahasia acak tanpa menampilkannya di layar:

```bash
cd $APP_DIR
cp deploy/production.env.example backend/.env
chmod 600 backend/.env
sed -i "s/explore-solo.example.com/$DOMAIN/g" backend/.env
sed -i "s|^SESSION_SECRET=.*|SESSION_SECRET=$(openssl rand -hex 32)|" backend/.env
sed -i "s|^DB_PASSWORD=.*|DB_PASSWORD=$(openssl rand -hex 24)|" backend/.env
```

Lalu buka `nano backend/.env` dan isi kunci Midtrans serta SMTP (bagian 8 dan 9). Simpan dengan Ctrl+O, Enter, lalu Ctrl+X. Jangan menempelkan isi `.env` di chat, issue, atau tangkapan layar.

Periksa hasilnya tanpa membuka rahasia:

```bash
grep -E '^(NODE_ENV|APP_URL|UPLOAD_DIR|MIDTRANS_IS_PRODUCTION)=' backend/.env
grep -cE '^(SESSION_SECRET|DB_PASSWORD|MIDTRANS_SERVER_KEY|MIDTRANS_CLIENT_KEY|MIDTRANS_SIGNATURE_KEY)=.+' backend/.env   # harus 5
```

Aturan format: satu `NAMA=nilai` per baris, komentar di baris sendiri. Tanda `#` di tengah nilai tanpa tanda kutip dianggap awal komentar, jadi bungkus nilai yang memuat spasi atau `#` dengan tanda kutip ganda.

### Daftar variabel lingkungan produksi

| Variabel | Wajib | Nilai produksi | Keterangan |
|---|---|---|---|
| `NODE_ENV` | ya | `production` | Cookie sesi Secure, CSP `upgrade-insecure-requests`, log akses format `combined`, dan simulasi pembayaran mati. Unit systemd juga memaksakan nilai ini. |
| `PORT` | tidak | `4000` | Bila diubah, ubah juga `proxy_pass` di konfigurasi Nginx dan `PORT` saat menjalankan `update.sh`. |
| `HOST` | tidak | `127.0.0.1` | Alamat yang didengarkan Node. Di produksi bawaannya `127.0.0.1`, jadi port 4000 tidak bisa diakses langsung dari internet. |
| `APP_URL` | ya | `https://explore-solo.example.com` | Alamat publik, `https`, tanpa `/` di akhir. Dipakai untuk tautan di email, redirect verifikasi akun, halaman kembali dari Midtrans Snap, dan origin CORS. |
| `SESSION_SECRET` | ya | hasil `openssl rand -hex 32` | Kunci tanda tangan cookie sesi. Bila kosong, backend menolak start. Mengganti nilainya membuat semua pengguna keluar. |
| `DB_HOST` | ya | `127.0.0.1` | |
| `DB_PORT` | ya | `3306` | |
| `DB_NAME` | ya | `explore_solo` | |
| `DB_USER` | ya | `explore_solo` | Pengguna khusus aplikasi, bukan `root`. |
| `DB_PASSWORD` | ya | hasil `openssl rand -hex 24` | Sama dengan kata sandi pengguna MySQL di langkah 5. |
| `UPLOAD_DIR` | ya | `/var/lib/explore-solo/uploads` | Wajib dengan unit systemd di repo ini, karena selain folder ini sistem berkas bersifat hanya-baca bagi aplikasi. Tanpa variabel ini, bawaannya `backend/uploads/`. |
| `MIDTRANS_SERVER_KEY` | ya | dari dashboard, sandbox biasanya diawali `SB-Mid-server-` | Tanpa kunci ini, pembayaran nonaktif di produksi. |
| `MIDTRANS_CLIENT_KEY` | ya | `SB-Mid-client-…` | Dipakai Snap di peramban. |
| `MIDTRANS_SIGNATURE_KEY` | **ya** | Signature Secret Key | Lihat kotak di bawah tabel. Saat rotasi kunci, isi `baru,lama`. |
| `MIDTRANS_IS_PRODUCTION` | ya | `false` | `false` = sandbox, untuk demo dan pengujian (SRS 2.7). `true` hanya dengan kunci akun Midtrans produksi yang sudah aktif. Kunci sandbox dan produksi tidak bisa dicampur. |
| `SMTP_HOST` | disarankan | mis. `smtp.gmail.com` | Bila kosong, email verifikasi dan e-tiket tidak terkirim, dan isinya (termasuk tautan verifikasi) hanya dicetak ke log layanan. |
| `SMTP_PORT` | tidak | `587` atau `465` | |
| `SMTP_SECURE` | tidak | `false` untuk 587, `true` untuk 465 | |
| `SMTP_USER` | bila SMTP diisi | | |
| `SMTP_PASS` | bila SMTP diisi | | Untuk Gmail, pakai App Password, bukan kata sandi akun. |
| `MAIL_FROM` | tidak | `"Explore Solo <alamat@domain>"` | Pakai tanda kutip ganda. Harus alamat yang diizinkan layanan SMTP Anda. |
| `SESSION_MAX_AGE_HOURS` | tidak | `168` | Lama sesi login, dalam jam. |
| `PAYMENT_WINDOW_MINUTES` | tidak | `60` | Batas waktu bayar sebelum reservasi dibatalkan otomatis. |
| `TRUST_PROXY` | tidak | `loopback` | Ubah hanya bila Nginx berjalan di mesin lain, mis. `10.0.0.5` atau jumlah hop `1`. Nilai `true` ditolak karena membuat IP klien bisa dipalsukan. |
| `CORS_ORIGIN` | tidak | kosong | Bawaannya sama dengan `APP_URL`. Hanya perlu bila frontend dilayani dari origin lain. |
| `FRONTEND_DIST` | tidak | kosong | Bawaannya `frontend/dist`. |
| `PAYMENT_SIMULATION` | **jangan diisi** | kosong | `true` mengizinkan siapa pun menandai reservasi lunas tanpa membayar. Untuk uji pembayaran, pakai Midtrans sandbox. |
| `VITE_SHOW_DEMO` | tidak | kosong | Dibaca saat **build** frontend, bukan dari `backend/.env`. `VITE_SHOW_DEMO=true npm --prefix frontend run build` menampilkan panel akun demo beserta passwordnya di halaman login. Di server publik, siapa pun bisa masuk sebagai admin, jadi pakai hanya untuk demo singkat. |

> [!IMPORTANT]
> **`MIDTRANS_SIGNATURE_KEY` wajib diisi.** Sejak 28 Oktober 2026 Midtrans menandatangani setiap notifikasi pembayaran dengan **Signature Secret Key**, bukan dengan Server Key: `signature_key = SHA512(order_id + status_code + gross_amount + SignatureSecretKey)`. Kuncinya ada di halaman yang sama dengan Server Key (dashboard Midtrans → **Settings → Access Keys**). Bila variabel ini kosong, backend memverifikasi dengan Server Key, sehingga setiap notifikasi ditolak **403**. Status pembayaran lalu hanya diperbarui saat pembeli berada di halaman pembayaran atau reservasinya, karena aplikasi menanyakan status ke Midtrans dari sana. Pembayaran yang diselesaikan belakangan, mis. transfer virtual account dari ATM, bisa tidak tercatat sampai reservasinya dibatalkan otomatis saat batas waktu bayar habis, padahal dananya sudah masuk. Backend mencetak peringatan di log saat start bila kunci ini kosong.

## 5. Siapkan MySQL 8.0

Ubuntu sudah memasang MySQL dengan aman untuk penggunaan ini: MySQL hanya mendengarkan `127.0.0.1`, dan `root` hanya bisa masuk lewat `sudo mysql` (auth_socket). `mysql_secure_installation` tidak diperlukan. Di Ubuntu 22.04 skrip itu bahkan bisa berulang terus pada langkah kata sandi root.

**Zona waktu UTC.** Aplikasi menyimpan semua waktu dalam UTC. Kolom `created_at` diisi `CURRENT_TIMESTAMP` oleh MySQL, jadi samakan zona MySQL:

```bash
printf "[mysqld]\ndefault-time-zone = '+00:00'\n" | sudo tee /etc/mysql/mysql.conf.d/explore-solo.cnf
sudo systemctl restart mysql
sudo mysql -N -e "SELECT @@global.time_zone"   # +00:00
```

**Basis data dan pengguna aplikasi**, dengan kata sandi yang sudah dibuat di `backend/.env`. Kata sandi dikirim lewat stdin, jadi tidak tampil di layar maupun di daftar proses:

```bash
cd $APP_DIR
DB_PASS=$(grep '^DB_PASSWORD=' backend/.env | cut -d= -f2-)
sudo mysql <<SQL
CREATE DATABASE IF NOT EXISTS explore_solo CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER IF NOT EXISTS 'explore_solo'@'localhost' IDENTIFIED BY '${DB_PASS}';
GRANT ALL PRIVILEGES ON explore_solo.* TO 'explore_solo'@'localhost';
SQL
unset DB_PASS
```

**Tabel dan data awal:**

```bash
npm --prefix backend run db:migrate
npm --prefix backend run db:seed
```

> [!WARNING]
> `db:seed` **menghapus seluruh isi tabel**, lalu mengisi data demo beserta akun demo yang passwordnya tercantum di README (mis. `admin@exploresolo.id` / `admin12345`). Jalankan sekali saat pemasangan awal saja. Setelah situs online, segera masuk sebagai admin dan ganti passwordnya lewat **Profil → Ganti password**, lalu bagikan akun demo kepada penguji secara pribadi. Jangan pernah menjalankan `db:seed` atau `db:reset` lagi setelah ada data sungguhan. Bila tiket demo `ES-HR7K2M` perlu bertanggal hari ini untuk presentasi check-in, `db:seed` pagi itu juga menghapus semua data lain.

Backend juga menjalankan migrasi (`CREATE TABLE IF NOT EXISTS`) setiap kali start, jadi tabel baru dari versi berikutnya dibuat otomatis.

## 6. Pasang layanan systemd

Layanan berjalan sebagai pengguna sistem `explore-solo`. Pengguna ini hanya bisa membaca kode dan `.env`, dan hanya bisa menulis ke `/var/lib/explore-solo`:

```bash
sudo useradd --system --user-group --no-create-home --shell /usr/sbin/nologin explore-solo
sudo chgrp explore-solo $APP_DIR/backend/.env
sudo chmod 640 $APP_DIR/backend/.env
sudo cp $APP_DIR/deploy/systemd/explore-solo.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now explore-solo
```

Bila `APP_DIR` Anda bukan `/var/www/explore-solo`, ubah `WorkingDirectory` di `/etc/systemd/system/explore-solo.service` sebelum `daemon-reload`.

Periksa:

```bash
systemctl status explore-solo --no-pager
curl -s http://127.0.0.1:4000/api/health          # {"ok":true,...}
journalctl -u explore-solo -n 20 --no-pager
```

Log saat start harus memuat `Explore Solo API berjalan di http://127.0.0.1:4000 (production)` dan `Pembayaran: Midtrans`, tanpa `PERINGATAN`. Ikuti log secara langsung dengan `journalctl -u explore-solo -f`.

## 7. Aktifkan HTTPS

**a. Terbitkan sertifikat.** Situs bawaan Nginx (yang menampilkan "Welcome to nginx!") melayani `/var/www/html` di port 80, jadi certbot bisa menaruh file tantangan di sana:

```bash
sudo certbot certonly --webroot -w /var/www/html -d $DOMAIN --deploy-hook "systemctl reload nginx"
```

Certbot menanyakan alamat email dan persetujuan ketentuan Let's Encrypt. Bila berhasil, sertifikat ada di `/etc/letsencrypt/live/<domain>/`. `--deploy-hook` tersimpan di konfigurasi perpanjangan, sehingga Nginx dimuat ulang setiap kali sertifikat diperbarui. Paket `certbot` sudah memasang timer perpanjangan otomatis.

**b. Pasang situs Explore Solo** dan matikan situs bawaan:

```bash
sudo cp $APP_DIR/deploy/nginx/explore-solo.conf /etc/nginx/sites-available/explore-solo
sudo sed -i "s/explore-solo.example.com/$DOMAIN/g" /etc/nginx/sites-available/explore-solo
sudo ln -s /etc/nginx/sites-available/explore-solo /etc/nginx/sites-enabled/explore-solo
sudo rm /etc/nginx/sites-enabled/default
sudo nginx -t && sudo systemctl reload nginx
```

`nginx -t` harus menjawab `syntax is ok` dan `test is successful`. Lokasi tantangan Let's Encrypt (`/.well-known/acme-challenge/`) tetap dilayani lewat HTTP dari `/var/www/html`, jadi perpanjangan tetap jalan setelah situs bawaan dimatikan.

**c. Uji:**

```bash
curl -sI http://$DOMAIN | head -3                        # 301, Location: https://...
curl -sI https://$DOMAIN | grep -iE '^(HTTP|strict-transport)'
curl -s https://$DOMAIN/api/health
sudo certbot renew --dry-run                             # simulasi perpanjangan harus berhasil
systemctl list-timers | grep certbot
```

## 8. Hubungkan Midtrans

1. Isi `MIDTRANS_SERVER_KEY`, `MIDTRANS_CLIENT_KEY`, dan **`MIDTRANS_SIGNATURE_KEY`** di `backend/.env` dari dashboard Midtrans → **Settings → Access Keys**. Untuk demo, pakai dashboard sandbox dan `MIDTRANS_IS_PRODUCTION=false`.
2. Di dashboard yang sama (sandbox untuk kunci sandbox), buka **Settings → Configuration** dan isi **Payment Notification URL** dengan:

   ```
   https://<domain-anda>/api/payments/midtrans/notification
   ```

3. Muat ulang layanan: `sudo systemctl restart explore-solo`.

> [!IMPORTANT]
> **Notification URL harus persis `https://<domain>/api/payments/midtrans/notification`**: memakai `https`, domain yang sama dengan `APP_URL`, dan tanpa port. Midtrans tidak mengikuti pengalihan. Bila Anda mengisi `http://…`, Nginx menjawab 301, notifikasi tidak pernah sampai, dan Midtrans tidak mengulanginya. Endpoint ini juga harus bisa dijangkau dari internet, jadi tidak bisa memakai `localhost`.

**Uji:** pesan tiket, lalu bayar di Snap dengan kartu uji sandbox `4811 1111 1111 1114`, bulan dan tahun berlaku apa saja di masa depan (mis. `01/30`), CVV `123`, dan OTP 3DS `112233`. Status reservasi harus menjadi **Lunas**.

Status Lunas di layar belum membuktikan webhook berjalan, karena setelah Snap ditutup aplikasi juga menanyakan status ke Midtrans. Bukti webhook ada di log Nginx:

```bash
sudo grep 'midtrans/notification' /var/log/nginx/access.log | tail -3   # angka setelah "POST /api/payments/midtrans/notification ..." harus 200
```

- Tidak ada baris sama sekali: Notification URL belum diisi, salah alamat, atau diisi di dashboard yang lain (sandbox dan produksi punya pengaturan masing-masing).
- `403`: signature tidak cocok. Periksa `MIDTRANS_SIGNATURE_KEY`, lalu restart layanan.
- `404` dengan pesan "Order tidak dikenal.": order itu tidak ada di database server ini, mis. transaksi dari laptop pengembangan yang memakai akun sandbox yang sama. Aman diabaikan.

## 9. Email SMTP

Email verifikasi akun dan e-tiket (dengan lampiran PDF dan QR) dikirim lewat SMTP. Pilihan yang mudah untuk demo:

- **Gmail**: aktifkan Verifikasi 2 Langkah di akun Google, lalu buat **App Password**. Isi `SMTP_HOST=smtp.gmail.com`, `SMTP_PORT=465`, `SMTP_SECURE=true`, `SMTP_USER=<alamat Gmail>`, `SMTP_PASS=<App Password 16 huruf, tanpa spasi>`, dan `MAIL_FROM="Explore Solo <alamat Gmail yang sama>"`. Gmail membatasi jumlah email per hari, jadi cukup untuk demo, bukan untuk layanan sungguhan.
- **Layanan email transaksional** dengan paket gratis. Isi host, port, pengguna, dan kunci SMTP dari dashboard layanan itu, dan verifikasi alamat pengirim di sana.

Sebelum mengisi `.env`, pastikan server boleh membuka port SMTP keluar. Beberapa penyedia VPS memblokirnya untuk akun baru:

```bash
timeout 5 bash -c '</dev/tcp/smtp.gmail.com/465' && echo "port terbuka" || echo "port diblokir"
```

Port yang diblokir perlu ditangani lebih dulu: minta pembukaan ke penyedia VPS, atau pakai port lain yang didukung layanan SMTP Anda. Dengan port yang diblokir, setiap pengiriman email menunggu sampai 2 menit sebelum gagal. Selama itu permintaan pendaftaran dan konfirmasi pembayaran ikut tertahan, dan Nginx menjawab **504** setelah 60 detik walaupun akun atau pembayarannya sudah tercatat.

Setelah mengisi `SMTP_*`, jalankan `sudo systemctl restart explore-solo`. Uji dengan mendaftar akun baru memakai email Anda: email verifikasi harus sampai. Galat pengiriman tercatat di log sebagai `[email] gagal mengirim`.

## 10. Verifikasi akhir

- [ ] `https://<domain>` membuka aplikasi dengan gembok sertifikat yang valid.
- [ ] `http://<domain>` dialihkan ke `https://`.
- [ ] Login berhasil. Di DevTools → Application → Cookies, cookie `es.sid` bertanda **Secure** dan **HttpOnly**.
- [ ] Pengelola bisa mengunggah foto destinasi. Foto di atas 5 MB ditolak dengan pesan yang jelas.
- [ ] Pembayaran sandbox mengubah reservasi menjadi Lunas, dan notifikasinya tercatat `200` di log Nginx.
- [ ] Email verifikasi dan e-tiket sampai, bila SMTP diisi.
- [ ] Pemindai QR di halaman check-in bisa membuka kamera ponsel. Kamera hanya bisa dipakai lewat HTTPS.
- [ ] Dari komputer lain, `curl -m 5 http://<ip-server>:4000` gagal, karena port 4000 tidak terbuka.
- [ ] `sudo certbot renew --dry-run` berhasil.
- [ ] `sudo $APP_DIR/deploy/backup.sh` menghasilkan berkas cadangan (bagian 11).

## 11. Cadangan database dan foto

Data yang tidak bisa dibuat ulang ada di dua tempat:

- basis data MySQL `explore_solo`;
- folder unggahan `UPLOAD_DIR`, yaitu `/var/lib/explore-solo/uploads` di panduan ini. Bila `UPLOAD_DIR` tidak diisi, folder bawaannya `backend/uploads/`.

`deploy/backup.sh` membuat `db-<waktu>.sql.gz` (mysqldump `--single-transaction`, jadi situs tetap bisa dipakai selama pencadangan) dan `uploads-<waktu>.tar.gz` di `/var/backups/explore-solo`. Cadangan yang lebih tua dari 14 hari dihapus. Skrip berjalan sebagai root dan masuk ke MySQL lewat auth_socket, jadi tidak menyimpan kata sandi.

```bash
sudo $APP_DIR/deploy/backup.sh
```

Jadwalkan setiap hari. Cron memakai zona waktu server: pukul 19.30 UTC sama dengan 02.30 WIB. Periksa zona server dengan `timedatectl`, dan bila server memakai `Asia/Jakarta`, ganti `30 19` menjadi `30 2`.

```bash
echo "30 19 * * * root $APP_DIR/deploy/backup.sh >> /var/log/explore-solo-backup.log 2>&1" | sudo tee /etc/cron.d/explore-solo-backup
```

Cadangan di server yang sama ikut hilang bila VPS rusak, jadi salin juga secara berkala ke komputer lain. Di server:

```bash
sudo tar -czf ~/cadangan-explore-solo.tar.gz -C /var/backups explore-solo
sudo chown $USER: ~/cadangan-explore-solo.tar.gz
```

Lalu dari komputer Anda: `scp <pengguna>@<ip-server>:cadangan-explore-solo.tar.gz .`

**Memulihkan** (cobalah sekali agar yakin cadangannya bisa dipakai). Ganti `<waktu>` dengan stempel berkas cadangan:

```bash
sudo systemctl stop explore-solo
gunzip -c /var/backups/explore-solo/db-<waktu>.sql.gz | sudo mysql explore_solo
sudo tar -xzf /var/backups/explore-solo/uploads-<waktu>.tar.gz -C /var/lib/explore-solo
sudo chown -R explore-solo:explore-solo /var/lib/explore-solo/uploads
sudo systemctl start explore-solo
```

## 12. Memperbarui aplikasi

Setelah perubahan di-push ke GitHub, buat cadangan lalu jalankan skrip pembaruan sebagai pengguna SSH Anda (bukan root):

```bash
sudo $APP_DIR/deploy/backup.sh
$APP_DIR/deploy/update.sh
```

Skrip ini menjalankan `git pull --ff-only`, `npm ci` untuk backend (tanpa devDependencies) dan frontend, build React, `systemctl restart explore-solo`, lalu menunggu sampai `/api/health` menjawab. Situs tidak bisa diakses selama beberapa detik saat restart.

Konfigurasi di luar folder aplikasi tidak ikut diperbarui otomatis:

- Bila `deploy/systemd/explore-solo.service` berubah, salin ulang ke `/etc/systemd/system/`, lalu `sudo systemctl daemon-reload && sudo systemctl restart explore-solo`.
- Bila `deploy/nginx/explore-solo.conf` berubah, ulangi langkah 7b (`cp`, `sed`, `nginx -t`, `reload`).
- Bila `deploy/production.env.example` mendapat variabel baru, bandingkan dengan `.env` Anda:

  ```bash
  diff <(grep -oE '^[A-Z_]+' deploy/production.env.example | sort) <(grep -oE '^[A-Z_]+' backend/.env | sort)
  ```

**Kembali ke versi sebelumnya** bila versi baru bermasalah:

```bash
cd $APP_DIR
git log --oneline -5
git checkout <hash-versi-lama>
npm --prefix backend ci --omit=dev && npm --prefix frontend ci && npm --prefix frontend run build
sudo systemctl restart explore-solo
```

Setelah perbaikan di-push, kembali ke cabang utama dengan `git checkout main`, lalu jalankan `update.sh` lagi.

## 13. Pemecahan masalah

| Gejala | Penyebab umum | Pemeriksaan dan perbaikan |
|---|---|---|
| Nginx menjawab **502 Bad Gateway** | Layanan backend mati atau sedang restart | `systemctl status explore-solo` dan `journalctl -u explore-solo -n 50 --no-pager` |
| Log: `SESSION_SECRET wajib diisi di produksi` | `SESSION_SECRET` kosong | Ulangi perintah `sed` untuk `SESSION_SECRET` di langkah 4 |
| Log: `Access denied for user 'explore_solo'` | `DB_PASSWORD` berbeda dengan kata sandi pengguna MySQL | Ulangi blok `sudo mysql` di langkah 5 dengan `ALTER USER` sebagai ganti `CREATE USER` |
| Log: `EROFS: read-only file system` | `UPLOAD_DIR` tidak berada di `/var/lib/explore-solo` | Isi `UPLOAD_DIR=/var/lib/explore-solo/uploads` |
| Log: `/usr/bin/node: .env: not found` dan layanan gagal start | `backend/.env` tidak ada atau tidak bisa dibaca pengguna `explore-solo` | Ulangi `chgrp` dan `chmod 640` di langkah 6 |
| Log: `Gagal membuka port 127.0.0.1:4000: EADDRINUSE` | Proses lain memakai port 4000, mis. `npm start` yang lupa dihentikan | `sudo ss -ltnp \| grep :4000`, hentikan proses itu |
| Login gagal, langsung keluar lagi, atau "Sesi formulir kedaluwarsa" | Cookie sesi Secure tidak terkirim: situs dibuka lewat HTTP, atau `X-Forwarded-Proto` tidak diteruskan | Buka lewat `https://`, pastikan konfigurasi Nginx dari repo ini yang aktif |
| Unggah foto gagal dengan "Ukuran file melebihi batas" | File di atas 5 MB | Perkecil foto. Batas Nginx 6 MB (`client_max_body_size`), batas aplikasi 5 MB |
| `certbot` gagal: `Timeout during connect` atau `unauthorized` | Record A belum mengarah ke server, port 80 tertutup, atau ada record AAAA yang salah | `dig +short A $DOMAIN`, `dig +short AAAA $DOMAIN`, `sudo ufw status`, firewall panel penyedia |
| Pembayaran tetap "Menunggu pembayaran" | Notification URL salah (mis. `http://`), atau `MIDTRANS_SIGNATURE_KEY` kosong/salah (403) | Bagian 8. `sudo grep notification /var/log/nginx/access.log` |
| Email tidak sampai | Port SMTP diblokir, App Password salah, atau alamat pengirim tidak diizinkan | Bagian 9. `journalctl -u explore-solo \| grep email` |
| **504 Gateway Timeout** saat mendaftar atau setelah membayar | Server SMTP tidak bisa dijangkau, sehingga pengiriman email menunggu sampai 2 menit | Uji port SMTP (bagian 9). Sementara itu kosongkan `SMTP_HOST` dan restart layanan |
| Kamera pemindai QR tidak terbuka | Situs dibuka lewat HTTP atau izin kamera ditolak | Buka lewat `https://`, izinkan kamera di pengaturan peramban |

Perintah yang sering dipakai:

```bash
sudo systemctl restart explore-solo          # muat ulang setelah mengubah .env
journalctl -u explore-solo -f                # log aplikasi
sudo tail -f /var/log/nginx/error.log        # galat Nginx
sudo mysql explore_solo                      # konsol MySQL
```
