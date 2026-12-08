// Menguji token ShopeePay Partner dan menampilkan merchantId / storeId.
//
//   SHOPEEPAY_TOKEN='B:...' node tools/cek-token.js
//
// Hanya MEMBACA riwayat transaksi 7 hari terakhir; tidak mengubah apa pun.
// Token tidak pernah dicetak. Butuh minimal satu transaksi dalam 7 hari
// terakhir supaya merchantId dan storeId terlihat -- bila belum ada, bayar
// sekali ke QRIS toko Anda (Rp1.000 pun cukup) lalu jalankan lagi.

const URL_TRANSAKSI =
  'https://shopeepay.shopee.co.id/merchant/v1/partner-web/get-transaction-list';

async function main() {
  const token = (process.env.SHOPEEPAY_TOKEN || '').trim();

  if (!token) {
    console.error("Isi dulu: SHOPEEPAY_TOKEN='B:...' node tools/cek-token.js");
    process.exit(1);
  }

  const now = Math.floor(Date.now() / 1000);

  const res = await fetch(URL_TRANSAKSI, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Origin: 'https://partner.shopee.co.id',
      Referer: 'https://partner.shopee.co.id/',
      'X-Merchant-Language': 'id',
      'X-Merchant-Timezone': 'Asia/Jakarta',
      'X-Merchant-Token': token,
    },
    body: JSON.stringify({
      data: {
        metadata: { language: 'id', timezone: 'Asia/Jakarta', token },
        pageSize: 50,
        next_position: '',
        filter: { startTime: now - 7 * 86400, endTime: now, serviceList: [1, 3] },
        sorter: { field: 'createTime', order: 'descend' },
      },
    }),
    signal: AbortSignal.timeout(15000),
  });

  const body = await res.json().catch(() => null);

  if (!res.ok || !body || body.code !== 0) {
    console.error(`TOKEN DITOLAK: HTTP ${res.status}, kode ${body?.code ?? '-'} ${body?.msg ?? ''}`);
    console.error('Ambil token baru dari partner.shopee.co.id (README langkah 3).');
    process.exit(2);
  }

  const list = Array.isArray(body.data?.list) ? body.data.list : [];

  console.log(`Token BERLAKU. Transaksi 7 hari terakhir: ${list.length}\n`);

  if (!list.length) {
    console.log('Belum ada transaksi, jadi merchantId/storeId belum terlihat.');
    console.log('Bayar sekali ke QRIS toko (mis. Rp1.000), lalu jalankan lagi.');
    return;
  }

  const toko = new Map();

  for (const tx of list) {
    const kunci = `${tx.merchantId}/${tx.storeId}`;
    toko.set(kunci, (toko.get(kunci) || 0) + 1);
  }

  console.log('Isi .env dengan pasangan merchantId/storeId toko Anda:');

  for (const [kunci, jumlah] of toko) {
    const [merchantId, storeId] = kunci.split('/');
    console.log(`  SHOPEEPAY_MERCHANT_ID=${merchantId}`);
    console.log(`  SHOPEEPAY_STORE_ID=${storeId}    (${jumlah} transaksi)\n`);
  }

  console.log('Transaksi terbaru (status 3 = sukses):');

  for (const tx of list.slice(0, 10)) {
    const waktu = new Date((Number(tx.createTime) + 7 * 3600) * 1000)
      .toISOString().slice(0, 16).replace('T', ' ');

    console.log(`  ${waktu} WIB  Rp${tx.amount}  status ${tx.status}`);
  }
}

main().catch((e) => {
  console.error('Gagal menghubungi ShopeePay:', e.message);
  process.exit(3);
});
