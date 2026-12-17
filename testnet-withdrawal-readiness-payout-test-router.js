'use strict';

const express = require('express');
const crypto = require('crypto');
const axios = require('axios');
const StellarSdk = require('stellar-sdk');

/*
 * ALBUKHR Testnet — one-time Super Admin controlled withdrawal-readiness test.
 * This is NOT an investor withdrawal route. It exercises the Pi SDK fee
 * payment and a direct Stellar SDK Testnet payout with deterministic Horizon
 * reconciliation. The payout is not a Pi Platform A2U operation, and the
 * ordinary withdrawal_enabled switch remains FALSE.
 */
function createTestnetWithdrawalReadinessPayoutTestRouter({
  supabase,
  piApiKey,
  piApiBase = 'https://api.minepi.com/v2',
  piTestnetAppWallet = '',
  payoutWalletConfigured = false
}) {
  if (!supabase) throw new Error('SUPABASE_CLIENT_REQUIRED');

  const router = express.Router();
  const NETWORK = 'testnet';
  const APP_WALLET = clean(piTestnetAppWallet);
  const PI_API_CONFIGURED = Boolean(clean(piApiKey));
  const PAYOUT_WALLET_CONFIGURED = payoutWalletConfigured === true;
  const HORIZON_URL = 'https://api.testnet.minepi.com'; // Fixed Testnet Horizon; never accept a Mainnet override.
  const horizon = new StellarSdk.Horizon.Server(HORIZON_URL);
  const AMOUNT = 5.0000000;
  const EXPECTED_FEE = 0.0100000;
  const FEE_ACTION = 'outflow_fee';
  const OPERATION_PAGE_LIMIT = 200;
  const MAX_TRANSACTION_PAGES = 5;
  const MAX_OPERATION_PAGES = 5;

  function clean(value) { return String(value == null ? '' : value).trim(); }
  function numeric(value) {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  function piEqual(a, b) {
    const x = numeric(a);
    const y = numeric(b);
    return x !== null && y !== null && Math.abs(x - y) < 0.00000005;
  }
  function bearer(req) {
    const value = clean(req.get('authorization'));
    return /^Bearer\s+/i.test(value) ? value.replace(/^Bearer\s+/i, '').trim() : '';
  }
  function hashToken(token) {
    return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
  }
  function sha256(value) {
    return crypto.createHash('sha256').update(String(value), 'utf8').digest('hex');
  }
  function piHeaders(extra) {
    return Object.assign({ Authorization: 'Key ' + piApiKey }, extra || {});
  }
  function sendError(res, error) {
    const code = clean(error && error.message) || 'READINESS_TEST_REQUEST_FAILED';
    const map = {
      TESTNET_ADMIN_SESSION_REQUIRED: 401,
      TESTNET_ADMIN_SESSION_INVALID: 401,
      TESTNET_ADMIN_SESSION_REVOKED: 401,
      TESTNET_ADMIN_SESSION_EXPIRED: 401,
      TESTNET_ADMIN_SESSION_LOOKUP_FAILED: 500,
      GLOBAL_TRANSACTION_CONTROL_SUPER_ADMIN_REQUIRED: 403,
      PI_API_CONFIGURATION_REQUIRED: 503,
      TESTNET_PAYOUT_WALLET_NOT_READY: 503,
      PI_ACCESS_TOKEN_REQUIRED: 401,
      PI_ACCESS_TOKEN_INVALID: 401,
      PI_ACCESS_TOKEN_VERIFY_FAILED: 502,
      PI_USER_NOT_REGISTERED_FOR_TESTNET: 403,
      PI_USER_SESSION_MISMATCH: 403,
      READINESS_TEST_FIELDS_REQUIRED: 400,
      READINESS_TEST_FEE_FIELDS_INVALID: 400,
      READINESS_TEST_RECONCILIATION_TXID_INVALID: 400,
      READINESS_TEST_PAYOUT_TXID_INVALID: 400,
      READINESS_TEST_DESTINATION_OR_MEMO_INVALID: 400,
      READINESS_TEST_DESTINATION_INVALID: 400,
      READINESS_TEST_DESTINATION_MUST_DIFFER_FROM_APP_WALLET: 400,
      READINESS_TEST_RUN_NOT_FOUND: 404,
      READINESS_TEST_FEE_ASSESSMENT_MISSING: 404,
      READINESS_TEST_PI_USER_NOT_REGISTERED: 403,
      READINESS_TEST_FEE_ACTOR_OR_ASSESSMENT_MISMATCH: 403,
      READINESS_TEST_ALREADY_BOUND_TO_DIFFERENT_ACTOR_OR_WALLET: 409,
      READINESS_TEST_FEE_NOT_READY: 409,
      READINESS_TEST_FEE_PAYMENT_NOT_VERIFIED: 409,
      READINESS_TEST_FEE_PAYMENT_MISMATCH: 409,
      READINESS_TEST_NOT_WAITING_FOR_FEE: 409,
      READINESS_TEST_PAYOUT_NOT_PROCESSING: 409,
      READINESS_TEST_PAYOUT_NOT_CLAIMED: 409,
      READINESS_TEST_FEE_MUST_BE_PAID_BEFORE_PAYOUT: 409,
      READINESS_TEST_PAYOUT_ALREADY_CLAIMED: 409,
      READINESS_TEST_PAYOUT_RECONCILIATION_REQUIRED: 409,
      STELLAR_PAYOUT_PREPARATION_FAILED: 503,
      READINESS_TEST_PAYOUT_NOT_RECONCILABLE: 409,
      READINESS_TEST_REQUIRES_WITHDRAWALS_PAUSED: 409,
      READINESS_TEST_EXPECTED_FEE_MUST_BE_0_01_PI: 409,
      TESTNET_GLOBAL_TREASURY_POLICY_INACTIVE: 423,
      GLOBAL_TREASURY_WALLET_MISMATCH: 409,
      GLOBAL_TREASURY_CONFIGURATION_INCOMPLETE: 409,
      PI_PAYMENT_NOT_FOUND: 404,
      PI_PAYMENT_READ_FAILED: 502,
      PI_PAYMENT_NETWORK_INVALID: 400,
      PI_PAYMENT_DIRECTION_INVALID: 400,
      PI_PAYMENT_CANCELLED: 409,
      PI_PAYMENT_NOT_CONFIRMED_CANCELLED: 409,
      PI_PAYMENT_USER_MISMATCH: 403,
      PI_PAYMENT_AMOUNT_MISMATCH: 400,
      PI_PAYMENT_RECIPIENT_MISMATCH: 400,
      PI_PAYMENT_METADATA_MISMATCH: 400,
      PI_PAYMENT_NOT_APPROVED: 409,
      PI_PAYMENT_NOT_COMPLETED: 409,
      PI_PAYMENT_TRANSACTION_NOT_VERIFIED: 409,
      PI_PAYMENT_TXID_MISMATCH: 409,
      PI_APPROVE_FAILED: 502,
      PI_COMPLETE_FAILED: 502,
      PAYMENT_ID_REQUIRED: 400,
      PAYMENT_TXID_REQUIRED: 400,
      FEE_ASSESSMENT_NOT_FOUND: 404,
      FEE_ASSESSMENT_READ_FAILED: 500,
      FEE_PAYMENT_ATTEMPT_RESERVATION_FAILED: 503,
      FEE_PAYMENT_ATTEMPT_APPROVAL_RECORD_FAILED: 503,
      FEE_PAYMENT_ATTEMPT_CANCEL_FAILED: 503,
      FEE_PAYMENT_RECORD_FAILED: 503,
      FEE_ASSESSMENT_ACTOR_MISMATCH: 403,
      FEE_PAYMENT_NOT_PENDING: 409,
      FEE_ALREADY_PAID_DIFFERENT_PAYMENT: 409,
      FEE_PAYMENT_NOT_CONFIRMED: 409,
      READINESS_TEST_RUN_READ_FAILED: 500,
      READINESS_TEST_PREPARE_FAILED: 503,
      READINESS_TEST_FEE_RECORD_FAILED: 503,
      READINESS_TEST_PAYOUT_CLAIM_FAILED: 503,
      READINESS_TEST_PAYOUT_RECORD_FAILED: 503,
      READINESS_TEST_RECONCILIATION_FAILED: 503,
      TESTNET_PAYOUT_TRANSACTION_LOOKUP_FAILED: 503,
      TESTNET_PAYOUT_OPERATION_LOOKUP_FAILED: 503,
      TESTNET_PAYOUT_RECONCILE_SCAN_INCOMPLETE: 503,
      TESTNET_PAYOUT_MEMO_MATCH_INVALID: 409,
      TESTNET_PAYOUT_SUBMITTED_TXID_INVALID: 502,
      TESTNET_PAYOUT_NOT_VERIFIED_AFTER_SUBMISSION: 503,
      STELLAR_PAYOUT_SUBMISSION_FAILED: 502
    };
    const status = Number((error && error.status) || map[code] || 400);
    console.error('[TESTNET WITHDRAWAL READINESS TEST]', code);
    return res.status(status).json({
      success: false,
      network: NETWORK,
      error: code,
      message: status >= 500
        ? 'The Testnet readiness test could not be completed safely. Reconcile the existing memo before any retry.'
        : code
    });
  }

  async function getSuperAdmin(req) {
    const token = clean(req.get('x-testnet-admin-session'));
    if (!token) throw new Error('TESTNET_ADMIN_SESSION_REQUIRED');
    const { data, error } = await supabase
      .from('testnet_admin_sessions')
      .select('id,admin_user_id,email,roles,network,expires_at,revoked_at')
      .eq('session_hash', hashToken(token))
      .eq('network', NETWORK)
      .maybeSingle();
    if (error) throw new Error('TESTNET_ADMIN_SESSION_LOOKUP_FAILED');
    if (!data) throw new Error('TESTNET_ADMIN_SESSION_INVALID');
    if (data.revoked_at) throw new Error('TESTNET_ADMIN_SESSION_REVOKED');
    if (!data.expires_at || new Date(data.expires_at).getTime() <= Date.now()) {
      throw new Error('TESTNET_ADMIN_SESSION_EXPIRED');
    }
    const roles = Array.isArray(data.roles) ? data.roles.map(clean) : [];
    if (!roles.includes('super_admin')) throw new Error('GLOBAL_TRANSACTION_CONTROL_SUPER_ADMIN_REQUIRED');
    return data;
  }

  async function getPiUser(accessToken) {
    const token = clean(accessToken);
    if (!token) throw new Error('PI_ACCESS_TOKEN_REQUIRED');
    try {
      const response = await axios.get(piApiBase + '/me', {
        headers: { Authorization: 'Bearer ' + token },
        timeout: 15000
      });
      if (!response.data || !clean(response.data.uid)) throw new Error('PI_ACCESS_TOKEN_INVALID');
      return response.data;
    } catch (error) {
      if (clean(error && error.message) === 'PI_ACCESS_TOKEN_INVALID') throw error;
      const status = Number(error && error.response && error.response.status || 0);
      if (status === 401 || status === 403) throw new Error('PI_ACCESS_TOKEN_INVALID');
      throw new Error('PI_ACCESS_TOKEN_VERIFY_FAILED');
    }
  }

  async function requireAdminPiIdentity(req) {
    const admin = await getSuperAdmin(req);
    const piUser = await getPiUser(bearer(req));
    const sandboxPiUid = clean(piUser.uid);
    const selectedUserFields = 'id,pi_uid,testnet_pi_uid,network,wallet_address';

    // Pi Browser sandbox authentication returns the Testnet/Sandbox UID.
    // ALBUKHR stores that UID in users.testnet_pi_uid while users.pi_uid
    // remains the canonical ALBUKHR identity. Resolve the linked Testnet
    // identity first; never compare the two identities as if they were equal.
    let identityResult = await supabase
      .from('users')
      .select(selectedUserFields)
      .eq('testnet_pi_uid', sandboxPiUid)
      .eq('network', NETWORK)
      .maybeSingle();

    if (identityResult.error) throw new Error('READINESS_TEST_RUN_READ_FAILED');

    // Backward compatibility is limited to Testnet rows that have no linked
    // Sandbox UID. Do not fall back to pi_uid when a different testnet_pi_uid
    // is already present on the row.
    if (!identityResult.data) {
      identityResult = await supabase
        .from('users')
        .select(selectedUserFields)
        .eq('pi_uid', sandboxPiUid)
        .is('testnet_pi_uid', null)
        .eq('network', NETWORK)
        .maybeSingle();

      if (identityResult.error) throw new Error('READINESS_TEST_RUN_READ_FAILED');
    }

    const user = identityResult.data;
    if (!user) throw new Error('PI_USER_NOT_REGISTERED_FOR_TESTNET');
    if (user.network !== NETWORK) throw new Error('PI_USER_NOT_REGISTERED_FOR_TESTNET');
    if (clean(user.testnet_pi_uid) && clean(user.testnet_pi_uid) !== sandboxPiUid) {
      throw new Error('PI_USER_SESSION_MISMATCH');
    }
    return { admin, piUser, user };
  }

  function payoutWalletKeypair() {
    if (!PAYOUT_WALLET_CONFIGURED || !APP_WALLET) throw new Error('TESTNET_PAYOUT_WALLET_NOT_READY');
    const seed = clean(process.env.WALLET_PRIVATE_SEED);
    if (!seed) throw new Error('TESTNET_PAYOUT_WALLET_NOT_READY');
    let keypair;
    try { keypair = StellarSdk.Keypair.fromSecret(seed); }
    catch (_) { throw new Error('TESTNET_PAYOUT_WALLET_NOT_READY'); }
    if (keypair.publicKey() !== APP_WALLET) throw new Error('TESTNET_PAYOUT_WALLET_NOT_READY');
    return keypair;
  }

  async function getPiPayment(paymentId) {
    const id = clean(paymentId);
    if (!id) throw new Error('PAYMENT_ID_REQUIRED');
    try {
      const response = await axios.get(piApiBase + '/payments/' + encodeURIComponent(id), {
        headers: piHeaders(), timeout: 15000
      });
      if (!response.data) throw new Error('PI_PAYMENT_NOT_FOUND');
      return response.data;
    } catch (error) {
      if (clean(error && error.message) === 'PI_PAYMENT_NOT_FOUND') throw error;
      if (Number(error && error.response && error.response.status || 0) === 404) throw new Error('PI_PAYMENT_NOT_FOUND');
      throw new Error('PI_PAYMENT_READ_FAILED');
    }
  }

  function developerApproved(payment) {
    return Boolean(payment && payment.status && (payment.status.developer_approved === true || payment.status.developerApproved === true));
  }
  function developerCompleted(payment) {
    return Boolean(payment && payment.status && (payment.status.developer_completed === true || payment.status.developerCompleted === true));
  }
  function transactionVerified(payment) {
    return Boolean((payment && payment.status && (payment.status.transaction_verified === true || payment.status.transactionVerified === true)) ||
      (payment && payment.transaction && payment.transaction.verified === true));
  }
  function paymentTxid(payment) {
    return clean(payment && payment.transaction && (payment.transaction.txid || payment.transaction.tx_hash) || payment && payment.txid);
  }
  function paymentMetadata(payment) {
    return payment && payment.metadata && typeof payment.metadata === 'object' ? payment.metadata : {};
  }

  async function approvePiPayment(paymentId) {
    try {
      await axios.post(piApiBase + '/payments/' + encodeURIComponent(paymentId) + '/approve', {}, {
        headers: piHeaders({ 'Content-Type': 'application/json' }), timeout: 15000
      });
    } catch (error) {
      const latest = await getPiPayment(paymentId).catch(() => null);
      if (!developerApproved(latest)) throw new Error('PI_APPROVE_FAILED');
    }
    return getPiPayment(paymentId);
  }

  async function completePiPayment(paymentId, txid) {
    try {
      await axios.post(piApiBase + '/payments/' + encodeURIComponent(paymentId) + '/complete', { txid }, {
        headers: piHeaders({ 'Content-Type': 'application/json' }), timeout: 15000
      });
    } catch (error) {
      const latest = await getPiPayment(paymentId).catch(() => null);
      if (!developerCompleted(latest)) throw new Error('PI_COMPLETE_FAILED');
    }
    return getPiPayment(paymentId);
  }

  async function getAssessment(assessmentId) {
    const id = clean(assessmentId);
    if (!id) throw new Error('FEE_ASSESSMENT_NOT_FOUND');
    const { data, error } = await supabase
      .from('testnet_outflow_fee_assessments')
      .select('*')
      .eq('id', id)
      .eq('network', NETWORK)
      .maybeSingle();
    if (error) throw new Error('FEE_ASSESSMENT_READ_FAILED');
    if (!data) throw new Error('FEE_ASSESSMENT_NOT_FOUND');
    return data;
  }

  async function getRunBundle(adminSessionId) {
    const { data, error } = await supabase.rpc('get_testnet_withdrawal_readiness_run', {
      p_admin_session_id: adminSessionId
    });
    if (error || !data || data.success !== true || data.network !== NETWORK) {
      throw new Error('READINESS_TEST_RUN_READ_FAILED');
    }
    return data;
  }

  function validateFeePayment(payment, assessment, piUser, allowCancelled) {
    if (!payment) throw new Error('PI_PAYMENT_NOT_FOUND');
    const network = clean(payment.network).toLowerCase();
    if (network !== 'pi testnet' && network !== 'testnet') throw new Error('PI_PAYMENT_NETWORK_INVALID');
    if (clean(payment.direction) !== 'user_to_app') throw new Error('PI_PAYMENT_DIRECTION_INVALID');
    if (!allowCancelled && payment.status && (payment.status.cancelled === true || payment.status.user_cancelled === true)) {
      throw new Error('PI_PAYMENT_CANCELLED');
    }
    if (clean(payment.user_uid) !== clean(piUser.uid) || clean(assessment.actor_pi_uid) !== clean(piUser.uid)) {
      throw new Error('PI_PAYMENT_USER_MISMATCH');
    }
    const amount = numeric(payment.amount);
    if (amount === null || !piEqual(amount, assessment.fee_amount)) throw new Error('PI_PAYMENT_AMOUNT_MISMATCH');
    if (!APP_WALLET || clean(payment.to_address) !== APP_WALLET) throw new Error('PI_PAYMENT_RECIPIENT_MISMATCH');
    const metadata = paymentMetadata(payment);
    if (metadata.readiness_test !== true ||
        clean(metadata.network).toLowerCase() !== NETWORK ||
        clean(metadata.action) !== FEE_ACTION ||
        clean(metadata.fee_assessment_id) !== clean(assessment.id) ||
        clean(metadata.source_type) !== clean(assessment.source_type) ||
        clean(metadata.source_id) !== clean(assessment.source_id)) {
      throw new Error('PI_PAYMENT_METADATA_MISMATCH');
    }
    if (numeric(assessment.fee_amount) === null || Number(assessment.fee_amount) !== EXPECTED_FEE) {
      throw new Error('READINESS_TEST_EXPECTED_FEE_MUST_BE_0_01_PI');
    }
  }

  async function reserveFeePaymentAttempt(assessment, piUid, paymentId) {
    const { data, error } = await supabase.rpc('reserve_testnet_outflow_fee_payment', {
      p_assessment_id: assessment.id,
      p_actor_pi_uid: clean(piUid),
      p_fee_payment_id: clean(paymentId)
    });
    const row = Array.isArray(data) ? data[0] : data;
    if (error || !row || !row.id) {
      const reason = clean(error && error.message);
      const known = [
        'FEE_ASSESSMENT_NOT_FOUND','FEE_ASSESSMENT_ACTOR_MISMATCH','FEE_PAYMENT_NOT_REQUIRED',
        'FEE_ALREADY_PAID_DIFFERENT_PAYMENT','FEE_PAYMENT_NOT_PENDING','OUTFLOW_FEE_ATTEMPT_ACTOR_MISMATCH',
        'OUTFLOW_FEE_ATTEMPT_NOT_REUSABLE','OUTFLOW_FEE_PAYMENT_ATTEMPT_ACTIVE'
      ].find((code) => reason.includes(code));
      throw new Error(known || 'FEE_PAYMENT_ATTEMPT_RESERVATION_FAILED');
    }
    return row;
  }

  async function markFeePaymentAttemptApproved(assessment, piUid, paymentId) {
    const { data, error } = await supabase.rpc('mark_testnet_outflow_fee_payment_attempt_approved', {
      p_assessment_id: assessment.id,
      p_actor_pi_uid: clean(piUid),
      p_fee_payment_id: clean(paymentId)
    });
    const row = Array.isArray(data) ? data[0] : data;
    if (error || !row || !row.id || !['approved','paid'].includes(clean(row.status))) {
      throw new Error('FEE_PAYMENT_ATTEMPT_APPROVAL_RECORD_FAILED');
    }
    return row;
  }

  async function cancelFeePaymentAttempt(assessment, piUid, paymentId) {
    const { data, error } = await supabase.rpc('cancel_testnet_outflow_fee_payment_attempt', {
      p_assessment_id: assessment.id,
      p_actor_pi_uid: clean(piUid),
      p_fee_payment_id: clean(paymentId)
    });
    const row = Array.isArray(data) ? data[0] : data;
    if (error || !row || !row.id || clean(row.status) !== 'cancelled') throw new Error('FEE_PAYMENT_ATTEMPT_CANCEL_FAILED');
    return row;
  }

  async function markPlatformFeePaid(assessment, piUid, paymentId, txid) {
    const { data, error } = await supabase.rpc('mark_testnet_outflow_fee_paid', {
      p_assessment_id: assessment.id,
      p_actor_pi_uid: clean(piUid),
      p_fee_payment_id: clean(paymentId),
      p_fee_payment_txid: clean(txid)
    });
    const row = Array.isArray(data) ? data[0] : data;
    if (error || !row || row.fee_status !== 'paid') throw new Error('FEE_PAYMENT_RECORD_FAILED');
    return row;
  }

  async function markReadinessFeePaid(admin, run, assessment, piUser, paymentId, txid) {
    const { data, error } = await supabase.rpc('mark_testnet_withdrawal_readiness_fee_paid', {
      p_admin_session_id: admin.id,
      p_run_id: run.id,
      p_assessment_id: assessment.id,
      p_actor_pi_uid: clean(piUser.uid),
      p_payment_id: clean(paymentId),
      p_payment_txid: clean(txid)
    });
    if (error || !data || data.success !== true || data.network !== NETWORK) {
      const message = clean(error && error.message);
      if (message.includes('READINESS_TEST_FEE_PAYMENT_NOT_VERIFIED')) throw new Error('READINESS_TEST_FEE_NOT_READY');
      throw new Error('READINESS_TEST_FEE_RECORD_FAILED');
    }
    return data.run;
  }

  function payoutKeypair() {
    if (!PAYOUT_WALLET_CONFIGURED || !APP_WALLET) throw new Error('TESTNET_PAYOUT_WALLET_NOT_READY');
    const seed = clean(process.env.WALLET_PRIVATE_SEED);
    if (!seed) throw new Error('TESTNET_PAYOUT_WALLET_NOT_READY');
    let keypair;
    try { keypair = StellarSdk.Keypair.fromSecret(seed); }
    catch (_) { throw new Error('TESTNET_PAYOUT_WALLET_NOT_READY'); }
    if (keypair.publicKey() !== APP_WALLET) throw new Error('TESTNET_PAYOUT_WALLET_NOT_READY');
    return keypair;
  }

  async function findPayoutByMemo(sourcePublicKey, memoText, expectedPayout) {
    const expectedWallet = clean(expectedPayout && expectedPayout.wallet_address);
    const expectedAmount = numeric(expectedPayout && expectedPayout.amount);
    if (!sourcePublicKey || !memoText || !expectedWallet || expectedAmount === null || expectedAmount <= 0) {
      throw new Error('TESTNET_PAYOUT_EXPECTED_DETAILS_REQUIRED');
    }
    let page;
    try {
      page = await horizon.transactions().forAccount(sourcePublicKey).order('desc').limit(100).call();
    } catch (_) {
      const error = new Error('TESTNET_PAYOUT_TRANSACTION_LOOKUP_FAILED'); error.status = 503; throw error;
    }
    let invalidMemoMatch = false;
    for (let txPageIndex = 0; txPageIndex < MAX_TRANSACTION_PAGES; txPageIndex += 1) {
      const records = page.records || [];
      for (const tx of records) {
        if (clean(tx.memo) !== memoText) continue;
        if (tx.memo_type !== 'text' || tx.successful !== true || clean(tx.source_account) !== clean(sourcePublicKey)) {
          invalidMemoMatch = true; continue;
        }
        let opPage;
        try { opPage = await horizon.operations().forTransaction(tx.hash).limit(OPERATION_PAGE_LIMIT).call(); }
        catch (_) { const error = new Error('TESTNET_PAYOUT_OPERATION_LOOKUP_FAILED'); error.status = 503; throw error; }
        let valid = false;
        for (let opPageIndex = 0; opPageIndex < MAX_OPERATION_PAGES; opPageIndex += 1) {
          for (const op of (opPage.records || [])) {
            const amount = numeric(op.amount);
            if (op.type === 'payment' && op.transaction_successful === true && op.asset_type === 'native' &&
                clean(op.from) === clean(sourcePublicKey) && clean(op.to) === expectedWallet &&
                amount !== null && amount.toFixed(7) === expectedAmount.toFixed(7)) {
              valid = true; break;
            }
          }
          if (valid) break;
          if (opPageIndex === MAX_OPERATION_PAGES - 1) {
            let probe;
            try { probe = await opPage.next(); }
            catch (_) { const error = new Error('TESTNET_PAYOUT_OPERATION_LOOKUP_FAILED'); error.status = 503; throw error; }
            if ((probe.records || []).length > 0) { const error = new Error('TESTNET_PAYOUT_RECONCILE_SCAN_INCOMPLETE'); error.status = 503; throw error; }
            break;
          }
          if (typeof opPage.next !== 'function') break;
          try { opPage = await opPage.next(); }
          catch (_) { const error = new Error('TESTNET_PAYOUT_OPERATION_LOOKUP_FAILED'); error.status = 503; throw error; }
          if ((opPage.records || []).length === 0) break;
        }
        if (valid) return tx;
        invalidMemoMatch = true;
      }
      if (records.length === 0) break;
      if (txPageIndex === MAX_TRANSACTION_PAGES - 1) {
        let probe;
        try { probe = await page.next(); }
        catch (_) { const error = new Error('TESTNET_PAYOUT_TRANSACTION_LOOKUP_FAILED'); error.status = 503; throw error; }
        if ((probe.records || []).length > 0) { const error = new Error('TESTNET_PAYOUT_RECONCILE_SCAN_INCOMPLETE'); error.status = 503; throw error; }
        break;
      }
      if (typeof page.next !== 'function') break;
      try { page = await page.next(); }
      catch (_) { const error = new Error('TESTNET_PAYOUT_TRANSACTION_LOOKUP_FAILED'); error.status = 503; throw error; }
      if ((page.records || []).length === 0) break;
    }
    if (invalidMemoMatch) throw new Error('TESTNET_PAYOUT_MEMO_MATCH_INVALID');
    return null;
  }

  async function verifySubmittedPayout(sourcePublicKey, memoText, expectedPayout, submittedTxid) {
    const expectedTxid = clean(submittedTxid).toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(expectedTxid)) throw new Error('TESTNET_PAYOUT_SUBMITTED_TXID_INVALID');
    const retryDelays = [250, 500, 1000, 2000, 3000];
    for (let attempt = 0; attempt <= retryDelays.length; attempt += 1) {
      const found = await findPayoutByMemo(sourcePublicKey, memoText, expectedPayout);
      if (found) {
        const foundTxid = clean(found.hash).toLowerCase();
        if (foundTxid !== expectedTxid) throw new Error('TESTNET_PAYOUT_TXID_MISMATCH');
        return found;
      }
      if (attempt < retryDelays.length) await new Promise((resolve) => setTimeout(resolve, retryDelays[attempt]));
    }
    const error = new Error('TESTNET_PAYOUT_NOT_VERIFIED_AFTER_SUBMISSION'); error.status = 503; throw error;
  }

  // Perform all read-only Horizon preflight and transaction construction before
  // claiming the one-time payout. A preflight outage therefore leaves the run
  // fee_paid and safely retryable; no uncertain state is created before submit.
  async function prepareReadinessPayout(run) {
    const keypair = payoutKeypair();
    const source = keypair.publicKey();
    const memoText = clean(run.payout_memo);
    const wallet = clean(run.wallet_address);
    const amount = numeric(run.requested_amount);
    if (!memoText || amount !== AMOUNT || !StellarSdk.StrKey.isValidEd25519PublicKey(wallet)) {
      throw new Error('READINESS_TEST_FIELDS_REQUIRED');
    }
    const expected = { wallet_address: wallet, amount: amount };
    const existing = await findPayoutByMemo(source, memoText, expected);
    if (existing) {
      return { source, memoText, expected, existing, transaction: null };
    }

    let transaction;
    try {
      const account = await horizon.loadAccount(source);
      const baseFee = await horizon.fetchBaseFee();
      transaction = new StellarSdk.TransactionBuilder(account, {
        fee: String(baseFee),
        networkPassphrase: 'Pi Testnet'
      })
        .addOperation(StellarSdk.Operation.payment({
          destination: wallet,
          asset: StellarSdk.Asset.native(),
          amount: amount.toFixed(7)
        }))
        .addMemo(StellarSdk.Memo.text(memoText))
        .setTimeout(180)
        .build();
      transaction.sign(keypair);
    } catch (_) {
      const error = new Error('STELLAR_PAYOUT_PREPARATION_FAILED');
      error.status = 503;
      throw error;
    }
    return { source, memoText, expected, existing: null, transaction };
  }

  // This function is called only after the DB compare-and-set claim succeeds.
  // If submitTransaction is uncertain, the run is moved to reconciliation-only.
  async function submitReadinessPayout(prepared) {
    if (!prepared || !prepared.source || !prepared.memoText || !prepared.expected) {
      throw new Error('READINESS_TEST_PAYOUT_PLAN_INVALID');
    }
    if (prepared.existing) {
      return {
        txid: clean(prepared.existing.hash).toLowerCase(),
        memo: prepared.memoText,
        already_submitted: true
      };
    }
    if (!prepared.transaction) throw new Error('READINESS_TEST_PAYOUT_PLAN_INVALID');
    let submitted;
    try { submitted = await horizon.submitTransaction(prepared.transaction); }
    catch (_) { throw new Error('STELLAR_PAYOUT_SUBMISSION_FAILED'); }
    const txid = clean(submitted && submitted.hash).toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(txid)) throw new Error('TESTNET_PAYOUT_SUBMITTED_TXID_INVALID');
    const verified = await verifySubmittedPayout(prepared.source, prepared.memoText, prepared.expected, txid);
    return { txid: clean(verified.hash).toLowerCase(), memo: prepared.memoText, already_submitted: false };
  }

  async function runRpc(name, args, errorCode) {
    const { data, error } = await supabase.rpc(name, args);
    if (error || !data || data.success !== true || data.network !== NETWORK) {
      throw new Error(errorCode || 'READINESS_TEST_RPC_FAILED');
    }
    return data;
  }

  router.post('/admin/withdrawal-readiness-test/status', async (req, res) => {
    try {
      const admin = await getSuperAdmin(req);
      const [runBundle, policyResult] = await Promise.all([
        getRunBundle(admin.id),
        supabase.from('testnet_global_treasury_policy')
          .select('active,withdrawal_enabled,network')
          .eq('singleton_id', 1).eq('network', NETWORK).maybeSingle()
      ]);
      if (policyResult.error || !policyResult.data) throw new Error('READINESS_TEST_RUN_READ_FAILED');
      return res.json({
        success: true,
        network: NETWORK,
        withdrawals_enabled: policyResult.data.withdrawal_enabled === true,
        treasury_active: policyResult.data.active === true,
        run: runBundle.run,
        assessment: runBundle.assessment
      });
    } catch (error) { return sendError(res, error); }
  });

  router.post('/admin/withdrawal-readiness-test/prepare', async (req, res) => {
    try {
      const { admin, piUser } = await requireAdminPiIdentity(req);
      if (!PI_API_CONFIGURED || !APP_WALLET) throw new Error('PI_API_CONFIGURATION_REQUIRED');
      payoutKeypair();
      const wallet = clean(req.body && req.body.walletAddress);
      if (!wallet || !StellarSdk.StrKey.isValidEd25519PublicKey(wallet)) throw new Error('READINESS_TEST_DESTINATION_INVALID');
      if (wallet === APP_WALLET) throw new Error('READINESS_TEST_DESTINATION_MUST_DIFFER_FROM_APP_WALLET');
      const memo = 'ALB-' + sha256(clean(piUser.uid) + ':' + wallet).slice(0, 24);
      const { data, error } = await supabase.rpc('create_testnet_withdrawal_readiness_run', {
        p_admin_session_id: admin.id,
        p_actor_pi_uid: clean(piUser.uid),
        p_wallet_address: wallet,
        p_pi_testnet_app_wallet: APP_WALLET,
        p_payout_memo: memo
      });
      if (error || !data || data.success !== true || data.network !== NETWORK || !data.run || !data.assessment) {
        const message = clean(error && error.message);
        const known = [
          'READINESS_TEST_ALREADY_BOUND_TO_DIFFERENT_ACTOR_OR_WALLET',
          'READINESS_TEST_EXPECTED_FEE_MUST_BE_0_01_PI',
          'READINESS_TEST_REQUIRES_WITHDRAWALS_PAUSED',
          'GLOBAL_TREASURY_WALLET_MISMATCH',
          'READINESS_TEST_PI_USER_NOT_REGISTERED'
        ];
        throw new Error(known.find((code) => message.includes(code)) || 'READINESS_TEST_PREPARE_FAILED');
      }
      if (Number(data.assessment.requested_amount) !== AMOUNT || Number(data.assessment.fee_amount) !== EXPECTED_FEE ||
          data.assessment.fee_status !== 'payment_pending' && data.assessment.fee_status !== 'paid') {
        throw new Error('READINESS_TEST_FEE_NOT_READY');
      }
      return res.status(201).json({
        success: true,
        network: NETWORK,
        run: data.run,
        fee: {
          assessment_id: data.assessment.id,
          amount: Number(data.assessment.fee_amount),
          requested_amount: Number(data.assessment.requested_amount),
          recipient_amount: Number(data.assessment.recipient_amount),
          sender_total_debit: Number(data.assessment.sender_total_debit),
          fee_status: data.assessment.fee_status
        },
        already_prepared: data.already_prepared === true
      });
    } catch (error) { return sendError(res, error); }
  });

  router.post('/admin/withdrawal-readiness-test/approve', async (req, res) => {
    try {
      const { admin, piUser } = await requireAdminPiIdentity(req);
      const bundle = await getRunBundle(admin.id);
      if (!bundle.run || !bundle.assessment) throw new Error('READINESS_TEST_RUN_NOT_FOUND');
      const assessmentId = clean(req.body && req.body.assessmentId);
      const paymentId = clean(req.body && req.body.paymentId);
      if (!assessmentId || assessmentId !== clean(bundle.run.fee_assessment_id) || !paymentId) throw new Error('READINESS_TEST_FIELDS_REQUIRED');
      const assessment = bundle.assessment;
      if (clean(assessment.actor_pi_uid) !== clean(piUser.uid) || clean(bundle.run.actor_pi_uid) !== clean(piUser.uid)) throw new Error('FEE_ASSESSMENT_ACTOR_MISMATCH');
      if (assessment.fee_status === 'paid') {
        if (clean(assessment.fee_payment_id) !== paymentId) throw new Error('FEE_ALREADY_PAID_DIFFERENT_PAYMENT');
        return res.json({ success: true, network: NETWORK, payment_id: paymentId, approved: true, already_paid: true });
      }
      if (assessment.fee_status !== 'payment_pending') throw new Error('FEE_PAYMENT_NOT_PENDING');
      let payment = await getPiPayment(paymentId);
      validateFeePayment(payment, assessment, piUser, false);
      await reserveFeePaymentAttempt(assessment, piUser.uid, paymentId);
      if (!developerApproved(payment)) payment = await approvePiPayment(paymentId);
      validateFeePayment(payment, assessment, piUser, false);
      if (!developerApproved(payment)) throw new Error('PI_PAYMENT_NOT_APPROVED');
      await markFeePaymentAttemptApproved(assessment, piUser.uid, paymentId);
      return res.json({ success: true, network: NETWORK, payment_id: paymentId, approved: true, assessment_id: assessment.id });
    } catch (error) { return sendError(res, error); }
  });

  router.post('/admin/withdrawal-readiness-test/complete', async (req, res) => {
    try {
      const { admin, piUser } = await requireAdminPiIdentity(req);
      const bundle = await getRunBundle(admin.id);
      if (!bundle.run || !bundle.assessment) throw new Error('READINESS_TEST_RUN_NOT_FOUND');
      const assessment = bundle.assessment;
      const assessmentId = clean(req.body && req.body.assessmentId);
      const paymentId = clean(req.body && req.body.paymentId);
      const txid = clean(req.body && req.body.txid).toLowerCase();
      if (!assessmentId || assessmentId !== clean(bundle.run.fee_assessment_id) || !paymentId || !/^[a-f0-9]{64}$/.test(txid)) {
        throw new Error('READINESS_TEST_FIELDS_REQUIRED');
      }
      if (clean(assessment.actor_pi_uid) !== clean(piUser.uid) || clean(bundle.run.actor_pi_uid) !== clean(piUser.uid)) throw new Error('FEE_ASSESSMENT_ACTOR_MISMATCH');
      let payment = await getPiPayment(paymentId);
      validateFeePayment(payment, assessment, piUser, false);

      if (assessment.fee_status === 'paid') {
        if (clean(assessment.fee_payment_id) !== paymentId || clean(assessment.fee_payment_txid).toLowerCase() !== txid ||
            !developerCompleted(payment) || !transactionVerified(payment) || paymentTxid(payment).toLowerCase() !== txid) {
          throw new Error('FEE_ALREADY_PAID_DIFFERENT_PAYMENT');
        }
        const run = await markReadinessFeePaid(admin, bundle.run, assessment, piUser, paymentId, txid);
        return res.json({ success: true, network: NETWORK, fee_paid: true, already_paid: true, run });
      }

      if (assessment.fee_status !== 'payment_pending') throw new Error('FEE_PAYMENT_NOT_PENDING');
      await reserveFeePaymentAttempt(assessment, piUser.uid, paymentId);
      if (!developerApproved(payment)) payment = await approvePiPayment(paymentId);
      validateFeePayment(payment, assessment, piUser, false);
      if (!developerApproved(payment)) throw new Error('PI_PAYMENT_NOT_APPROVED');
      await markFeePaymentAttemptApproved(assessment, piUser.uid, paymentId);
      if (!developerCompleted(payment)) payment = await completePiPayment(paymentId, txid);
      else payment = await getPiPayment(paymentId);
      validateFeePayment(payment, assessment, piUser, false);
      if (!developerCompleted(payment)) throw new Error('PI_PAYMENT_NOT_COMPLETED');
      if (!transactionVerified(payment)) throw new Error('PI_PAYMENT_TRANSACTION_NOT_VERIFIED');
      if (paymentTxid(payment).toLowerCase() !== txid) throw new Error('PI_PAYMENT_TXID_MISMATCH');

      await markPlatformFeePaid(assessment, piUser.uid, paymentId, txid);
      const run = await markReadinessFeePaid(admin, bundle.run, assessment, piUser, paymentId, txid);
      return res.json({ success: true, network: NETWORK, fee_paid: true, assessment_id: assessment.id, payment_id: paymentId, txid, run });
    } catch (error) { return sendError(res, error); }
  });

  router.post('/admin/withdrawal-readiness-test/cancel', async (req, res) => {
    try {
      const { admin, piUser } = await requireAdminPiIdentity(req);
      const bundle = await getRunBundle(admin.id);
      if (!bundle.run || !bundle.assessment) throw new Error('READINESS_TEST_RUN_NOT_FOUND');
      const paymentId = clean(req.body && req.body.paymentId);
      const assessmentId = clean(req.body && req.body.assessmentId);
      if (!paymentId || assessmentId !== clean(bundle.run.fee_assessment_id)) throw new Error('READINESS_TEST_FIELDS_REQUIRED');
      const assessment = bundle.assessment;
      const payment = await getPiPayment(paymentId);
      validateFeePayment(payment, assessment, piUser, true);
      const status = payment && payment.status || {};
      if (status.cancelled !== true && status.user_cancelled !== true) throw new Error('PI_PAYMENT_NOT_CONFIRMED_CANCELLED');
      const attempt = await cancelFeePaymentAttempt(assessment, piUser.uid, paymentId);
      return res.json({ success: true, network: NETWORK, cancelled: true, attempt_status: attempt.status });
    } catch (error) { return sendError(res, error); }
  });

  router.post('/admin/withdrawal-readiness-test/payout', async (req, res) => {
    try {
      const admin = await getSuperAdmin(req);
      payoutKeypair();
      const bundle = await getRunBundle(admin.id);
      if (!bundle.run || !bundle.assessment) throw new Error('READINESS_TEST_RUN_NOT_FOUND');
      const run = bundle.run;
      if (run.status === 'reconciled') return res.json({ success: true, network: NETWORK, already_reconciled: true, run });
      if (['payout_processing','payout_uncertain','payout_submitted'].includes(clean(run.status))) {
        throw new Error('READINESS_TEST_PAYOUT_RECONCILIATION_REQUIRED');
      }
      if (run.status !== 'fee_paid') throw new Error('READINESS_TEST_FEE_MUST_BE_PAID_BEFORE_PAYOUT');

      // Read-only Horizon lookup + account loading + transaction signing occur
      // before the atomic DB claim. Only submitTransaction runs after claim.
      const payoutPlan = await prepareReadinessPayout(run);
      const claim = await runRpc('claim_testnet_withdrawal_readiness_payout', {
        p_admin_session_id: admin.id,
        p_run_id: run.id
      }, 'READINESS_TEST_PAYOUT_CLAIM_FAILED');
      const claimed = claim.run;
      if (!claimed || claimed.status !== 'payout_processing') throw new Error('READINESS_TEST_PAYOUT_CLAIM_FAILED');

      let payout;
      try {
        payout = await submitReadinessPayout(payoutPlan);
      } catch (payoutError) {
        await supabase.rpc('mark_testnet_withdrawal_readiness_payout_uncertain', {
          p_admin_session_id: admin.id,
          p_run_id: run.id
        }).catch(() => null);
        const wrapped = new Error(clean(payoutError && payoutError.message) || 'STELLAR_PAYOUT_SUBMISSION_FAILED');
        wrapped.status = 502;
        throw wrapped;
      }

      const record = await runRpc('record_testnet_withdrawal_readiness_payout', {
        p_admin_session_id: admin.id,
        p_run_id: run.id,
        p_txid: payout.txid
      }, 'READINESS_TEST_PAYOUT_RECORD_FAILED');
      return res.json({
        success: true,
        network: NETWORK,
        payout: 'verified_on_horizon',
        txid: payout.txid,
        memo: payout.memo,
        existing_transfer_found_before_submit: payout.already_submitted === true,
        reconciliation_required: true,
        run: record.run
      });
    } catch (error) { return sendError(res, error); }
  });

  router.post('/admin/withdrawal-readiness-test/reconcile', async (req, res) => {
    try {
      const admin = await getSuperAdmin(req);
      const bundle = await getRunBundle(admin.id);
      if (!bundle.run) throw new Error('READINESS_TEST_RUN_NOT_FOUND');
      const run = bundle.run;
      if (run.status === 'reconciled') return res.json({ success: true, network: NETWORK, reconciled: true, payoutFound: true, run });
      if (!['payout_processing','payout_uncertain','payout_submitted'].includes(clean(run.status))) {
        throw new Error('READINESS_TEST_PAYOUT_NOT_RECONCILABLE');
      }
      const keypair = payoutKeypair();
      const found = await findPayoutByMemo(keypair.publicKey(), clean(run.payout_memo), {
        wallet_address: clean(run.wallet_address),
        amount: AMOUNT
      });
      if (!found) {
        return res.json({ success: true, network: NETWORK, reconciled: false, payoutFound: false, run, message: 'No verified matching Horizon payment was found. No payout was sent.' });
      }
      const txid = clean(found.hash).toLowerCase();
      const settled = await runRpc('complete_testnet_withdrawal_readiness_reconciliation', {
        p_admin_session_id: admin.id,
        p_run_id: run.id,
        p_txid: txid
      }, 'READINESS_TEST_RECONCILIATION_FAILED');
      return res.json({ success: true, network: NETWORK, reconciled: true, payoutFound: true, txid, run: settled.run });
    } catch (error) { return sendError(res, error); }
  });

  return router;
}

module.exports = createTestnetWithdrawalReadinessPayoutTestRouter;
