#!/usr/bin/env bash
# Memperbarui Explore Solo di server: kode terbaru dari Git, dependensi, build React, lalu restart layanan.
# Lihat DEPLOY.md bagian 12. Jalankan sebagai pengguna pemilik folder aplikasi (bukan root):
#   /var/www/explore-solo/deploy/update.sh
# Tabel baru di schema.sql dibuat otomatis saat backend start (src/db/migrate.js).
set -euo pipefail

cd "$(dirname "$(readlink -f "$0")")/.."
PORT="${PORT:-4000}"

if [[ $EUID -eq 0 ]]; then
  echo "Jangan jalankan sebagai root; pakai pengguna pemilik $(pwd)." >&2
  exit 1
fi

echo "==> Mengambil kode terbaru"
git pull --ff-only

echo "==> Memasang dependensi backend (tanpa devDependencies)"
npm --prefix backend ci --omit=dev --no-audit --no-fund

echo "==> Membangun frontend"
npm --prefix frontend ci --no-audit --no-fund
npm --prefix frontend run build

echo "==> Memulai ulang layanan"
sudo systemctl restart explore-solo

# Backend menjalankan migrasi dulu saat start, jadi tunggu sampai /api/health menjawab.
for _ in $(seq 1 30); do
  if curl -fsS "http://127.0.0.1:$PORT/api/health" > /dev/null 2>&1; then
    echo "Selesai: $(git log -1 --format='%h %s')"
    exit 0
  fi
  sleep 1
done

echo "Backend belum menjawab setelah 30 detik. Periksa: journalctl -u explore-solo -n 50 --no-pager" >&2
exit 1
