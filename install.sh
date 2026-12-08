#!/usr/bin/env bash
# Memasang ShopeePay detector sebagai layanan systemd di /opt/shopeepay-detector.
#
#   sudo bash install.sh
#
# Aman dijalankan ulang: .env dan data klaim yang sudah ada tidak ditimpa.
set -euo pipefail

TUJUAN=/opt/shopeepay-detector
ASAL="$(cd "$(dirname "$0")" && pwd)"

if [ "$(id -u)" -ne 0 ]; then
  echo "Jalankan dengan sudo: sudo bash install.sh" >&2
  exit 1
fi

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js belum terpasang. Pasang Node.js 18 atau lebih baru dulu." >&2
  exit 1
fi

VERSI=$(node -p 'process.versions.node.split(".")[0]')
if [ "$VERSI" -lt 18 ]; then
  echo "Node.js $VERSI terlalu lama; butuh versi 18 atau lebih baru." >&2
  exit 1
fi

mkdir -p "$TUJUAN/data"
chmod 700 "$TUJUAN/data"
install -m 644 "$ASAL/detector/server.js" "$TUJUAN/server.js"

if [ ! -f "$TUJUAN/.env" ]; then
  install -m 600 "$ASAL/detector/.env.example" "$TUJUAN/.env"
  KUNCI=$(node -e 'console.log(require("crypto").randomBytes(32).toString("hex"))')
  sed -i "s/^DETECTOR_API_KEY=.*/DETECTOR_API_KEY=$KUNCI/" "$TUJUAN/.env"
  echo ".env dibuat di $TUJUAN/.env (DETECTOR_API_KEY sudah diisi acak)."
else
  echo ".env sudah ada; tidak diubah."
fi

install -m 644 "$ASAL/detector/shopeepay-detector.service" /etc/systemd/system/shopeepay-detector.service
systemctl daemon-reload
systemctl enable shopeepay-detector >/dev/null

echo
echo "Terpasang. Langkah berikutnya:"
echo "  1. Isi SHOPEEPAY_TOKEN, SHOPEEPAY_MERCHANT_ID, SHOPEEPAY_STORE_ID di $TUJUAN/.env"
echo "     (README langkah 3 dan 4)."
echo "  2. sudo systemctl restart shopeepay-detector"
echo "  3. curl -s http://127.0.0.1:3002/health"
