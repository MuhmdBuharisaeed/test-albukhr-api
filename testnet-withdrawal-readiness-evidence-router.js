"use strict";

const express = require("express");
const crypto = require("crypto");
const createTestnetWithdrawalReadinessPayoutTestRouter = require("./testnet-withdrawal-readiness-payout-test-router");

/*
 * ALBUKHR TESTNET WITHDRAWAL READINESS EVIDENCE ROUTER v1.1
 * Mounted beneath the existing /staking Super Admin global-control router.
 * Mainnet and ordinary investor withdrawal paths are not changed.
 */
function createTestnetWithdrawalReadinessEvidenceRouter({
  supabase,
  piApiKey,
  piTestnetAppWallet = "",
  payoutWalletConfigured = false
}) {
  if (!supabase) throw new Error("SUPABASE_CLIENT_REQUIRED");

  const router = express.Router();
  const NETWORK = "testnet";
  const APP_WALLET = clean(piTestnetAppWallet);
  const PI_API_CONFIGURED = Boolean(clean(piApiKey));
  const PAYOUT_WALLET_CONFIGURED = payoutWalletConfigured === true;

  // Keep a2u_payout as the persisted evidence_key for backward compatibility.
  // The actual staker payout rail certified by this evidence is Stellar SDK.
  const EVIDENCE_KEYS = ["u2a_fee_payment", "a2u_payout", "reconciliation"];

  function clean(value) { return String(value == null ? "" : value).trim(); }
  function hashToken(token) { return crypto.createHash("sha256").update(token, "utf8").digest("hex"); }

  function sendError(res, error) {
    const code = clean(error && error.message) || "WITHDRAWAL_READINESS_REQUEST_FAILED";
    const status = {
      TESTNET_ADMIN_SESSION_REQUIRED: 401,
      TESTNET_ADMIN_SESSION_INVALID: 401,
      TESTNET_ADMIN_SESSION_REVOKED: 401,
      TESTNET_ADMIN_SESSION_EXPIRED: 401,
      TESTNET_ADMIN_SESSION_LOOKUP_FAILED: 500,
      GLOBAL_TRANSACTION_CONTROL_SUPER_ADMIN_REQUIRED: 403,
      WITHDRAWAL_READINESS_FIELDS_REQUIRED: 400,
      WITHDRAWAL_READINESS_REASON_REQUIRED: 400,
      WITHDRAWAL_READINESS_EVIDENCE_FIELDS_INCOMPLETE: 400,
      WITHDRAWAL_EVIDENCE_VERIFIER_NOT_ACTIVE_TESTNET_SUPER_ADMIN: 403,
      GLOBAL_WITHDRAWAL_READINESS_EVIDENCE_INCOMPLETE: 409,
      GLOBAL_WITHDRAWALS_MUST_BE_PAUSED_BEFORE_EVIDENCE_CHANGE: 409,
      GLOBAL_TREASURY_NOT_READY: 409,
      GLOBAL_TREASURY_CONFIGURATION_INCOMPLETE: 409,
      GLOBAL_TREASURY_WALLET_MISMATCH: 409,
      GLOBAL_TREASURY_PAYMENT_RAILS_NOT_READY: 409,
      GLOBAL_TREASURY_PAYOUT_WALLET_NOT_READY: 409,
      WITHDRAWAL_READINESS_STATUS_READ_FAILED: 500,
      WITHDRAWAL_READINESS_RPC_FAILED: 500
    };
    const messages = {
      TESTNET_ADMIN_SESSION_REQUIRED: "A valid Testnet Super Admin session is required.",
      TESTNET_ADMIN_SESSION_INVALID: "The Testnet admin session is invalid.",
      TESTNET_ADMIN_SESSION_REVOKED: "The Testnet admin session has been revoked.",
      TESTNET_ADMIN_SESSION_EXPIRED: "The Testnet admin session has expired.",
      GLOBAL_TRANSACTION_CONTROL_SUPER_ADMIN_REQUIRED: "Only a Testnet Super Admin may certify evidence or change Withdrawals.",
      WITHDRAWAL_READINESS_FIELDS_REQUIRED: "Select one of the three required evidence categories and provide all evidence references.",
      WITHDRAWAL_READINESS_REASON_REQUIRED: "Enter an audit reason between 10 and 500 characters.",
      WITHDRAWAL_READINESS_EVIDENCE_FIELDS_INCOMPLETE: "The evidence references, SHA-256 digest, or commit SHAs are incomplete or invalid.",
      WITHDRAWAL_EVIDENCE_VERIFIER_NOT_ACTIVE_TESTNET_SUPER_ADMIN: "The evidence verifier must be an active Testnet Super Admin session.",
      GLOBAL_WITHDRAWAL_READINESS_EVIDENCE_INCOMPLETE: "Withdrawals cannot be activated until all three real Testnet evidence records are certified.",
      GLOBAL_WITHDRAWALS_MUST_BE_PAUSED_BEFORE_EVIDENCE_CHANGE: "Pause Withdrawals before changing or replacing certified evidence.",
      GLOBAL_TREASURY_NOT_READY: "Activate and validate Global Treasury before enabling Withdrawals.",
      GLOBAL_TREASURY_CONFIGURATION_INCOMPLETE: "Global Treasury configuration is incomplete.",
      GLOBAL_TREASURY_WALLET_MISMATCH: "The configured Testnet treasury wallet does not match the API Testnet app wallet.",
      GLOBAL_TREASURY_PAYMENT_RAILS_NOT_READY: "Pi API configuration or fee ledger tables are not ready.",
      GLOBAL_TREASURY_PAYOUT_WALLET_NOT_READY: "The Testnet payout keypair is missing, invalid, or does not match the configured Testnet app wallet."
    };
    return res.status(status[code] || 500).json({
      success: false,
      network: NETWORK,
      error: code,
      message: messages[code] || "The Testnet Withdrawal readiness request failed. No success is assumed."
    });
  }

  async function getSuperAdmin(req) {
    const token = clean(req.get("x-testnet-admin-session"));
    if (!token) throw new Error("TESTNET_ADMIN_SESSION_REQUIRED");
    const { data, error } = await supabase
      .from("testnet_admin_sessions")
      .select("id,admin_user_id,email,roles,network,expires_at,revoked_at")
      .eq("session_hash", hashToken(token))
      .eq("network", NETWORK)
      .maybeSingle();
    if (error) throw new Error("TESTNET_ADMIN_SESSION_LOOKUP_FAILED");
    if (!data) throw new Error("TESTNET_ADMIN_SESSION_INVALID");
    if (data.revoked_at) throw new Error("TESTNET_ADMIN_SESSION_REVOKED");
    if (!data.expires_at || new Date(data.expires_at).getTime() <= Date.now()) throw new Error("TESTNET_ADMIN_SESSION_EXPIRED");
    const roles = Array.isArray(data.roles) ? data.roles.map(clean) : [];
    if (!roles.includes("super_admin")) throw new Error("GLOBAL_TRANSACTION_CONTROL_SUPER_ADMIN_REQUIRED");
    return Object.assign({}, data, { roles });
  }

  function isCertified(item) {
    return Boolean(item && item.status === "verified" && item.environment === NETWORK &&
      item.test_result === "passed" && clean(item.test_run_reference).length >= 8 &&
      /^[0-9a-f]{40}$/i.test(clean(item.frontend_commit_sha)) &&
      /^[0-9a-f]{40}$/i.test(clean(item.api_commit_sha)) &&
      clean(item.testnet_transaction_reference).length >= 8 &&
      clean(item.evidence_reference).length >= 8 &&
      /^[0-9a-f]{64}$/i.test(clean(item.evidence_sha256)) &&
      Boolean(item.verified_by_admin_session_id) && Boolean(item.verified_at));
  }

  async function readStatus() {
    const [policyResult, evidenceResult, feeAssessmentProbe, feeLedgerProbe] = await Promise.all([
      supabase.from("testnet_global_treasury_policy")
        .select("singleton_id,network,active,withdrawal_enabled,treasury_wallet,minimum_project_liquidity,fee_tier_size,fee_per_tier,sub_tier_fee_free_count,sub_tier_fee_after_quota,minimum_staker_withdrawal,business_day_timezone")
        .eq("singleton_id", 1).eq("network", NETWORK).maybeSingle(),
      supabase.rpc("get_testnet_withdrawal_readiness_evidence"),
      supabase.from("testnet_outflow_fee_assessments").select("id").limit(1),
      supabase.from("testnet_platform_fee_ledger").select("id").limit(1)
    ]);
    if (policyResult.error || !policyResult.data || evidenceResult.error || !evidenceResult.data || feeAssessmentProbe.error || feeLedgerProbe.error) {
      throw new Error("WITHDRAWAL_READINESS_STATUS_READ_FAILED");
    }
    const payload = evidenceResult.data;
    if (payload.network !== NETWORK || payload.success !== true || !Array.isArray(payload.evidence)) {
      throw new Error("WITHDRAWAL_READINESS_STATUS_READ_FAILED");
    }
    const evidenceByKey = new Map(payload.evidence.map((item) => [clean(item.evidence_key), item]));
    const labels = {
      u2a_fee_payment: "U2A fee payment",
      a2u_payout: "Stellar SDK payout",
      reconciliation: "Payout reconciliation"
    };
    const checks = EVIDENCE_KEYS.map((key) => {
      const item = evidenceByKey.get(key);
      const ready = isCertified(item);
      return {
        key,
        label: labels[key],
        ready,
        detail: ready
          ? "Certified Testnet evidence with transaction reference, commit SHAs and reviewed evidence digest."
          : "Missing or uncertified. A real Pi Testnet transaction and reviewed evidence record are required; mock/CI-only proof does not qualify.",
        evidence: item ? {
          status: item.status,
          testnet_transaction_reference: item.testnet_transaction_reference || null,
          verified_at: item.verified_at || null,
          evidence_reference: item.evidence_reference || null
        } : null
      };
    });
    const evidenceReady = checks.every((item) => item.ready);
    const policy = policyResult.data;
    const treasuryActive = policy.active === true;
    const walletMatches = Boolean(clean(policy.treasury_wallet) && APP_WALLET && clean(policy.treasury_wallet) === APP_WALLET);
    const feeConfigReady = Number(policy.minimum_project_liquidity) >= 100 &&
      Number(policy.fee_tier_size) > 0 && Number(policy.fee_per_tier) >= 0 &&
      Number.isInteger(Number(policy.sub_tier_fee_free_count)) && Number(policy.sub_tier_fee_free_count) >= 0 &&
      Number(policy.sub_tier_fee_after_quota) >= 0 && Number(policy.minimum_staker_withdrawal) > 0 &&
      clean(policy.business_day_timezone) === "Africa/Lagos";
    const baseChecks = [
      { key: "treasury_active", label: "Global Treasury is active", ready: treasuryActive, detail: treasuryActive ? "Global Treasury is active." : "Activate Global Treasury first." },
      { key: "pi_api", label: "Pi Testnet API and app wallet", ready: PI_API_CONFIGURED && Boolean(APP_WALLET), detail: PI_API_CONFIGURED && APP_WALLET ? "Testnet API and app wallet are configured." : "PI_API_KEY or PI_TESTNET_APP_WALLET is missing." },
      { key: "payout_wallet", label: "Testnet payout wallet is configured and validated", ready: PAYOUT_WALLET_CONFIGURED, detail: PAYOUT_WALLET_CONFIGURED ? "The backend validated the Testnet payout keypair." : "Payout keypair is missing, invalid, or does not match the configured Testnet app wallet." },
      { key: "wallet_match", label: "Treasury wallet matches Testnet app wallet", ready: walletMatches, detail: walletMatches ? "The configured wallet matches." : "The wallet is missing or does not match." },
      { key: "fee_config", label: "Global liquidity and fee configuration", ready: feeConfigReady, detail: feeConfigReady ? "Global liquidity, fee schedule and Lagos business-day settings are populated." : "One or more fee/liquidity settings are incomplete." },
      { key: "fee_tables", label: "Outflow fee assessment and ledger tables", ready: true, detail: "Both Testnet fee tables are accessible." }
    ];
    const enabled = policy.withdrawal_enabled === true;
    const ready = evidenceReady && baseChecks.every((item) => item.ready);
    return {
      success: true,
      network: NETWORK,
      withdrawals: {
        enabled,
        ready,
        evidence_ready: evidenceReady,
        can_enable: ready && !enabled,
        can_disable: enabled,
        checks: baseChecks.concat(checks),
        evidence: EVIDENCE_KEYS.map((key) => {
          const item = evidenceByKey.get(key);
          return item ? {
            evidence_key: key, status: item.status,
            test_run_reference: item.test_run_reference || null,
            frontend_commit_sha: item.frontend_commit_sha || null,
            api_commit_sha: item.api_commit_sha || null,
            testnet_transaction_reference: item.testnet_transaction_reference || null,
            evidence_reference: item.evidence_reference || null,
            evidence_sha256: item.evidence_sha256 || null,
            verified_at: item.verified_at || null
          } : { evidence_key: key, status: "missing" };
        })
      }
    };
  }

  router.post("/admin/withdrawal-readiness/status", async (req, res) => {
    try { await getSuperAdmin(req); return res.json(await readStatus()); }
    catch (error) { console.error("[TESTNET WITHDRAWAL READINESS STATUS]", clean(error && error.message)); return sendError(res, error); }
  });

  router.post("/admin/withdrawal-readiness/certify", async (req, res) => {
    try {
      const admin = await getSuperAdmin(req);
      const body = req.body || {};
      const evidenceKey = clean(body.evidenceKey).toLowerCase();
      const testRunReference = clean(body.testRunReference);
      const frontendCommitSha = clean(body.frontendCommitSha).toLowerCase();
      const apiCommitSha = clean(body.apiCommitSha).toLowerCase();
      const transactionReference = clean(body.testnetTransactionReference);
      const evidenceReference = clean(body.evidenceReference);
      const evidenceSha256 = clean(body.evidenceSha256).toLowerCase();
      if (!EVIDENCE_KEYS.includes(evidenceKey)) throw new Error("WITHDRAWAL_READINESS_FIELDS_REQUIRED");
      if (testRunReference.length < 8 || !/^[0-9a-f]{40}$/.test(frontendCommitSha) ||
          !/^[0-9a-f]{40}$/.test(apiCommitSha) || transactionReference.length < 8 ||
          evidenceReference.length < 8 || !/^[0-9a-f]{64}$/.test(evidenceSha256)) {
        throw new Error("WITHDRAWAL_READINESS_EVIDENCE_FIELDS_INCOMPLETE");
      }
      const { data, error } = await supabase.rpc("record_testnet_withdrawal_readiness_evidence", {
        p_admin_session_id: admin.id,
        p_evidence_key: evidenceKey,
        p_test_run_reference: testRunReference,
        p_frontend_commit_sha: frontendCommitSha,
        p_api_commit_sha: apiCommitSha,
        p_testnet_transaction_reference: transactionReference,
        p_evidence_reference: evidenceReference,
        p_evidence_sha256: evidenceSha256
      });
      if (error || !data || data.success !== true || data.network !== NETWORK) {
        const message = clean(error && error.message);
        const known = [
          "WITHDRAWAL_EVIDENCE_VERIFIER_NOT_ACTIVE_TESTNET_SUPER_ADMIN",
          "WITHDRAWAL_READINESS_EVIDENCE_FIELDS_INCOMPLETE",
          "GLOBAL_WITHDRAWALS_MUST_BE_PAUSED_BEFORE_EVIDENCE_CHANGE",
          "READINESS_EVIDENCE_REQUIRES_RECONCILED_TEST_RUN",
          "READINESS_EVIDENCE_FEE_TXID_MISMATCH",
          "READINESS_EVIDENCE_PAYOUT_TXID_MISMATCH"
        ];
        throw new Error(known.find((code) => message.includes(code)) || "WITHDRAWAL_READINESS_RPC_FAILED");
      }
      return res.json({ success: true, network: NETWORK, result: data, status: await readStatus() });
    } catch (error) { console.error("[TESTNET WITHDRAWAL READINESS CERTIFY]", clean(error && error.message)); return sendError(res, error); }
  });

  router.post("/admin/withdrawal-readiness/enablement", async (req, res) => {
    try {
      const admin = await getSuperAdmin(req);
      const enabled = req.body && req.body.enabled;
      const reason = clean(req.body && req.body.reason);
      if (typeof enabled !== "boolean") throw new Error("WITHDRAWAL_READINESS_FIELDS_REQUIRED");
      if (reason.length < 10 || reason.length > 500) throw new Error("WITHDRAWAL_READINESS_REASON_REQUIRED");
      const status = await readStatus();
      if (enabled && !status.withdrawals.ready) throw new Error("GLOBAL_WITHDRAWAL_READINESS_EVIDENCE_INCOMPLETE");
      const { data, error } = await supabase.rpc("set_testnet_global_transaction_control", {
        p_admin_session_id: admin.id,
        p_control: "withdrawals",
        p_enabled: enabled,
        p_reason: reason,
        p_pi_testnet_app_wallet: APP_WALLET || null,
        p_pi_api_configured: PI_API_CONFIGURED,
        p_payout_wallet_configured: PAYOUT_WALLET_CONFIGURED
      });
      if (error || !data || data.success !== true) {
        const message = clean(error && error.message);
        const known = [
          "GLOBAL_WITHDRAWAL_READINESS_EVIDENCE_INCOMPLETE",
          "GLOBAL_TREASURY_NOT_READY", "GLOBAL_TREASURY_CONFIGURATION_INCOMPLETE",
          "GLOBAL_TREASURY_WALLET_MISMATCH", "GLOBAL_TREASURY_PAYMENT_RAILS_NOT_READY",
          "GLOBAL_TREASURY_PAYOUT_WALLET_NOT_READY"
        ];
        throw new Error(known.find((code) => message.includes(code)) || "WITHDRAWAL_READINESS_RPC_FAILED");
      }
      return res.json({ success: true, network: NETWORK, result: data, status: await readStatus() });
    } catch (error) { console.error("[TESTNET WITHDRAWAL READINESS ENABLEMENT]", clean(error && error.message)); return sendError(res, error); }
  });

  // One-time Super Admin-only controlled Testnet path. It does not enable
  // investor withdrawals and refuses to run when withdrawal_enabled is TRUE.
  router.use(createTestnetWithdrawalReadinessPayoutTestRouter({
    supabase,
    piApiKey,
    piTestnetAppWallet: APP_WALLET,
    payoutWalletConfigured: PAYOUT_WALLET_CONFIGURED
  }));

  return router;
}

module.exports = createTestnetWithdrawalReadinessEvidenceRouter;
