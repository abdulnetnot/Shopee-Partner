const http = require('http');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');

const PORT = Number(process.env.PORT || 3002);
const TOKEN = process.env.SHOPEEPAY_TOKEN || '';
const MERCHANT_ID = Number(process.env.SHOPEEPAY_MERCHANT_ID || 0);
const STORE_ID = Number(process.env.SHOPEEPAY_STORE_ID || 0);
const API_KEY = process.env.DETECTOR_API_KEY || '';

const CLAIMS_FILE =
  process.env.CLAIMS_FILE ||
  path.join(__dirname, 'data', 'claims.json');

// Keadaan sesi dari pemanggilan ShopeePay terakhir. Token yang TERISI belum
// tentu BERLAKU: tanpa ini /health melaporkan siap walau sesinya sudah mati,
// sehingga gateway tidak pernah beralih ke penyedia cadangan.
const sesi = { lastOkAt: null, authExpiredAt: null };

const SHOPEE_URL =
  'https://shopeepay.shopee.co.id/merchant/v1/partner-web/get-transaction-list';

function send(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });

  res.end(JSON.stringify(data));
}

function log(type, message, extra = {}) {
  console.log(JSON.stringify({
    time: new Date().toISOString(),
    type,
    message,
    ...extra
  }));
}

function parseAmount(value) {
  // Contoh Shopee: "2.000" = Rp2.000
  return Number(
    String(value ?? '')
      .replace(/\./g, '')
      .replace(/,/g, '.')
  );
}

function loadClaims() {
  try {
    if (!fs.existsSync(CLAIMS_FILE)) {
      return {
        byInvoice: {},
        byTransaction: {}
      };
    }

    const parsed = JSON.parse(
      fs.readFileSync(CLAIMS_FILE, 'utf8')
    );

    return {
      byInvoice: parsed.byInvoice || {},
      byTransaction: parsed.byTransaction || {}
    };
  } catch (error) {
    throw new Error(`CLAIMS_FILE_ERROR: ${error.message}`);
  }
}

function saveClaims(claims) {
  const dir = path.dirname(CLAIMS_FILE);

  fs.mkdirSync(dir, {
    recursive: true,
    mode: 0o700
  });

  const tmp = `${CLAIMS_FILE}.${process.pid}.tmp`;

  fs.writeFileSync(
    tmp,
    JSON.stringify(claims, null, 2),
    {
      mode: 0o600
    }
  );

  fs.renameSync(tmp, CLAIMS_FILE);

  try {
    fs.chmodSync(CLAIMS_FILE, 0o600);
  } catch {}
}

function safeTransaction(tx) {
  return {
    transactionId: String(tx.transactionId),
    externalTransactionId: tx.externalTransactionId
      ? String(tx.externalTransactionId)
      : null,
    amount: parseAmount(tx.amount),
    createTime: Number(tx.createTime),
    status: Number(tx.status)
  };
}

function isAuthError(status, data) {
  if (status === 401 || status === 403) {
    return true;
  }

  const text = JSON.stringify(data || {}).toLowerCase();

  return [
    'token',
    'session',
    'login',
    'auth',
    'unauthorized',
    'expired'
  ].some(keyword => text.includes(keyword));
}

async function getTransactions(startTime, endTime) {
  const body = {
    data: {
      metadata: {
        language: 'id',
        timezone: 'Asia/Jakarta',
        token: TOKEN
      },

      pageSize: 50,
      next_position: '',

      filter: {
        startTime,
        endTime,
        serviceList: [1, 3]
      },

      sorter: {
        field: 'createTime',
        order: 'descend'
      }
    }
  };

  const response = await fetch(SHOPEE_URL, {
    method: 'POST',

    headers: {
      'Content-Type': 'application/json',
      'Accept': 'application/json',
      'Origin': 'https://partner.shopee.co.id',
      'Referer': 'https://partner.shopee.co.id/',
      'X-Merchant-Language': 'id',
      'X-Merchant-Timezone': 'Asia/Jakarta',
      'X-Merchant-Token': TOKEN
    },

    body: JSON.stringify(body),

    signal: AbortSignal.timeout(15000)
  });

  let data;

  try {
    data = await response.json();
  } catch {
    data = null;
  }

  if (isAuthError(response.status, data)) {
    sesi.authExpiredAt = Date.now();
    const err = new Error('ShopeePay merchant session tidak valid atau sudah expired');
    err.code = 'AUTH_EXPIRED';
    throw err;
  }

  if (!response.ok) {
    const err = new Error(`ShopeePay HTTP ${response.status}`);
    err.code = 'UPSTREAM_ERROR';
    throw err;
  }

  if (!data || data.code !== 0) {
    const err = new Error(
      `ShopeePay API error: ${data?.msg || data?.code || 'unknown'}`
    );

    err.code = isAuthError(response.status, data)
      ? 'AUTH_EXPIRED'
      : 'UPSTREAM_ERROR';

    if (err.code === 'AUTH_EXPIRED') {
      sesi.authExpiredAt = Date.now();
    }

    throw err;
  }

  sesi.lastOkAt = Date.now();

  return Array.isArray(data.data?.list)
    ? data.data.list
    : [];
}


// Supaya proses check + claim tidak tabrakan ketika request bersamaan.
let claimQueue = Promise.resolve();

function withClaimLock(fn) {
  const run = claimQueue.then(fn, fn);

  claimQueue = run.catch(() => {});

  return run;
}

async function checkAndClaim({
  invoiceId,
  amount,
  since,
  until
}) {
  return withClaimLock(async () => {
    let claims = loadClaims();

    /*
     * IDEMPOTENCY:
     * Kalau invoice sudah pernah mendapatkan transaksi,
     * langsung kembalikan claim yang sama.
     */
    const existing = claims.byInvoice[invoiceId];

    if (existing) {
      if (Number(existing.amount) !== Number(amount)) {
        const err = new Error(
          'Invoice sudah memiliki claim dengan nominal berbeda'
        );

        err.code = 'INVOICE_AMOUNT_CONFLICT';
        throw err;
      }

      return {
        paid: true,
        claimed: true,
        reusedClaim: true,
        transaction: existing.transaction
      };
    }

    const list = await getTransactions(since, until);

    const candidates = list
      .filter(tx =>
        Number(tx.status) === 3 &&
        Number(tx.merchantId) === MERCHANT_ID &&
        Number(tx.storeId) === STORE_ID &&
        parseAmount(tx.amount) === amount &&
        Number(tx.createTime) >= since &&
        Number(tx.createTime) <= until
      )
      .sort((a, b) =>
        Number(b.createTime) - Number(a.createTime)
      );

    for (const tx of candidates) {
      const transactionId = String(tx.transactionId);

      /*
       * Transaksi yang sudah dipakai invoice lain
       * tidak boleh dipakai lagi.
       */
      if (claims.byTransaction[transactionId]) {
        continue;
      }

      const safeTx = safeTransaction(tx);

      const claim = {
        invoiceId,
        amount,
        claimedAt: Math.floor(Date.now() / 1000),
        transaction: safeTx
      };

      claims.byInvoice[invoiceId] = claim;
      claims.byTransaction[transactionId] = {
        invoiceId,
        amount,
        claimedAt: claim.claimedAt
      };

      saveClaims(claims);

      log('payment_claimed', 'ShopeePay transaction claimed', {
        invoiceId,
        amount,
        transactionId
      });

      return {
        paid: true,
        claimed: true,
        reusedClaim: false,
        transaction: safeTx
      };
    }

    return {
      paid: false,
      claimed: false
    };
  });
}


const server = http.createServer(async (req, res) => {
  const startedAt = Date.now();

  try {
    const url = new URL(
      req.url,
      `http://${req.headers.host || '127.0.0.1'}`
    );

    /*
     * HEALTH
     */
    if (url.pathname === '/health') {
      return send(res, 200, {
        success: true,
        service: 'shopeepay-detector',
        merchantConfigured: Boolean(MERCHANT_ID),
        storeConfigured: Boolean(STORE_ID),
        tokenConfigured: Boolean(TOKEN),
        // false hanya bila panggilan terakhir ke ShopeePay ditolak karena
        // sesi; null berarti belum pernah dipanggil sejak detector menyala.
        sessionValid: sesi.authExpiredAt && !(sesi.lastOkAt > sesi.authExpiredAt)
          ? false
          : (sesi.lastOkAt ? true : null),
        lastOkAt: sesi.lastOkAt,
        authExpiredAt: sesi.authExpiredAt,
        claimsFileReady: true
      });
    }


    /*
     * Semua endpoint di bawah membutuhkan API key.
     */
    const suppliedKey =
      req.headers['x-api-key'] ||
      url.searchParams.get('api_key');

    if (!API_KEY || suppliedKey !== API_KEY) {
      return send(res, 401, {
        success: false,
        error: 'unauthorized'
      });
    }


    /*
     * CHECK + CLAIM PAYMENT
     *
     * Contoh:
     * /check-payment?invoice_id=INV-001&amount=2000&since=123
     */
    if (url.pathname === '/check-payment') {
      const invoiceId = String(
        url.searchParams.get('invoice_id') || ''
      ).trim();

      const amount = Number(
        url.searchParams.get('amount')
      );

      if (
        !invoiceId ||
        invoiceId.length > 100 ||
        !/^[A-Za-z0-9._:-]+$/.test(invoiceId)
      ) {
        return send(res, 400, {
          success: false,
          error: 'invoice_id tidak valid'
        });
      }

      if (
        !Number.isInteger(amount) ||
        amount <= 0
      ) {
        return send(res, 400, {
          success: false,
          error: 'amount wajib berupa nominal rupiah integer'
        });
      }

      const now = Math.floor(Date.now() / 1000);

      const sinceRaw = Number(
        url.searchParams.get('since') ||
        now - 86400
      );

      if (
        !Number.isInteger(sinceRaw) ||
        sinceRaw <= 0 ||
        sinceRaw > now
      ) {
        return send(res, 400, {
          success: false,
          error: 'since tidak valid'
        });
      }

      /*
       * Batasi maksimal pencarian 7 hari.
       */
      const since = Math.max(
        sinceRaw,
        now - (7 * 86400)
      );

      const result = await checkAndClaim({
        invoiceId,
        amount,
        since,
        until: now
      });

      return send(res, 200, {
        success: true,
        invoiceId,
        ...result,
        tookMs: Date.now() - startedAt
      });
    }


    /*
     * Cek claim invoice tanpa request ke Shopee.
     */
    if (url.pathname === '/claim-status') {
      const invoiceId = String(
        url.searchParams.get('invoice_id') || ''
      ).trim();

      if (!invoiceId) {
        return send(res, 400, {
          success: false,
          error: 'invoice_id wajib'
        });
      }

      const claims = loadClaims();

      const claim = claims.byInvoice[invoiceId];

      return send(res, 200, {
        success: true,
        claimed: Boolean(claim),
        claim: claim || null
      });
    }


    return send(res, 404, {
      success: false,
      error: 'not found'
    });

  } catch (error) {
    const code = error.code || 'INTERNAL_ERROR';

    log('error', error.message, { code });

    if (code === 'AUTH_EXPIRED') {
      return send(res, 503, {
        success: false,
        error: 'AUTH_EXPIRED',
        message: 'ShopeePay merchant session perlu diperbarui'
      });
    }

    if (code === 'INVOICE_AMOUNT_CONFLICT') {
      return send(res, 409, {
        success: false,
        error: code,
        message: error.message
      });
    }

    if (code === 'UPSTREAM_ERROR') {
      return send(res, 502, {
        success: false,
        error: code,
        message: 'ShopeePay upstream sedang bermasalah'
      });
    }

    return send(res, 500, {
      success: false,
      error: code
    });
  }
});


server.listen(PORT, '127.0.0.1', () => {
  log(
    'startup',
    `ShopeePay detector listening on 127.0.0.1:${PORT}`
  );
});
