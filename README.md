# Shopee Partner

Menerima pembayaran QRIS ke **merchant ShopeePay Anda sendiri** dengan pelunasan
terdeteksi otomatis. Tanpa aggregator dan tanpa biaya per transaksi selain MDR
ShopeePay.

## Cara kerja

```
Aplikasi Anda ──(1) buat QR dinamis: nominal + kode unik──▶ pembeli scan & bayar
     │                                                          │
     │ (3) GET /check-payment tiap 5 detik                      ▼
     ▼                                              uang masuk ke merchant
ShopeePay detector (127.0.0.1:3002) ──(2) baca riwayat transaksi──▶ ShopeePay Partner
```

1. **Kode QR dibuat di aplikasi Anda.** `lib/qris.js` menyisipkan nominal ke
   QRIS statis toko Anda, jadi tidak ada panggilan ke ShopeePay di langkah ini.
2. **Detector membaca riwayat transaksi ShopeePay Partner.** Ia memakai token sesi
   yang sama dengan yang dipakai situs `partner.shopee.co.id`.
3. **Pembayaran dicocokkan dari nominal yang persis sama.** Karena itu setiap
   tagihan diberi **kode unik** (Rp1–999). Satu transaksi hanya bisa "diklaim"
   satu tagihan.

> ⚠️ Ini **bukan API resmi** ShopeePay. Cara ini memakai sesi portal web merchant
> Anda sendiri. Kalau ShopeePay mengubah portalnya, detector bisa berhenti
> bekerja sampai disesuaikan. Token juga **kedaluwarsa** sewaktu-waktu, misalnya
> setelah Anda login ulang atau berganti HP, dan harus diperbarui (langkah 7).
> Pakai dengan risiko Anda sendiri.

## Isi paket

| File | Fungsi |
|---|---|
| `detector/server.js` | Detector (Node.js, tanpa dependensi npm) |
| `detector/.env.example` | Contoh konfigurasi; berisi rahasia setelah diisi |
| `detector/shopeepay-detector.service` | Unit systemd |
| `install.sh` | Memasang detector ke `/opt/shopeepay-detector` |
| `tools/cek-token.js` | Menguji token dan menampilkan merchantId/storeId |
| `lib/qris.js` | Membuat QRIS dinamis dari QRIS statis |
| `contoh/contoh-pembayaran.js` | Contoh alur tagihan → QR → cek lunas |

## Syarat

- Akun **ShopeePay Partner** (merchant QRIS ShopeePay) yang sudah aktif, dan bisa
  login di `https://partner.shopee.co.id`.
- Server Linux dengan systemd, **Node.js 18+**, dan akses `sudo`.
- Komputer dengan browser Chrome/Edge, untuk mengambil token.

---

## Langkah 1: Ambil kode ke server

```bash
git clone https://github.com/abdulnetnot/Shopee-Partner.git
cd Shopee-Partner
node -v        # harus v18 atau lebih baru
```

Untuk memperbarui nanti: `git pull`, lalu jalankan `sudo bash install.sh` lagi.
`.env` dan data klaim Anda tidak ditimpa.

## Langkah 2: Pasang detector

```bash
sudo bash install.sh
```

Detector terpasang sebagai layanan `shopeepay-detector`. File `/opt/shopeepay-detector/.env`
dibuat dengan `DETECTOR_API_KEY` acak. Layanannya **belum** dijalankan, karena
token belum diisi.

## Langkah 3: Ambil token ShopeePay Partner

Lakukan di komputer:

1. Buka `https://partner.shopee.co.id`, login, lalu buka halaman **riwayat
   transaksi**.
2. Tekan **F12**, pilih tab **Network**, lalu ketik `get-transaction-list` di
   kolom filter.
3. Muat ulang halaman (**F5**). Klik baris `get-transaction-list` yang muncul.
4. Di **Headers** → **Request Headers**, salin nilai **`X-Merchant-Token`**.
   Nilainya panjang dan diawali `B:`.

> Token ini setara kunci untuk membaca transaksi toko Anda. **Jangan kirim lewat
> chat grup atau simpan di tempat umum.**

## Langkah 4: Cari merchantId dan storeId

```bash
SHOPEEPAY_TOKEN='B:...token-anda...' node tools/cek-token.js
```

Hasilnya:

```
Token BERLAKU. Transaksi 7 hari terakhir: 3

Isi .env dengan pasangan merchantId/storeId toko Anda:
  SHOPEEPAY_MERCHANT_ID=12345678
  SHOPEEPAY_STORE_ID=87654321    (3 transaksi)
```

Kalau tertulis **"Belum ada transaksi"**, bayar sekali ke QRIS toko Anda (Rp1.000
pun cukup), lalu jalankan lagi.

## Langkah 5: Isi .env dan jalankan

```bash
sudo nano /opt/shopeepay-detector/.env
```

Isi `SHOPEEPAY_TOKEN`, `SHOPEEPAY_MERCHANT_ID`, dan `SHOPEEPAY_STORE_ID`, lalu:

```bash
sudo systemctl restart shopeepay-detector
curl -s http://127.0.0.1:3002/health
```

Harus muncul `"tokenConfigured":true,"merchantConfigured":true,"storeConfigured":true`.
Log bisa dilihat dengan `journalctl -u shopeepay-detector -f`.

## Langkah 6: Ambil QRIS statis dan uji pembayaran

QRIS statis adalah **isi teks** dari kode QR toko Anda, berawalan `000201`. Simpan
gambar QRIS dari aplikasi ShopeePay Partner, lalu baca isinya:

```bash
sudo apt install zbar-tools        # sekali saja
zbarimg -q --raw qris-toko.jpg
```

Lalu uji dari awal sampai akhir:

```bash
QRIS_STATIC='000201...' \
DETECTOR_API_KEY="$(sudo grep ^DETECTOR_API_KEY= /opt/shopeepay-detector/.env | cut -d= -f2-)" \
node contoh/contoh-pembayaran.js 1000
```

Skrip mencetak nominal unik (misalnya Rp1.206) dan payload QR. Jadikan gambar QR,
misalnya dengan `qrencode -t ansiutf8 '<payload>'` (`sudo apt install qrencode`),
lalu bayar dari aplikasi bank atau e-wallet. Dalam beberapa detik sampai beberapa
menit akan muncul **`LUNAS`**.

## Langkah 7: Pasang ke aplikasi Anda

Detector hanya mendengarkan `127.0.0.1`, jadi aplikasi Anda harus berjalan di
server yang sama. **Jangan pernah** membukanya ke internet.

**Saat tagihan dibuat:**
1. Tentukan nominal akhir = nominal dasar + kode unik 1–999. Pilih kode yang
   **belum dipakai** tagihan lain yang masih menunggu dengan nominal dasar sama.
   Kalau tidak, dua tagihan bisa saling tertukar.
2. Buat QR dengan `require('./lib/qris').buildDynamic(qrisStatis, nominalAkhir)`.
3. Simpan `invoice_id`, nominal akhir, dan waktu tagihan dibuat.

**Setiap 5–15 detik, untuk tiap tagihan yang masih menunggu:**

```
GET http://127.0.0.1:3002/check-payment?invoice_id=INV-001&amount=150123&since=<unix-detik>
Header: X-Api-Key: <DETECTOR_API_KEY>
```

| Jawaban | Arti | Tindakan |
|---|---|---|
| `200 {"paid":true,"transaction":{...}}` | Lunas | Tandai tagihan lunas |
| `200 {"paid":false}` | Belum dibayar | Cek lagi nanti |
| `503 {"error":"AUTH_EXPIRED"}` | Token kedaluwarsa | **Jangan** batalkan tagihan; perbarui token |
| `502 UPSTREAM_ERROR` | ShopeePay sedang bermasalah | Cek lagi nanti |
| `409 INVOICE_AMOUNT_CONFLICT` | invoice_id sudah diklaim dengan nominal lain | Periksa data tagihan |

Hal-hal yang perlu diperhatikan:
- `since` = waktu tagihan dibuat **dikurangi 300 detik**, untuk menutupi selisih
  jam server. Pencarian dibatasi maksimal 7 hari ke belakang.
- Pemanggilan ulang untuk `invoice_id` yang sudah lunas selalu mengembalikan
  transaksi yang sama (`reusedClaim: true`), jadi aman diulang.
- `GET /claim-status?invoice_id=...` membaca klaim tanpa menghubungi ShopeePay.

## Perawatan

**Token kedaluwarsa.** Tandanya: log berisi `AUTH_EXPIRED`, dan `/health`
menampilkan `"sessionValid":false`. Untuk memperbarui:
1. Ulangi langkah 3, lalu uji dengan `tools/cek-token.js`.
2. Ganti `SHOPEEPAY_TOKEN` di `.env`.
3. Jalankan `sudo systemctl restart shopeepay-detector`.

Tagihan yang dibayar selama token mati akan terdeteksi otomatis setelah token
diperbarui, selama masih dalam 7 hari.

**Pantau** `/health` secara berkala. Kalau `sessionValid` bernilai `false`,
kirim peringatan ke diri Anda sendiri (Telegram, email, dan lain-lain).

**Cadangkan** `/opt/shopeepay-detector/data/claims.json`. File ini mencatat
transaksi mana yang sudah dipakai tagihan mana.

**Jangan bagikan** `.env`, `data/claims.json`, token, maupun gambar QRIS toko
Anda bersama paket ini.
