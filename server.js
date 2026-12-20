const express = require("express");
const cors = require("cors");
const axios = require("axios");
const crypto = require("crypto");
const { createClient } = require("@supabase/supabase-js");
const StellarSdk = require("stellar-sdk");

const createTestnetLiquidityPaymentRouter =
  require("./testnet-liquidity-payment-router");

const createTestnetStakingRouter =
  require("./testnet-staking-router");

const createTestnetGlobalTransactionControlRouter =
  require("./testnet-global-transaction-control-router");

const createTestnetOutflowFeeRouter =
  require("./testnet-outflow-fee-router");

// ALBUKHR TREASURY — Testnet read-only wallet monitoring.
const createTestnetTreasuryMonitorRouter =
  require("./testnet-treasury-monitor-router");

const app = express();

const PORT = Number(process.env.PORT || 8080);

const TESTNET_ORIGIN =
  process.env.TESTNET_ORIGIN ||
  "https://test.albukhr.com";

const SUPABASE_URL =
  process.env.SUPABASE_URL;

const SUPABASE_SERVICE_ROLE_KEY =
  process.env.SUPABASE_SERVICE_ROLE_KEY;

const PI_API_KEY =
  process.env.PI_API_KEY;

const WALLET_PRIVATE_SEED =
  process.env.WALLET_PRIVATE_SEED;

const TESTNET_ADMIN_API_KEY =
  process.env.TESTNET_ADMIN_API_KEY;

const TESTNET_WITHDRAWAL_RECONCILE_LIMIT = Math.min(
  200,
  Math.max(
    20,
    Number(
      process.env.TESTNET_WITHDRAWAL_RECONCILE_LIMIT || 100
    )
  )
);

if (
  !SUPABASE_URL ||
  !SUPABASE_SERVICE_ROLE_KEY
) {
  throw new Error(
    "SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required."
  );
}

const supabase = createClient(
  SUPABASE_URL,
  SUPABASE_SERVICE_ROLE_KEY,
  {
    auth: {
      autoRefreshToken: false,
      persistSession: false
    }
  }
);

const server =
  new StellarSdk.Horizon.Server(
    process.env.PI_HORIZON_URL ||
      "https://api.testnet.minepi.com"
  );

// Validate the Testnet payout keypair once at process startup.
let TESTNET_PAYOUT_WALLET_CONFIGURED = false;

const CONFIGURED_TESTNET_APP_WALLET = String(
  process.env.PI_TESTNET_APP_WALLET || ""
).trim();

if (WALLET_PRIVATE_SEED && CONFIGURED_TESTNET_APP_WALLET) {
  try {
    const payoutKeypair = StellarSdk.Keypair.fromSecret(
      WALLET_PRIVATE_SEED
    );

    TESTNET_PAYOUT_WALLET_CONFIGURED =
      payoutKeypair.publicKey() === CONFIGURED_TESTNET_APP_WALLET;
  } catch (_) {
    // Keep readiness false if the keypair is invalid.
  }
}

app.disable("x-powered-by");

/* ============================================================
   CORS
   ============================================================ */

app.use(
  cors({
    origin(origin, callback) {
      if (
        !origin ||
        origin === TESTNET_ORIGIN
      ) {
        return callback(null, true);
      }

      return callback(
        new Error("CORS_ORIGIN_NOT_ALLOWED")
      );
    },

    methods: [
      "GET",
      "POST",
      "OPTIONS"
    ],

    allowedHeaders: [
  "Authorization",
  "Content-Type",
  "X-Admin-Key",
  "X-Testnet-Session",
  "X-Testnet-Admin-Session"
],

    credentials: false
  })
);

/* ============================================================
   BODY PARSER
   ============================================================ */

app.use(
  express.json({
    limit: "100kb"
  })
);

/* ============================================================
   TESTNET LIQUIDITY PAYMENT ROUTER
   ------------------------------------------------------------
   This is an additive module.

   Existing:
   - withdrawals
   - investor data
   - admin routes
   - Pi payment admin routes
   - Stellar payout routes

   remain unchanged.
   ============================================================ */


app.use(
  "/liquidity-payment",
  createTestnetLiquidityPaymentRouter({
    supabase,
    axios,
    piApiKey: PI_API_KEY,
    piTestnetAppWallet: process.env.PI_TESTNET_APP_WALLET || ""
  })
);

/* Testnet-only staking and Pi payment verification. */
app.use(
  "/staking",
  createTestnetStakingRouter({
    supabase,
    axios,
    piApiKey: PI_API_KEY,
    piTestnetAppWallet:
      process.env.PI_TESTNET_APP_WALLET || ""
  })
);

/* Testnet-only Super Admin global transaction controls. */
app.use(
  "/staking",
  createTestnetGlobalTransactionControlRouter({
    supabase,
    piApiKey: PI_API_KEY,
    piTestnetAppWallet: process.env.PI_TESTNET_APP_WALLET || "",
    payoutWalletConfigured: TESTNET_PAYOUT_WALLET_CONFIGURED
  })
);

/* Testnet-only Global Treasury outflow fee flow. */
app.use(
  "/outflow-fee",
  createTestnetOutflowFeeRouter({
    supabase,
    axios,
    piApiKey: PI_API_KEY,
    piTestnetAppWallet:
      process.env.PI_TESTNET_APP_WALLET || "",
    submitTestnetWithdrawalPayout,
    markWithdrawalCompleted,
    findTestnetWithdrawalPayoutByMemo,
    markOwnerWithdrawalCompleted,
  })
);

/* ============================================================
   ALBUKHR TREASURY
   ------------------------------------------------------------
   TESTNET ONLY.
   Read-only wallet balance and transaction monitoring.
   No payments, transfers, wallet signing or database writes.
   ============================================================ */

app.use(
  "/admin/treasury",
  createTestnetTreasuryMonitorRouter({
    supabase,
    horizonServer: server,
    treasuryWallet: CONFIGURED_TESTNET_APP_WALLET
  })
);

/* ============================================================
   UTILITIES
   ============================================================ */

function clean(value) {
  return String(
    value == null ? "" : value
  ).trim();
}

function jsonError(
  res,
  status,
  code,
  message
) {
  return res.status(status).json({
    success: false,
    error: code,
    message
  });
}

function sha256Hex(value) {
  return crypto
    .createHash("sha256")
    .update(value, "utf8")
    .digest("hex");
}

function bearer(req) {
  const value =
    clean(req.get("authorization"));

  return /^Bearer\s+/i.test(value)
    ? value
        .replace(/^Bearer\s+/i, "")
        .trim()
    : "";
}

/* ============================================================
   ADMIN AUTH
   ============================================================ */

function requireAdmin(
  req,
  res,
  next
) {
  const supplied =
    clean(req.get("x-admin-key"));

  if (
    !TESTNET_ADMIN_API_KEY ||
    !supplied ||
    supplied !== TESTNET_ADMIN_API_KEY
  ) {
    return jsonError(
      res,
      401,
      "ADMIN_AUTH_REQUIRED",
      "Administrator authorization is required."
    );
  }

  return next();
}

/* ============================================================
   TESTNET SESSION
   ============================================================ */

async function getTestnetSession(req) {
  const token = bearer(req);

  if (!token) {
    return {
      error: "UNAUTHENTICATED"
    };
  }

  const sessionHash =
    sha256Hex(token);

  const {
    data,
    error
  } = await supabase
    .from("testnet_sessions")
    .select(
      "pi_uid,username,wallet_address,network,expires_at,revoked_at"
    )
    .eq(
      "session_hash",
      sessionHash
    )
    .eq(
      "network",
      "testnet"
    )
    .maybeSingle();

  if (error) {
    console.error(
      "[AUTH] session lookup failed:",
      error.message
    );

    return {
      error: "SESSION_LOOKUP_FAILED"
    };
  }

  if (!data) {
    return {
      error: "SESSION_INVALID"
    };
  }

  if (data.revoked_at) {
    return {
      error: "SESSION_REVOKED"
    };
  }

  if (
    !data.expires_at ||
    new Date(data.expires_at).getTime() <=
      Date.now()
  ) {
    return {
      error: "SESSION_EXPIRED"
    };
  }

  return {
    session: data
  };
}

async function requireSession(
  req,
  res,
  next
) {
  const result =
    await getTestnetSession(req);

  if (!result.session) {
    return jsonError(
      res,
      401,
      result.error ||
        "UNAUTHENTICATED",
      "A valid Testnet session is required."
    );
  }

  req.testnetSession =
    result.session;

  return next();
}

/* ============================================================
   PI CONFIGURATION
   ============================================================ */

function assertPiConfig() {
  if (!PI_API_KEY) {
    throw new Error(
      "PI_API_KEY is not configured."
    );
  }
}

function piHeaders() {
  assertPiConfig();

  return {
    Authorization:
      `Key ${PI_API_KEY}`
  };
}

function piApiError(error) {
  return (
    error?.response?.data ||
    error?.message ||
    "Pi API request failed."
  );
}

/* ============================================================
   NUMERIC UTILITY
   ============================================================ */

function numeric(value) {
  const n = Number(value);

  return Number.isFinite(n)
    ? n
    : null;
}

/* ============================================================
   WITHDRAWAL MEMO
   ============================================================ */

/*
 * A withdrawal ID maps to one deterministic
 * 28-byte Stellar text memo.
 *
 * This lets reconciliation detect a payout
 * that reached Pi Testnet even when the
 * database update was interrupted afterwards.
 */

function withdrawalMemo(
  requestId
) {
  return (
    "ALB-" +
    sha256Hex(requestId).slice(
      0,
      24
    )
  );
}

/* ============================================================
   PAYOUT WALLET
   ============================================================ */

function payoutWalletKeypair() {
  if (!WALLET_PRIVATE_SEED) {
    throw new Error("WALLET_NOT_CONFIGURED");
  }

  const configuredPublicKey = clean(
    CONFIGURED_TESTNET_APP_WALLET
  );

  // Fail closed unless the configured wallet is a valid Stellar G-address.
  if (!/^G[A-Z2-7]{55}$/.test(configuredPublicKey)) {
    throw new Error("TESTNET_PAYOUT_WALLET_NOT_CONFIGURED");
  }

  let keypair;

  try {
    keypair = StellarSdk.Keypair.fromSecret(
      WALLET_PRIVATE_SEED
    );
  } catch (_) {
    // Never expose the private seed or the SDK's raw secret-related error.
    throw new Error("WALLET_PRIVATE_SEED_INVALID");
  }

  const derivedPublicKey = clean(
    keypair.publicKey()
  );

  // Require both the startup readiness check and a fresh exact key match.
  if (
    TESTNET_PAYOUT_WALLET_CONFIGURED !== true ||
    derivedPublicKey !== configuredPublicKey
  ) {
    throw new Error("TESTNET_PAYOUT_WALLET_MISMATCH");
  }

  return keypair;
}

/* ============================================================
   WITHDRAWAL DATABASE
   ============================================================ */

async function getWithdrawal(
  requestId
) {
  const {
    data,
    error
  } = await supabase
    .from("withdrawal_requests")
    .select("*")
    .eq("id", requestId)
    .eq("network", "testnet")
    .maybeSingle();

  if (error) {
    throw new Error(
      `WITHDRAW_READ_FAILED:${error.message}`
    );
  }

  return data || null;
}

/* ============================================================
   FIND TESTNET PAYOUT
   ============================================================ */

async function findTestnetPayoutByMemo(
  sourcePublicKey,
  memoText,
  expectedPayout
) {
  const expectedWallet = clean(
    expectedPayout && expectedPayout.wallet_address
  );

  const expectedAmount = numeric(
    expectedPayout && expectedPayout.amount
  );

  if (
    !clean(sourcePublicKey) ||
    !clean(memoText) ||
    !expectedWallet ||
    expectedAmount === null ||
    expectedAmount <= 0
  ) {
    throw new Error("TESTNET_PAYOUT_EXPECTED_DETAILS_REQUIRED");
  }

  // Bounded pagination: at most 5 transaction pages.
  const MAX_TRANSACTION_PAGES = 5;

  // Bounded pagination for operations belonging to one transaction.
  const OPERATION_PAGE_LIMIT = 200;
  const MAX_OPERATION_PAGES = 5;

  let transactionPage;

  try {
    transactionPage = await server
      .transactions()
      .forAccount(sourcePublicKey)
      .order("desc")
      .limit(TESTNET_WITHDRAWAL_RECONCILE_LIMIT)
      .call();
  } catch (error) {
    const lookupError = new Error(
      "TESTNET_PAYOUT_TRANSACTION_LOOKUP_FAILED"
    );
    lookupError.status = 503;
    throw lookupError;
  }

  let memoMatchCouldNotBeVerified = false;

  for (
    let transactionPageIndex = 0;
    transactionPageIndex < MAX_TRANSACTION_PAGES;
    transactionPageIndex += 1
  ) {
    const transactions = transactionPage.records || [];

    for (const tx of transactions) {
      if (clean(tx.memo) !== memoText) {
        continue;
      }

      if (tx.memo_type !== "text") {
        memoMatchCouldNotBeVerified = true;
        continue;
      }

      // A failed transaction is not a completed payout.
      if (tx.successful !== true) {
        continue;
      }

      // The source must be the Testnet app payout wallet.
      if (
        clean(tx.source_account) !==
        clean(sourcePublicKey)
      ) {
        memoMatchCouldNotBeVerified = true;
        continue;
      }

      let operationPage;

      try {
        operationPage = await server
          .operations()
          .forTransaction(tx.hash)
          .limit(OPERATION_PAGE_LIMIT)
          .call();
      } catch (error) {
        const lookupError = new Error(
          "TESTNET_PAYOUT_OPERATION_LOOKUP_FAILED"
        );
        lookupError.status = 503;
        throw lookupError;
      }

      let validPaymentOperation = false;

      for (
        let operationPageIndex = 0;
        operationPageIndex < MAX_OPERATION_PAGES;
        operationPageIndex += 1
      ) {
        const operations = operationPage.records || [];

        for (const operation of operations) {
          const operationAmount = numeric(operation.amount);

          const matchesExpectedPayment = (
            operation.type === "payment" &&
            operation.transaction_successful === true &&
            operation.asset_type === "native" &&
            clean(operation.from) === clean(sourcePublicKey) &&
            clean(operation.to) === expectedWallet &&
            operationAmount !== null &&
            operationAmount.toFixed(7) ===
              expectedAmount.toFixed(7)
          );

          if (matchesExpectedPayment) {
            validPaymentOperation = true;
            break;
          }
        }

        if (validPaymentOperation) {
          break;
        }

        // All operation pages have been scanned.
        if (operationPageIndex === MAX_OPERATION_PAGES - 1) {
          let probePage;

          try {
            probePage = await operationPage.next();
          } catch (error) {
            const lookupError = new Error(
              "TESTNET_PAYOUT_OPERATION_LOOKUP_FAILED"
            );
            lookupError.status = 503;
            throw lookupError;
          }

          if ((probePage.records || []).length > 0) {
            throw Object.assign(
              new Error(
                "TESTNET_PAYOUT_RECONCILE_SCAN_INCOMPLETE"
              ),
              { status: 503 }
            );
          }

          break;
        }

        if (typeof operationPage.next !== "function") {
          break;
        }

        try {
          operationPage = await operationPage.next();
        } catch (error) {
          const lookupError = new Error(
            "TESTNET_PAYOUT_OPERATION_LOOKUP_FAILED"
          );
          lookupError.status = 503;
          throw lookupError;
        }

        if ((operationPage.records || []).length === 0) {
          break;
        }
      }

      if (validPaymentOperation) {
        return tx;
      }

      // A transaction uses the memo but does not match the expected payout.
      // Never treat it as settled or automatically send another payment.
      memoMatchCouldNotBeVerified = true;
    }

    // Empty page means Horizon has no further transaction records.
    if (transactions.length === 0) {
      break;
    }

    // At the configured page limit, probe one more page.
    // If records exist, the scan is incomplete and must fail closed.
    if (
      transactionPageIndex ===
      MAX_TRANSACTION_PAGES - 1
    ) {
      let probePage;

      try {
        probePage = await transactionPage.next();
      } catch (error) {
        const lookupError = new Error(
          "TESTNET_PAYOUT_TRANSACTION_LOOKUP_FAILED"
        );
        lookupError.status = 503;
        throw lookupError;
      }

      if ((probePage.records || []).length > 0) {
        throw Object.assign(
          new Error(
            "TESTNET_PAYOUT_RECONCILE_SCAN_INCOMPLETE"
          ),
          { status: 503 }
        );
      }

      break;
    }

    if (typeof transactionPage.next !== "function") {
      break;
    }

    try {
      transactionPage = await transactionPage.next();
    } catch (error) {
      const lookupError = new Error(
        "TESTNET_PAYOUT_TRANSACTION_LOOKUP_FAILED"
      );
      lookupError.status = 503;
      throw lookupError;
    }

    if ((transactionPage.records || []).length === 0) {
      break;
    }
  }

  if (memoMatchCouldNotBeVerified) {
    throw new Error("TESTNET_PAYOUT_MEMO_MATCH_INVALID");
  }

  return null;
}

/*
 * VERIFY A NEWLY SUBMITTED TESTNET PAYOUT
 *
 * A successful submitTransaction response alone is not enough to settle
 * a withdrawal. Re-read the transaction and its payment operation from
 * Pi Testnet Horizon, and require the exact submitted TXID to match.
 *
 * If Horizon indexing is delayed, retry lookup only. Never resubmit.
 */
async function verifySubmittedTestnetPayout(
  sourcePublicKey,
  memoText,
  expectedPayout,
  submittedTxid
) {
  const expectedTxid = clean(submittedTxid).toLowerCase();

  if (!/^[a-f0-9]{64}$/.test(expectedTxid)) {
    throw new Error("TESTNET_PAYOUT_SUBMITTED_TXID_INVALID");
  }

  if (!clean(sourcePublicKey) || !clean(memoText)) {
    throw new Error("TESTNET_PAYOUT_EXPECTED_DETAILS_REQUIRED");
  }

  // Bounded retries for Horizon indexing delay: 6 lookups, 6.75 seconds max.
  // Only a "not found yet" result is retried. Lookup errors fail closed.
  const retryDelaysMs = [250, 500, 1000, 2000, 3000];

  for (
    let attempt = 0;
    attempt <= retryDelaysMs.length;
    attempt += 1
  ) {
    const verifiedPayout = await findTestnetPayoutByMemo(
      sourcePublicKey,
      memoText,
      expectedPayout
    );

    if (verifiedPayout) {
      const verifiedTxid = clean(
        verifiedPayout.hash
      ).toLowerCase();

      if (!/^[a-f0-9]{64}$/.test(verifiedTxid)) {
        throw new Error("TESTNET_PAYOUT_VERIFIED_TXID_INVALID");
      }

      if (verifiedTxid !== expectedTxid) {
        throw new Error("TESTNET_PAYOUT_TXID_MISMATCH");
      }

      return verifiedPayout;
    }

    if (attempt < retryDelaysMs.length) {
      await new Promise((resolve) => {
        setTimeout(resolve, retryDelaysMs[attempt]);
      });
    }
  }

  // Do not settle. The payout outcome remains uncertain until reconciliation.
  const verificationError = new Error(
    "TESTNET_PAYOUT_NOT_VERIFIED_AFTER_SUBMISSION"
  );

  verificationError.status = 503;

  throw verificationError;
}

async function findTestnetWithdrawalPayoutByMemo(requestId) {
  if (!clean(requestId)) {
    throw new Error("REQUEST_ID_REQUIRED");
  }

  const { data: requestRow, error } = await supabase
    .from("project_owner_withdrawals")
    .select("id,network,wallet_address,requested_amount")
    .eq("id", requestId)
    .eq("network", "testnet")
    .maybeSingle();

  if (error) {
    throw new Error("OWNER_WITHDRAWAL_READ_FAILED");
  }

  if (!requestRow) {
    throw new Error("OWNER_WITHDRAWAL_NOT_FOUND");
  }

  const expectedAmount = numeric(requestRow.requested_amount);

  const sourcePublicKey = payoutWalletKeypair().publicKey();
  const memoText = withdrawalMemo(requestId);

  const existing = await findTestnetPayoutByMemo(
    sourcePublicKey,
    memoText,
    {
      wallet_address: requestRow.wallet_address,
      amount: expectedAmount,
    }
  );

  if (!existing) {
    return null;
  }

  return {
    txid: existing.hash,
    memo: memoText,
    reconciled: true,
  };
}

/* ============================================================
   MARK WITHDRAWAL COMPLETED
   ------------------------------------------------------------
   Uses the existing database RPC to settle the withdrawal
   and update its ledger atomically.

   TESTNET ONLY.
   ============================================================ */

async function markWithdrawalCompleted(
  requestId,
  txid
) {
  const cleanRequestId = clean(requestId);
  const submittedTxid = clean(txid).toLowerCase();

  if (!cleanRequestId || !submittedTxid) {
    throw new Error(
      "PAYOUT_RECORDED_FAILED:Missing request ID or transaction ID."
    );
  }

  if (!/^[a-f0-9]{64}$/.test(submittedTxid)) {
    throw new Error("TESTNET_WITHDRAWAL_TXID_INVALID");
  }

  // Read the authoritative Testnet withdrawal first.
  const withdrawal = await getWithdrawal(cleanRequestId);

  if (!withdrawal) {
    throw new Error("WITHDRAWAL_NOT_FOUND");
  }

  if (clean(withdrawal.network) !== "testnet") {
    throw new Error("WITHDRAWAL_NETWORK_INVALID");
  }

  if (
    !["approved", "processing", "completed"].includes(
      clean(withdrawal.status)
    )
  ) {
    throw new Error("WITHDRAWAL_NOT_READY_FOR_COMPLETION");
  }

  const expectedAmount = numeric(
    withdrawal.net_amount ?? withdrawal.requested_amount
  );

  if (
    !clean(withdrawal.wallet_address) ||
    expectedAmount === null ||
    expectedAmount <= 0
  ) {
    throw new Error(
      "TESTNET_WITHDRAWAL_EXPECTED_DETAILS_INVALID"
    );
  }

  // Independently verify the payout against Pi Testnet Horizon.
  const sourcePublicKey = payoutWalletKeypair().publicKey();
  const memoText = withdrawalMemo(cleanRequestId);

  const verifiedPayout = await findTestnetPayoutByMemo(
    sourcePublicKey,
    memoText,
    {
      wallet_address: withdrawal.wallet_address,
      amount: expectedAmount,
    }
  );

  if (!verifiedPayout) {
    throw new Error(
      "TESTNET_WITHDRAWAL_PAYOUT_NOT_VERIFIED_ON_TESTNET"
    );
  }

  const verifiedTxid = clean(
    verifiedPayout.hash
  ).toLowerCase();

  if (!/^[a-f0-9]{64}$/.test(verifiedTxid)) {
    throw new Error(
      "TESTNET_WITHDRAWAL_VERIFIED_TXID_INVALID"
    );
  }

  if (verifiedTxid !== submittedTxid) {
    throw new Error(
      "TESTNET_WITHDRAWAL_TXID_MISMATCH"
    );
  }

  // Do not permit a completed row to be associated with another TXID.
  if (
    clean(withdrawal.status) === "completed" &&
    clean(withdrawal.txid) &&
    clean(withdrawal.txid).toLowerCase() !== verifiedTxid
  ) {
    throw new Error(
      "TESTNET_WITHDRAWAL_ALREADY_COMPLETED_TXID_MISMATCH"
    );
  }

  // The settlement RPC is reached only after Horizon verification.
  const settlement = await supabase.rpc(
    "complete_testnet_withdrawal_and_ledger",
    {
      p_request_id: cleanRequestId,
      p_txid: verifiedTxid
    }
  );

  if (settlement.error) {
    throw new Error(
      `PAYOUT_RECORDED_FAILED:${settlement.error.message}`
    );
  }

  const result = Array.isArray(settlement.data)
    ? settlement.data[0]
    : settlement.data;

  if (!result) {
    throw new Error(
      "PAYOUT_RECORDED_FAILED:Database settlement returned no result."
    );
  }

  return result;
}

async function markOwnerWithdrawalCompleted(requestId, txid) {
  if (!clean(requestId) || !clean(txid)) {
    throw new Error(
      "OWNER_PAYOUT_RECORDED_FAILED:Missing request ID or transaction ID."
    );
  }

  // Sake karanta ainihin withdrawal daga Testnet database.
  const { data: withdrawal, error: readError } = await supabase
    .from("project_owner_withdrawals")
    .select("id,network,wallet_address,requested_amount,status,txid")
    .eq("id", requestId)
    .eq("network", "testnet")
    .maybeSingle();

  if (readError) {
    throw new Error("OWNER_WITHDRAWAL_READ_FAILED");
  }

  if (!withdrawal) {
    throw new Error("OWNER_WITHDRAWAL_NOT_FOUND");
  }

  if (
    !["processing", "completed"].includes(
      clean(withdrawal.status)
    )
  ) {
    throw new Error("OWNER_WITHDRAWAL_NOT_PROCESSING");
  }

  const expectedAmount = numeric(withdrawal.requested_amount);

  if (
    !clean(withdrawal.wallet_address) ||
    expectedAmount === null ||
    expectedAmount <= 0
  ) {
    throw new Error("OWNER_PAYOUT_EXPECTED_DETAILS_INVALID");
  }

  // Tabbatar da ainihin payout a Pi Testnet Horizon.
  const sourcePublicKey = payoutWalletKeypair().publicKey();
  const memoText = withdrawalMemo(requestId);

  const verifiedPayout = await findTestnetPayoutByMemo(
    sourcePublicKey,
    memoText,
    {
      wallet_address: withdrawal.wallet_address,
      amount: expectedAmount,
    }
  );

  if (!verifiedPayout) {
    throw new Error("OWNER_PAYOUT_NOT_VERIFIED_ON_TESTNET");
  }

  // txid da za a rubuta dole dole ne ya zama daidai da na Horizon.
  if (clean(verifiedPayout.hash) !== clean(txid)) {
    throw new Error("OWNER_PAYOUT_TXID_MISMATCH");
  }

  // Idan an riga an kammala, tabbatar da txid ɗin da aka adana.
  if (clean(withdrawal.status) === "completed") {
    if (clean(withdrawal.txid) !== clean(txid)) {
      throw new Error(
        "OWNER_WITHDRAWAL_ALREADY_COMPLETED_TXID_MISMATCH"
      );
    }

    return withdrawal;
  }

  // Wannan RPC zai gudana ne bayan an tabbatar da ainihin payout.
  const settlement = await supabase.rpc(
    "complete_testnet_project_owner_withdrawal",
    {
      p_withdrawal_id: requestId,
      p_txid: txid,
      p_reviewed_by: null,
    }
  );

  if (settlement.error) {
    throw new Error(
      `OWNER_PAYOUT_RECORDED_FAILED:${settlement.error.message}`
    );
  }

  const result = Array.isArray(settlement.data)
    ? settlement.data[0]
    : settlement.data;

  if (!result) {
    throw new Error(
      "OWNER_PAYOUT_RECORDED_FAILED:Database settlement returned no result."
    );
  }

  return result;
}


/* ============================================================
   SUBMIT TESTNET WITHDRAWAL PAYOUT
   ============================================================ */

async function submitTestnetWithdrawalPayout(
  requestRow
) {
  if (!requestRow) {
    throw new Error(
      "REQUEST_NOT_FOUND"
    );
  }

  if (
    !clean(requestRow.wallet_address)
  ) {
    throw new Error(
      "MISSING_WALLET"
    );
  }

  const amount =
    numeric(
      requestRow.net_amount ??
        requestRow.requested_amount
    );

  if (
    amount === null ||
    amount <= 0
  ) {
    throw new Error(
      "INVALID_AMOUNT"
    );
  }

  const sourceKeypair =
    payoutWalletKeypair();

  const sourcePublicKey =
    sourceKeypair.publicKey();

  const memoText =
    withdrawalMemo(
      requestRow.id
    );

  const existing = await findTestnetPayoutByMemo(
  sourcePublicKey,
  memoText,
  {
    wallet_address: requestRow.wallet_address,
    amount,
  }
);

  if (existing) {
    return {
      txid: existing.hash,
      reconciled: true,
      memo: memoText
    };
  }

  const sourceAccount =
    await server.loadAccount(
      sourcePublicKey
    );

  const baseFee =
    await server.fetchBaseFee();

  const transaction =
    new StellarSdk.TransactionBuilder(
      sourceAccount,
      {
        fee: baseFee.toString(),
        networkPassphrase:
          "Pi Testnet"
      }
    )
      .addOperation(
        StellarSdk.Operation.payment({
          destination:
            requestRow.wallet_address,

          asset:
            StellarSdk.Asset.native(),

          amount:
            amount.toFixed(7)
        })
      )
      .addMemo(
        StellarSdk.Memo.text(
          memoText
        )
      )
      .setTimeout(180)
      .build();

  transaction.sign(
    sourceKeypair
  );

  
  const result = await server.submitTransaction(
    transaction
  );

  const submittedTxid = clean(
    result && result.hash
  );

  if (!/^[a-f0-9]{64}$/i.test(submittedTxid)) {
    throw new Error("TESTNET_PAYOUT_SUBMITTED_TXID_INVALID");
  }

  // Do not return a payout TXID until Horizon verifies the exact transfer.
  const verifiedPayout = await verifySubmittedTestnetPayout(
    sourcePublicKey,
    memoText,
    {
      wallet_address: requestRow.wallet_address,
      amount,
    },
    submittedTxid
  );

  return {
    txid: clean(verifiedPayout.hash).toLowerCase(),
    reconciled: false,
    memo: memoText
  };
  }

/* ============================================================
   CREATE + CLAIM WITHDRAWAL
   ============================================================ */

async function createAndClaimWithdrawal({
  piUid,
  stakeId,
  withdrawalType,
  requestedAmount,
  walletAddress
}) {
  const create =
    await supabase.rpc(
      "create_testnet_withdrawal",
      {
        p_pi_uid: piUid,
        p_stake_id: stakeId,
        p_withdrawal_type:
          withdrawalType,
        p_requested_amount:
          requestedAmount,
        p_wallet_address:
          walletAddress
      }
    );

  if (create.error) {
    console.error(
      "[WITHDRAW CREATE]",
      create.error.message
    );

    throw new Error(
      `WITHDRAW_CREATE_FAILED:${create.error.message}`
    );
  }

  const created =
    Array.isArray(create.data)
      ? create.data[0]
      : create.data;

  if (!created?.id) {
    throw new Error(
      "WITHDRAW_CREATE_FAILED:No withdrawal request was returned."
    );
  }

  const claim =
    await supabase.rpc(
      "claim_testnet_withdrawal",
      {
        p_request_id:
          created.id,

        p_pi_uid:
          piUid
      }
    );

  if (claim.error) {
    console.error(
      "[WITHDRAW CLAIM]",
      claim.error.message
    );

    return {
      request: created,
      claimed: false,
      claimError:
        claim.error.message
    };
  }

  const claimed =
    Array.isArray(claim.data)
      ? claim.data[0]
      : claim.data;

  return {
    request:
      claimed || created,

    claimed: true
  };
}

/* ============================================================
   TESTNET HEALTH
   ============================================================ */

app.get(
  "/",
  (req, res) => {
    return res.status(200).json({
      status: "OK",
      service:
        "ALBUKHR TESTNET API",
      network: "testnet"
    });
  }
);


/* ============================================================
   PROTECTED TESTNET INVESTOR DATA
   ------------------------------------------------------------
   TESTNET FINANCIAL IDENTITY CONTRACT

   Security requirements:
   - Valid Testnet session is mandatory.
   - Investor identity comes from the verified session.
   - Stakes are restricted to the session pi_uid.
   - Withdrawals are restricted to the session pi_uid.
   - All financial reads are restricted to Testnet.
   - Returned financial rows include pi_uid and network.
   - Project metadata is restricted to Testnet.
   ============================================================ */

app.get(
  "/investor-data",
  requireSession,
  async (req, res) => {
    try {
      /*
       * Never accept investor identity from request body,
       * query parameters or browser-supplied values.
       *
       * The authenticated Testnet session is authoritative.
       */

      const uid = clean(
        req.testnetSession &&
        req.testnetSession.pi_uid
      );

      if (!uid) {
        return jsonError(
          res,
          401,
          "TESTNET_SESSION_IDENTITY_MISSING",
          "A valid Testnet investor identity is required."
        );
      }

      /*
       * TESTNET STAKES
       *
       * pi_uid and network are deliberately included
       * in the returned payload because the financial
       * core validates ownership and network identity.
       */

      const [
        stakesQ,
        withdrawalsQ
      ] = await Promise.all([
        supabase
          .from("stakes")
          .select(
            "id,pi_uid,network,project_id,project_code,amount,duration_days,reward_rate,reward_amount,status,start_at,unlock_at,created_at"
          )
          .eq(
            "network",
            "testnet"
          )
          .eq(
            "pi_uid",
            uid
          )
          .order(
            "created_at",
            {
              ascending: false
            }
          ),

        /*
         * TESTNET WITHDRAWAL REQUESTS
         *
         * The returned rows explicitly include:
         * pi_uid, network, stake_id, project_id
         * and project_code.
         */

        supabase
          .from("withdrawal_requests")
          .select(
            "id,pi_uid,network,stake_id,project_id,project_code,withdrawal_type,requested_amount,fee_rate,fee_amount,net_amount,status,txid,created_at,reviewed_at"
          )
          .eq(
            "network",
            "testnet"
          )
          .eq(
            "pi_uid",
            uid
          )
          .order(
            "created_at",
            {
              ascending: false
            }
          )
      ]);

      /*
       * STAKES QUERY ERROR
       */

      if (stakesQ.error) {
        console.error(
          "[INVESTOR] stakes:",
          stakesQ.error.message
        );

        return jsonError(
          res,
          500,
          "STAKES_READ_FAILED",
          "Unable to load Testnet stakes."
        );
      }

      /*
       * WITHDRAWALS QUERY ERROR
       */

      if (withdrawalsQ.error) {
        console.error(
          "[INVESTOR] withdrawals:",
          withdrawalsQ.error.message
        );

        return jsonError(
          res,
          500,
          "WITHDRAWALS_READ_FAILED",
          "Unable to load Testnet withdrawals."
        );
      }

      const stakes =
        stakesQ.data || [];

      const withdrawals =
        withdrawalsQ.data || [];

      /*
       * SERVER-SIDE IDENTITY CONTRACT
       *
       * Fail closed if Supabase returns a row
       * with an unexpected identity or network.
       *
       * This is an additional safeguard;
       * it does not replace the database filters.
       */

      const invalidStake = stakes.some(
        (row) =>
          clean(row.pi_uid) !== uid ||
          clean(row.network) !== "testnet"
      );

      if (invalidStake) {
        console.error(
          "[INVESTOR] Invalid stake identity/network returned."
        );

        return jsonError(
          res,
          500,
          "STAKE_IDENTITY_CONTRACT_FAILED",
          "The Testnet stake identity could not be verified."
        );
      }

      const invalidWithdrawal = withdrawals.some(
        (row) =>
          clean(row.pi_uid) !== uid ||
          clean(row.network) !== "testnet"
      );

      if (invalidWithdrawal) {
        console.error(
          "[INVESTOR] Invalid withdrawal identity/network returned."
        );

        return jsonError(
          res,
          500,
          "WITHDRAWAL_IDENTITY_CONTRACT_FAILED",
          "The Testnet withdrawal identity could not be verified."
        );
      }

      /*
       * FINANCIAL SUMMARY
       */

      const invested =
        stakes.reduce(
          (sum, row) =>
            sum +
            Number(
              row.amount || 0
            ),
          0
        );

      const earnings =
        stakes.reduce(
          (sum, row) =>
            sum +
            Number(
              row.reward_amount || 0
            ),
          0
        );

      const active =
        stakes.filter(
          (row) =>
            row.status === "active"
        );

      /*
       * PROJECT METADATA
       *
       * Only projects referenced by this investor's
       * Testnet stakes are loaded.
       */

      const projectCodes = [
        ...new Set(
          stakes
            .map((row) =>
              clean(row.project_code)
            )
            .filter(Boolean)
        )
      ];

      let projects = [];

      if (projectCodes.length) {
        const projectsQ =
          await supabase
            .from("projects")
            .select(
              "id,project_code,slug,name,project_type,status,description,core_slot,network,logo_url"
            )
            .eq(
              "network",
              "testnet"
            )
            .in(
              "project_code",
              projectCodes
            );

        if (projectsQ.error) {
          console.error(
            "[INVESTOR] projects:",
            projectsQ.error.message
          );

          return jsonError(
            res,
            500,
            "PROJECT_READ_FAILED",
            "Unable to load Testnet project metadata."
          );
        }

        projects =
          projectsQ.data || [];

        /*
         * Ensure every returned project is Testnet
         * and belongs to a project code in this
         * investor's own stake records.
         */

        const allowedProjectCodes =
          new Set(projectCodes);

        const invalidProject = projects.some(
          (row) =>
            clean(row.network) !== "testnet" ||
            !allowedProjectCodes.has(
              clean(row.project_code)
            )
        );

        if (invalidProject) {
          console.error(
            "[INVESTOR] Invalid project network/identity returned."
          );

          return jsonError(
            res,
            500,
            "PROJECT_IDENTITY_CONTRACT_FAILED",
            "The Testnet project identity could not be verified."
          );
        }
      }

      /*
       * VERIFIED TESTNET INVESTOR RESPONSE
       */

      return res.json({
        success: true,
        ok: true,
        network: "testnet",

        user: {
          pi_uid: uid,

          username:
            req.testnetSession.username ||
            null,

          wallet_address:
            req.testnetSession.wallet_address ||
            null
        },

        summary: {
          portfolio:
            invested + earnings,

          invested,

          earnings,

          active_projects:
            new Set(
              active
                .map((row) =>
                  clean(row.project_code)
                )
                .filter(Boolean)
            ).size,

          stake_count:
            stakes.length
        },

        stakes,

        withdrawals,

        projects
      });

    } catch (error) {
      console.error(
        "[INVESTOR]",
        error
      );

      return jsonError(
        res,
        500,
        "INVESTOR_DATA_ERROR",
        "Unable to load Testnet investor data."
      );
    }
  }
);

/* ============================================================
   EXISTING PI ADMIN APPROVAL
   ------------------------------------------------------------
   PRESERVED.
   ============================================================ */

app.post(
  "/approve",
  requireAdmin,
  async (req, res) => {
    try {
      const paymentId =
        clean(
          req.body?.paymentId
        );

      if (!paymentId) {
        return jsonError(
          res,
          400,
          "MISSING_PAYMENT_ID",
          "paymentId is required."
        );
      }

      const response =
        await axios.post(
          `https://api.minepi.com/v2/payments/${encodeURIComponent(
            paymentId
          )}/approve`,
          {},
          {
            headers:
              piHeaders(),
            timeout: 15000
          }
        );

      return res.json({
        success: true,
        data:
          response.data
      });
    } catch (error) {
      console.error(
        "[PI APPROVE]",
        piApiError(error)
      );

      return jsonError(
        res,
        502,
        "PI_APPROVE_FAILED",
        "Pi payment approval failed."
      );
    }
  }
);

/* ============================================================
   EXISTING PI ADMIN COMPLETION
   ------------------------------------------------------------
   PRESERVED.
   ============================================================ */

app.post(
  "/complete",
  requireAdmin,
  async (req, res) => {
    try {
      const paymentId =
        clean(
          req.body?.paymentId
        );

      const txid =
        clean(
          req.body?.txid
        );

      if (
        !paymentId ||
        !txid
      ) {
        return jsonError(
          res,
          400,
          "MISSING_PAYMENT_FIELDS",
          "paymentId and txid are required."
        );
      }

      const response =
        await axios.post(
          `https://api.minepi.com/v2/payments/${encodeURIComponent(
            paymentId
          )}/complete`,
          { txid },
          {
            headers:
              piHeaders(),
            timeout: 15000
          }
        );

      return res.json({
        success: true,
        data:
          response.data
      });
    } catch (error) {
      console.error(
        "[PI COMPLETE]",
        piApiError(error)
      );

      return jsonError(
        res,
        502,
        "PI_COMPLETE_FAILED",
        "Pi payment completion failed."
      );
    }
  }
);

/* ============================================================
   USER TESTNET WITHDRAWAL
   ============================================================ */

app.post(
  "/withdraw",
  requireSession,
  async (req, res) => {
    try {

            // SAFETY LOCK: Keep Testnet withdrawals disabled until
      // the separate U2A fee-payment flow is fully verified.
      return res.status(423).json({
        success: false,
        network: "testnet",
        error: "TESTNET_WITHDRAWALS_LOCKED",
        message:
          "Testnet withdrawals remain locked until fee payment verification, payout preflight, and idempotent reconciliation have passed end-to-end tests."
      });

      const piUid =
        clean(
          req.testnetSession
            .pi_uid
        );

      const stakeId =
        clean(
          req.body?.stakeId
        );

      const withdrawalType =
        clean(
          req.body?.withdrawalType
        ).toLowerCase();

      const walletAddress =
        clean(
          req.body?.walletAddress ||
          req.testnetSession
            .wallet_address
        );

      const requestedAmount =
        numeric(
          req.body?.requestedAmount
        );

      if (
        !stakeId ||
        ![
          "reward",
          "capital"
        ].includes(
          withdrawalType
        )
      ) {
        return jsonError(
          res,
          400,
          "INVALID_WITHDRAWAL_REQUEST",
          "stakeId and withdrawalType (reward or capital) are required."
        );
      }

      if (
        requestedAmount ===
          null ||
        requestedAmount < 0.05
      ) {
        return jsonError(
          res,
          400,
          "MINIMUM_WITHDRAWAL",
          "Minimum Testnet wallet receive amount is 0.05 Pi."
        );
      }

      if (!walletAddress) {
        return jsonError(
          res,
          400,
          "MISSING_WALLET",
          "A Testnet wallet address is required."
        );
      }

      const created =
        await createAndClaimWithdrawal({
          piUid,
          stakeId,
          withdrawalType,
          requestedAmount,
          walletAddress
        });

      if (!created.claimed) {
        return jsonError(
          res,
          409,
          "WITHDRAWAL_CLAIM_FAILED",
          "The withdrawal request was created but could not be claimed for payout. Reconciliation is required before retrying."
        );
      }

      const payout =
        await submitTestnetWithdrawalPayout(
          created.request
        );

      let completed;

      try {
        completed =
          await markWithdrawalCompleted(
            created.request.id,
            payout.txid
          );
      } catch (
        recordError
      ) {
        console.error(
          "[WITHDRAW] payout succeeded but DB update failed:",
          recordError
        );

        return res
          .status(502)
          .json({
            success: false,

            error:
              "PAYOUT_RECORDED_FAILED",

            message:
              "The Testnet payout was submitted, but its database status could not be recorded. Reconciliation is required.",

            network:
              "testnet",

            txid:
              payout.txid,

            request_id:
              created.request.id
          });
      }

      return res.json({
        success: true,
        network: "testnet",
        payout:
          "completed",

        reconciled:
          !!payout.reconciled,

        txid:
          payout.txid,

        request:
          completed ||
          created.request
      });
    } catch (error) {
      const message =
        clean(
          error?.message
        );

      console.error(
        "[WITHDRAW]",
        error?.stack ||
          error
      );

      if (
        message.startsWith(
          "WITHDRAW_CREATE_FAILED:"
        )
      ) {
        return jsonError(
          res,
          400,
          "WITHDRAWAL_REJECTED",
          message.slice(
            "WITHDRAW_CREATE_FAILED:"
              .length
          )
        );
      }

      if (
        message ===
        "WALLET_NOT_CONFIGURED"
      ) {
        return jsonError(
          res,
          503,
          "WALLET_NOT_CONFIGURED",
          "Testnet payout wallet is not configured."
        );
      }

      if (
        message ===
        "MISSING_WALLET"
      ) {
        return jsonError(
          res,
          400,
          "MISSING_WALLET",
          "A Testnet wallet address is required."
        );
      }

      if (
        message ===
        "INVALID_AMOUNT"
      ) {
        return jsonError(
          res,
          400,
          "INVALID_AMOUNT",
          "Withdrawal amount is invalid."
        );
      }

      return jsonError(
        res,
        502,
        "TESTNET_WITHDRAWAL_FAILED",
        "Testnet withdrawal payout failed. The request may remain in processing and can be reconciled safely."
      );
    }
  }
);

/* ============================================================
   ADMIN WITHDRAWAL LOOKUP
   ============================================================ */

app.post(
  "/withdraw/lookup",
  requireAdmin,
  async (req, res) => {
    try {
      const requestId =
        clean(
          req.body?.requestId
        );

      if (!requestId) {
        return jsonError(
          res,
          400,
          "MISSING_REQUEST_ID",
          "requestId is required."
        );
      }

      const data =
        await getWithdrawal(
          requestId
        );

      if (!data) {
        return jsonError(
          res,
          404,
          "REQUEST_NOT_FOUND",
          "Withdrawal request not found."
        );
      }

      return res.json({
        success: true,
        network: "testnet",
        request: data
      });
    } catch (error) {
      console.error(
        "[WITHDRAW LOOKUP]",
        error
      );

      return jsonError(
        res,
        500,
        "WITHDRAW_LOOKUP_FAILED",
        "Unable to load the withdrawal request."
      );
    }
  }
);

/* ============================================================
   ADMIN MANUAL PAYOUT — ATOMIC TESTNET CLAIM
   ------------------------------------------------------------
   Replace the existing app.post("/pay-withdraw", ...) route in
   test-albukhr-api/server.js with this complete route.

   Safety behavior:
   - Only an approved request can be newly claimed for payout.
   - The DB update from approved -> processing is atomic.
   - Only the request that successfully claims the row submits payout.
   - An already-processing request is not paid again; reconcile it.
   - All database reads/writes remain scoped to network=testnet.
   ============================================================ */

app.post(
  "/pay-withdraw",
  requireAdmin,
  async (req, res) => {
    try {
      const requestId = clean(req.body?.requestId);

      if (!requestId) {
        return jsonError(
          res,
          400,
          "MISSING_REQUEST_ID",
          "requestId is required."
        );
      }

      const requestRow = await getWithdrawal(requestId);

      if (!requestRow) {
        return jsonError(
          res,
          404,
          "REQUEST_NOT_FOUND",
          "Withdrawal request not found."
        );
      }

      if (requestRow.status === "completed") {
        return res.json({
          success: true,
          network: "testnet",
          payout: "already_completed",
          txid: requestRow.txid,
          request: requestRow
        });
      }

      if (requestRow.status !== "approved") {
        if (requestRow.status === "processing") {
          return jsonError(
            res,
            409,
            "PAYOUT_ALREADY_CLAIMED",
            "This withdrawal is already processing or has an uncertain payout outcome. Reconcile it before any retry."
          );
        }

        return jsonError(
          res,
          400,
          "REQUEST_NOT_PAYABLE",
          "Only an approved Testnet withdrawal can be claimed for a new manual payout."
        );
      }
      // Global Treasury fee preflight MUST run before claiming or sending a payout.
      const feeCheck = await supabase.rpc(
        "assert_testnet_outflow_fee_ready",
        {
          p_source_type: "staker_withdrawal",
          p_source_id: requestId
        }
      );

      const feeAssessment = Array.isArray(feeCheck.data)
        ? feeCheck.data[0]
        : feeCheck.data;

      if (
        feeCheck.error ||
        !feeAssessment ||
        (
          Number(feeAssessment.fee_amount) > 0 &&
          feeAssessment.fee_status !== "paid"
        )
      ) {
        console.warn(
          "[PAY WITHDRAW] blocked by Global Treasury fee preflight",
          requestId,
          feeCheck.error ? feeCheck.error.message : "fee not confirmed"
        );

        return jsonError(
          res,
          409,
          "OUTFLOW_FEE_PAYMENT_REQUIRED",
          "A valid fee assessment and confirmed fee payment (or an approved zero-fee assessment) are required before a Testnet payout."
        );
      }

      // Atomic compare-and-set: among concurrent requests, only one can
      // change this row from approved to processing and proceed to Horizon.
      const claim = await supabase
        .from("withdrawal_requests")
        .update({
          status: "processing",
          updated_at: new Date().toISOString()
        })
        .eq("id", requestId)
        .eq("network", "testnet")
        .eq("status", "approved")
        .select(
          "id,status,txid,requested_amount,fee_amount,net_amount,wallet_address,stake_id,project_id,project_code,withdrawal_type,pi_uid,created_at,updated_at"
        )
        .maybeSingle();

      if (claim.error) {
        console.error(
          "[PAY WITHDRAW] atomic claim failed:",
          claim.error.message
        );

        return jsonError(
          res,
          500,
          "PAYOUT_CLAIM_FAILED",
          "The withdrawal could not be claimed safely. Reconcile the request before retrying."
        );
      }

      if (!claim.data) {
        // Another request may have claimed/completed it after our first read.
        const latest = await getWithdrawal(requestId);

        if (latest?.status === "completed") {
          return res.json({
            success: true,
            network: "testnet",
            payout: "already_completed",
            txid: latest.txid,
            request: latest
          });
        }

        return jsonError(
          res,
          409,
          "PAYOUT_ALREADY_CLAIMED",
          "Another operation claimed this withdrawal. Reconcile it before retrying."
        );
      }

      // Do not revert a claimed request automatically if payout outcome is
      // uncertain. Horizon reconciliation must establish whether it was sent.
      const payout = await submitTestnetWithdrawalPayout(claim.data);

      try {
        const completed = await markWithdrawalCompleted(
          requestId,
          payout.txid
        );

        return res.json({
          success: true,
          network: "testnet",
          payout: "completed",
          reconciled: !!payout.reconciled,
          txid: payout.txid,
          request: completed || claim.data
        });
      } catch (recordError) {
        console.error(
          "[PAY WITHDRAW] payout succeeded but DB settlement failed:",
          recordError
        );

        return res.status(502).json({
          success: false,
          error: "PAYOUT_RECORDED_FAILED",
          network: "testnet",
          message: "The Testnet payout may have succeeded, but database settlement failed. Reconcile before retrying.",
          txid: payout.txid,
          request_id: requestId
        });
      }
    } catch (error) {
      console.error(
        "[PAY WITHDRAW]",
        error?.stack || error
      );

      return jsonError(
        res,
        502,
        "TESTNET_PAYOUT_FAILED",
        "Testnet payout failed or its outcome is uncertain. Reconcile before retrying."
      );
    }
  }
);

/* ============================================================
   ADMIN WITHDRAWAL RECONCILIATION
   ============================================================ */

app.post(
  "/reconcile-withdraw",
  requireAdmin,
  async (req, res) => {
    try {
      const requestId =
        clean(
          req.body?.requestId
        );

      if (!requestId) {
        return jsonError(
          res,
          400,
          "MISSING_REQUEST_ID",
          "requestId is required."
        );
      }

      const requestRow =
        await getWithdrawal(
          requestId
        );

      if (!requestRow) {
        return jsonError(
          res,
          404,
          "REQUEST_NOT_FOUND",
          "Withdrawal request not found."
        );
      }

      if (
        requestRow.status ===
        "completed"
      ) {
        return res.json({
          success: true,
          network: "testnet",
          reconciled: true,
          payoutFound: true,

          txid:
            requestRow.txid,

          request:
            requestRow
        });
      }

      if (
        ![
          "processing",
          "approved"
        ].includes(
          requestRow.status
        )
      ) {
        return jsonError(
          res,
          400,
          "REQUEST_NOT_RECONCILABLE",
          "Withdrawal request is not processing or approved."
        );
      }

      const sourceKeypair =
        payoutWalletKeypair();

      const memoText =
        withdrawalMemo(
          requestId
        );

      const expectedStakerAmount = numeric(
  requestRow.net_amount ?? requestRow.requested_amount
);

const existing = await findTestnetPayoutByMemo(
  sourceKeypair.publicKey(),
  memoText,
  {
    wallet_address: requestRow.wallet_address,
    amount: expectedStakerAmount,
  }
);

      if (!existing) {
        return res.json({
          success: true,
          network: "testnet",
          reconciled: false,
          payoutFound: false,
          memo: memoText,
          request:
            requestRow
        });
      }

      const completed =
        await markWithdrawalCompleted(
          requestId,
          existing.hash
        );

      return res.json({
        success: true,
        network: "testnet",
        reconciled: true,
        payoutFound: true,

        txid:
          existing.hash,

        request:
          completed ||
          requestRow
      });
    } catch (error) {
      console.error(
        "[RECONCILE WITHDRAW]",
        error?.stack ||
          error
      );

      return jsonError(
        res,
        502,
        "WITHDRAW_RECONCILIATION_FAILED",
        "Unable to reconcile the Testnet withdrawal safely."
      );
    }
  }
);

/* ============================================================
   OPERATIONAL DIAGNOSTICS
   ============================================================ */

app.get(
  "/test-supabase",
  requireAdmin,
  async (req, res) => {
    try {
      const {
        data,
        error
      } = await supabase
        .from("projects")
        .select(
          "id,project_code,name,network,status"
        )
        .eq(
          "network",
          "testnet"
        )
        .limit(1);

      if (error) {
        return jsonError(
          res,
          500,
          "SUPABASE_TEST_FAILED",
          error.message
        );
      }

      return res.json({
        success: true,
        network: "testnet",
        rows:
          data || []
      });
    } catch (error) {
      return jsonError(
        res,
        500,
        "SUPABASE_TEST_FAILED",
        error.message
      );
    }
  }
);

app.get(
  "/test-stellar",
  requireAdmin,
  async (req, res) => {
    try {
      const publicKey =
        clean(
          process.env
            .TESTNET_WALLET_PUBLIC_KEY
        );

      if (!publicKey) {
        return jsonError(
          res,
          500,
          "WALLET_PUBLIC_KEY_NOT_CONFIGURED",
          "TESTNET_WALLET_PUBLIC_KEY is required."
        );
      }

      const account =
        await server.loadAccount(
          publicKey
        );

      return res.json({
        success: true,
        network: "testnet",
        publicKey,
        sequence:
          account.sequence
      });
    } catch (error) {
      return jsonError(
        res,
        502,
        "STELLAR_TEST_FAILED",
        error.message
      );
    }
  }
);

app.get(
  "/test-wallet",
  requireAdmin,
  (req, res) => {
    try {
      const keypair =
        payoutWalletKeypair();

      return res.json({
        success: true,
        network: "testnet",

        publicKey:
          keypair.publicKey()
      });
    } catch (error) {
      return jsonError(
        res,
        500,
        "WALLET_TEST_FAILED",
        "Testnet payout wallet is not configured or is invalid."
      );
    }
  }
);

/* ============================================================
   404
   ============================================================ */

app.use(
  (req, res) => {
    return res
      .status(404)
      .json({
        success: false,
        error: "NOT_FOUND"
      });
  }
);

/* ============================================================
   GLOBAL ERROR HANDLER
   ============================================================ */

app.use(
  (
    error,
    req,
    res,
    next
  ) => {
    console.error(
      "[API]",
      error
    );

    if (
      error?.message ===
      "CORS_ORIGIN_NOT_ALLOWED"
    ) {
      return jsonError(
        res,
        403,
        "CORS_ORIGIN_NOT_ALLOWED",
        "Origin is not allowed."
      );
    }

    return jsonError(
      res,
      500,
      "INTERNAL_SERVER_ERROR",
      "Internal server error."
    );
  }
);

/* ============================================================
   START
   ============================================================ */

app.listen(
  PORT,
  () => {
    console.log(
      `ALBUKHR TESTNET API running on port ${PORT}`
    );
  }
);
