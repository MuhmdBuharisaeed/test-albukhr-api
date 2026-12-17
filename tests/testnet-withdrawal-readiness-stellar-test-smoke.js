'use strict';

// Static source-contract test. It does not call Pi, Horizon, Supabase or Render.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const router = fs.readFileSync(path.join(root, 'testnet-withdrawal-readiness-payout-test-router.js'), 'utf8');
const evidenceRouter = fs.readFileSync(path.join(root, 'testnet-withdrawal-readiness-evidence-router.js'), 'utf8');
const sql = fs.readFileSync(path.join(root, 'supabase/migrations/20261216225637_testnet_withdrawal_readiness_stellar_test_v1.sql'), 'utf8');
const claimCas = fs.readFileSync(path.join(root, 'supabase/migrations/20261216230819_testnet_withdrawal_readiness_claim_cas_v1.sql'), 'utf8');
const checks = [];
function check(label, fn) { fn(); checks.push(label); }

check('Readiness test is an independent router nested under the existing Super Admin evidence router', () => {
  assert.match(evidenceRouter, /require\(['"]\.\/testnet-withdrawal-readiness-payout-test-router['"]\)/);
  assert.match(evidenceRouter, /router\.use\(createTestnetWithdrawalReadinessPayoutTestRouter\(/);
});

check('Every test endpoint is present and Super Admin protected', () => {
  for (const route of ['/status', '/prepare', '/approve', '/complete', '/cancel', '/payout', '/reconcile']) {
    assert.ok(router.includes("router.post('/admin/withdrawal-readiness-test" + route + "'"), 'missing ' + route);
  }
  assert.match(router, /roles\.includes\('super_admin'\)/);
  assert.match(router, /x-testnet-admin-session/);
  assert.match(router, /\.eq\('network', NETWORK\)/);
});

check('Testnet-only identity and platform payment validation remain server-side', () => {
  assert.match(router, /https:\/\/api\.minepi\.com\/v2/);
  assert.match(router, /piApiBase \+ '\/me'/);
  assert.match(router, /direction\) !== 'user_to_app'/);
  assert.match(router, /fee_assessment_id/);
  assert.match(router, /metadata\.readiness_test !== true/);
  assert.match(router, /payment\.to_address\) !== APP_WALLET/);
  assert.match(router, /developerCompleted\(payment\)/);
  assert.match(router, /transactionVerified\(payment\)/);
});

check('Payout is fixed at 5 Pi and 0.01 Pi fee, using Pi Testnet Horizon only', () => {
  assert.match(router, /const AMOUNT = 5\.0000000/);
  assert.match(router, /const EXPECTED_FEE = 0\.0100000/);
  assert.match(router, /https:\/\/api\.testnet\.minepi\.com/);
  assert.match(router, /networkPassphrase: 'Pi Testnet'/);
  assert.match(router, /StellarSdk\.Asset\.native\(\)/);
  assert.match(router, /withdrawal_enabled/);
});

check('Read-only Horizon/account/transaction preparation happens before claim; only submit runs after claim', () => {
  assert.match(router, /async function prepareReadinessPayout\(/);
  assert.match(router, /async function submitReadinessPayout\(prepared\)/);
  const payoutRoute = router.slice(router.indexOf("router.post('/admin/withdrawal-readiness-test/payout'"), router.indexOf("router.post('/admin/withdrawal-readiness-test/reconcile'"));
  const preflightAt = payoutRoute.indexOf('await prepareReadinessPayout(run)');
  const claimAt = payoutRoute.indexOf('claim_testnet_withdrawal_readiness_payout');
  const submitAt = payoutRoute.indexOf('await submitReadinessPayout(payoutPlan)');
  assert.ok(preflightAt >= 0 && claimAt > preflightAt && submitAt > claimAt);
  assert.match(router, /mark_testnet_withdrawal_readiness_payout_uncertain/);
  assert.match(router, /verifySubmittedPayout\(/);
  const reconcile = router.slice(router.indexOf("router.post('/admin/withdrawal-readiness-test/reconcile'"));
  assert.doesNotMatch(reconcile, /submitReadinessPayout\(/);
  assert.match(reconcile, /findPayoutByMemo\(/);
  assert.match(reconcile, /complete_testnet_withdrawal_readiness_reconciliation/);
});

check('The database payout claim is a single-use atomic fee_paid -> payout_processing compare-and-set', () => {
  assert.match(claimCas, /FOR UPDATE/);
  assert.match(claimCas, /v_run\.status IS DISTINCT FROM 'fee_paid'/);
  assert.match(claimCas, /AND status = 'fee_paid'/);
  assert.match(claimCas, /READINESS_TEST_PAYOUT_ALREADY_CLAIMED/);
  assert.match(claimCas, /TO service_role/);
});

check('Database run is Testnet-only, one-time, fixed amount, and disabled-withdrawal gated', () => {
  assert.match(sql, /CHECK \(network = 'testnet'\)/);
  assert.match(sql, /UNIQUE \(network, test_key\)/);
  assert.match(sql, /CHECK \(requested_amount = 5\.0000000\)/);
  assert.match(sql, /v_policy\.withdrawal_enabled IS DISTINCT FROM false/);
  assert.match(sql, /'other_external_outflow'/);
  assert.match(sql, /'payment_pending'/);
});

check('Evidence certification must point at a reconciled actual readiness run and exact transaction references', () => {
  assert.match(sql, /READINESS_EVIDENCE_REQUIRES_RECONCILED_TEST_RUN/);
  assert.match(sql, /READINESS_EVIDENCE_FEE_TXID_MISMATCH/);
  assert.match(sql, /READINESS_EVIDENCE_PAYOUT_TXID_MISMATCH/);
  assert.match(sql, /r\.status = 'reconciled'/);
});

check('Direct run-table access is revoked and only service-role RPC execution is granted', () => {
  assert.match(sql, /ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /REVOKE ALL ON TABLE public\.testnet_withdrawal_readiness_runs FROM PUBLIC, anon, authenticated, service_role/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION public\.create_testnet_withdrawal_readiness_run/);
  assert.match(sql, /TO service_role/);
});

check('No normal withdrawal, staking, Mainnet or browser-storage path is added', () => {
  assert.doesNotMatch(router, /create_testnet_withdrawal_idempotent|claim_testnet_withdrawal\(/);
  assert.doesNotMatch(router, /horizon\.stellar\.org|stellar\.publicnode\.com/i);
  assert.doesNotMatch(router, /localStorage|sessionStorage/);
  assert.doesNotMatch(sql, /network\s*=\s*'mainnet'/i);
});

console.log(JSON.stringify({
  suite: 'testnet-withdrawal-readiness-stellar-test-smoke',
  result: 'PASS',
  assertions: checks.length,
  checks,
  real_pi_payments: false,
  real_stellar_payouts: false,
  database_writes: false
}, null, 2));
