// Contoh alur pembayaran lengkap dengan ShopeePay detector.
//
//   QRIS_STATIC='000201...' DETECTOR_API_KEY='...' node contoh/contoh-pembayaran.js 150000
//
// 1. Nominal dasar + kode unik (1..999) = nominal yang harus dibayar.
// 2. Payload QRIS dinamis dibuat dari QRIS statis toko.
// 3. Detector ditanya tiap 5 detik sampai pembayaran bernominal persis itu
//    ditemukan, atau 15 menit berlalu.
//
// Di aplikasi sungguhan, langkah 1-2 dijalankan saat tagihan dibuat (simpan
// invoice_id, nominal akhir, dan waktu buatnya), langkah 3 dijalankan oleh
// pekerja latar yang memeriksa semua tagihan yang masih menunggu.

const crypto = require('crypto');
const { buildDynamic, merchantName } = require('../lib/qris');

const DETECTOR_URL = process.env.DETECTOR_URL || 'http://127.0.0.1:3002';
const API_KEY = process.env.DETECTOR_API_KEY || '';
const QRIS_STATIC = process.env.QRIS_STATIC || '';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Kode unik pembeda tagihan.
 *
 * PENTING: detector mencocokkan pembayaran HANYA dari nominalnya. Dua tagihan
 * terbuka dengan nominal akhir sama akan saling tertukar. Di aplikasi
 * sungguhan, pilih kode yang belum dipakai tagihan lain yang masih menunggu
 * dengan nominal dasar yang sama -- jangan acak murni seperti contoh ini.
 */
function kodeUnik() {
  return crypto.randomInt(1, 1000);
}

async function cekPembayaran(invoiceId, amount, since) {
  const url =
    `${DETECTOR_URL}/check-payment?invoice_id=${encodeURIComponent(invoiceId)}` +
    `&amount=${amount}&since=${since}`;

  const res = await fetch(url, {
    headers: { 'X-Api-Key': API_KEY },
    signal: AbortSignal.timeout(20000),
  });

  const body = await res.json().catch(() => null);

  // Sesi ShopeePay kedaluwarsa: tagihan JANGAN dianggap gagal -- uangnya
  // mungkin sudah masuk. Perbarui token, lalu pengecekan berikutnya menyusul.
  if (res.status === 503 && body?.error === 'AUTH_EXPIRED') {
    return { paid: false, peringatan: 'Sesi ShopeePay kedaluwarsa: perbarui token (README langkah 7).' };
  }

  if (!res.ok || body?.success !== true) {
    return { paid: false, peringatan: `Detector menjawab ${res.status}: ${body?.error ?? 'tanpa keterangan'}` };
  }

  return body;
}

async function main() {
  const dasar = Number(process.argv[2]);

  if (!QRIS_STATIC || !API_KEY || !Number.isInteger(dasar) || dasar <= 0) {
    console.error("Pemakaian: QRIS_STATIC='000201...' DETECTOR_API_KEY='...' node contoh/contoh-pembayaran.js <nominal>");
    process.exit(1);
  }

  const invoiceId = `INV-${Date.now()}`;
  const total = dasar + kodeUnik();
  const payload = buildDynamic(QRIS_STATIC, total);

  // "since" sedikit dimundurkan: jam server Anda dan jam ShopeePay tidak
  // dijamin sama persis.
  const since = Math.floor(Date.now() / 1000) - 300;

  console.log(`Tagihan  : ${invoiceId}`);
  console.log(`Merchant : ${merchantName(payload)}`);
  console.log(`Bayar    : Rp${total.toLocaleString('id-ID')} (persis, termasuk kode unik)\n`);
  console.log('Payload QRIS dinamis (jadikan gambar QR, mis. `qrencode -t ansiutf8 "<payload>"`):');
  console.log(payload + '\n');

  const batas = Date.now() + 15 * 60 * 1000;

  while (Date.now() < batas) {
    const hasil = await cekPembayaran(invoiceId, total, since);

    if (hasil.paid) {
      console.log(`LUNAS. ID transaksi ShopeePay: ${hasil.transaction?.transactionId}`);
      return;
    }

    if (hasil.peringatan) {
      console.log(hasil.peringatan);
    } else {
      process.stdout.write('.');
    }

    await sleep(5000);
  }

  console.log('\nBelum terbayar setelah 15 menit.');
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
