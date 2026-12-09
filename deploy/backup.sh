#!/usr/bin/env bash
# Cadangan Explore Solo: database MySQL (mysqldump) dan folder unggahan foto. Lihat DEPLOY.md bagian 11.
# Jalankan sebagai root, manual atau lewat cron harian:
#   sudo /var/www/explore-solo/deploy/backup.sh
# MySQL di Ubuntu mengizinkan root masuk lewat soket tanpa kata sandi (auth_socket), jadi skrip ini tidak
# menyimpan kredensial apa pun. Variabel opsional: DB_NAME, UPLOAD_DIR, BACKUP_DIR, KEEP_DAYS.
set -euo pipefail

DB_NAME="${DB_NAME:-explore_solo}"
UPLOAD_DIR="${UPLOAD_DIR:-/var/lib/explore-solo/uploads}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/explore-solo}"
KEEP_DAYS="${KEEP_DAYS:-14}"

if [[ $EUID -ne 0 ]]; then
  echo "Jalankan sebagai root: sudo $0" >&2
  exit 1
fi

stamp="$(date +%Y%m%d-%H%M%S)"
db_file="$BACKUP_DIR/db-$stamp.sql.gz"
up_file="$BACKUP_DIR/uploads-$stamp.tar.gz"
# File sementara dihapus bila skrip berhenti di tengah, agar tidak ada cadangan setengah jadi.
trap 'rm -f -- "$db_file.tmp" "$up_file.tmp"' EXIT

umask 077
mkdir -p "$BACKUP_DIR"

# --single-transaction: salinan konsisten tanpa mengunci tabel InnoDB, jadi situs tetap bisa dipakai.
mysqldump --single-transaction --quick --routines --triggers --no-tablespaces "$DB_NAME" | gzip > "$db_file.tmp"
mv "$db_file.tmp" "$db_file"

if [[ -d "$UPLOAD_DIR" ]]; then
  tar -czf "$up_file.tmp" -C "$(dirname "$UPLOAD_DIR")" "$(basename "$UPLOAD_DIR")"
  mv "$up_file.tmp" "$up_file"
else
  echo "Folder unggahan $UPLOAD_DIR belum ada; hanya database yang dicadangkan."
fi

# Simpan KEEP_DAYS hari terakhir saja.
find "$BACKUP_DIR" -maxdepth 1 -type f \( -name 'db-*.sql.gz' -o -name 'uploads-*.tar.gz' \) \
  -mtime +"$KEEP_DAYS" -delete

echo "Cadangan selesai: $BACKUP_DIR (stempel $stamp)"
ls -lh "$BACKUP_DIR" | grep -- "$stamp"
