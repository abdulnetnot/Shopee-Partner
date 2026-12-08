// QRIS dinamis dari QRIS statis, tanpa dependensi.
//
// QRIS adalah rangkaian TLV (tag 2 digit, panjang 2 digit, nilai). Untuk
// menjadikan QRIS statis "dinamis" bernominal:
//   - tag 01 diubah dari "11" (statis) menjadi "12" (dinamis);
//   - tag 54 (nominal) disisipkan;
//   - tag 63 (CRC16) dihitung ulang.
// Uang tetap masuk ke merchant yang sama: perutean memakai NMID dan merchant
// id di tag 26-51, yang tidak disentuh.
//
// Pemakaian dari baris perintah:
//   node lib/qris.js "<payload QRIS statis>" 150123

/** CRC16/CCITT-FALSE (poly 0x1021, awal 0xFFFF), seperti yang dipakai QRIS. */
function crc16(text) {
  let crc = 0xffff;

  for (let i = 0; i < text.length; i++) {
    crc ^= text.charCodeAt(i) << 8;

    for (let j = 0; j < 8; j++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }

  return crc.toString(16).toUpperCase().padStart(4, '0');
}

/** Memecah payload menjadi daftar { id, value } tingkat atas. */
function parse(payload) {
  const fields = [];
  let i = 0;

  while (i < payload.length) {
    const id = payload.slice(i, i + 2);
    const len = Number(payload.slice(i + 2, i + 4));

    if (!/^\d{2}$/.test(id) || !Number.isInteger(len) || i + 4 + len > payload.length) {
      throw new Error(`Payload QRIS rusak di posisi ${i}.`);
    }

    fields.push({ id, value: payload.slice(i + 4, i + 4 + len) });
    i += 4 + len;
  }

  return fields;
}

function encode(id, value) {
  return id + String(value.length).padStart(2, '0') + value;
}

/** Struktur TLV utuh dan CRC di ujungnya cocok. */
function isValid(payload) {
  const p = String(payload || '').trim();

  if (!p.startsWith('000201') || !/6304[0-9A-F]{4}$/i.test(p)) {
    return false;
  }

  try {
    parse(p);
  } catch {
    return false;
  }

  return crc16(p.slice(0, -4)) === p.slice(-4).toUpperCase();
}

/** Nama merchant (tag 59) yang akan terlihat di aplikasi pembayar. */
function merchantName(payload) {
  return parse(String(payload).trim()).find(f => f.id === '59')?.value ?? null;
}

/**
 * Membuat payload QRIS dinamis dengan nominal terkunci.
 *
 * @param {string} staticPayload  isi QRIS statis toko (berawalan 000201)
 * @param {number} amount         nominal rupiah bulat, termasuk kode unik
 */
function buildDynamic(staticPayload, amount) {
  const original = String(staticPayload || '').trim();

  if (!isValid(original)) {
    throw new Error('Payload QRIS statis tidak valid (CRC tidak cocok atau formatnya rusak).');
  }

  if (!Number.isInteger(amount) || amount <= 0) {
    throw new Error('Nominal wajib rupiah bulat lebih dari 0.');
  }

  const fields = parse(original).filter(f => f.id !== '63' && f.id !== '54');

  fields.find(f => f.id === '01').value = '12';
  fields.push({ id: '54', value: amount.toFixed(2) });
  fields.sort((a, b) => Number(a.id) - Number(b.id));

  const body = fields.map(f => encode(f.id, f.value)).join('') + '6304';

  return body + crc16(body);
}

module.exports = { crc16, parse, isValid, merchantName, buildDynamic };

if (require.main === module) {
  const [payload, nominal] = process.argv.slice(2);

  if (!payload || !nominal) {
    console.error('Pemakaian: node lib/qris.js "<payload QRIS statis>" <nominal>');
    process.exit(1);
  }

  try {
    console.log(buildDynamic(payload, Number(nominal)));
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
