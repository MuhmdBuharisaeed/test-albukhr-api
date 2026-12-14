'use strict';

// Static source-contract checks only. No network calls and no database writes.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const apiRoot = path.resolve(__dirname, '..');
const packRoot = path.resolve(apiRoot, '..');
const sql = fs.readFileSync(path.join(apiRoot, 'supabase/migrations/20261214120000_testnet_withdrawal_readiness_evidence_gate_v1.sql'), 'utf8');
const api = fs.readFileSync(path.join(apiRoot, 'testnet-withdrawal-readiness-evidence-router.js'), 'utf8');
const frontendCandidates = [
  path.join(packRoot, 'Frontend/js/testnet-withdrawal-readiness-evidence-admin.js'),
  process.env.ALBKHR_FRONTEND_ROOT
    ? path.join(path.resolve(process.env.ALBKHR_FRONTEND_ROOT), 'js/testnet-withdrawal-readiness-evidence-admin.js')
    : null,
  path.resolve(apiRoot, '../test-albukhr-app/js/testnet-withdrawal-readiness-evidence-admin.js')
].filter(Boolean);
const frontendPath = frontendCandidates.find((candidate) => fs.existsSync(candidate));
if (!frontendPath) {
  throw new Error('Frontend evidence UI not found. Run from the integration pack or set ALBKHR_FRONTEND_ROOT to the test-albukhr-app repository root.');
}
const ui = fs.readFileSync(frontendPath, 'utf8');
const serverIntegration = fs.readFileSync(path.join(apiRoot, 'integration/server.js-additions.txt'), 'utf8');
const uiIntegration = fs.readFileSync(path.join(packRoot, 'Frontend/integration/dashboard-script-tag.txt'), 'utf8');
const checks = [];

function check(label, fn) {
  fn();
  checks.push(label);
}

check('Evidence migration is Testnet-only and waits for the existing withdrawal-control migration', () => {
  assert.match(sql, /TESTNET ONLY/);
  assert.match(sql, /withdrawal control migration must be applied first/);
  assert.match(sql, /WHERE singleton_id = 1 AND network = 'testnet'/);
  assert.match(sql, /CHECK \(network = 'testnet'\)/);
});

check('Exactly three evidence categories exist and begin pending', () => {
  for (const key of ['u2a_fee_payment', 'a2u_payout', 'reconciliation']) assert.ok(sql.includes(`'${key}'`));
  assert.match(sql, /UNIQUE \(network, evidence_key\)/);
  assert.match(sql, /status text NOT NULL DEFAULT 'pending'/);
  assert.match(sql, /\('testnet', 'u2a_fee_payment', 'pending', 'testnet'\)/);
  assert.match(sql, /\('testnet', 'a2u_payout', 'pending', 'testnet'\)/);
  assert.match(sql, /\('testnet', 'reconciliation', 'pending', 'testnet'\)/);
});

check('Certification requires Testnet result, actual transaction reference, commit SHAs and evidence digest', () => {
  assert.match(sql, /environment IS DISTINCT FROM 'testnet'/);
  assert.match(sql, /test_result IS DISTINCT FROM 'passed'/);
  assert.match(sql, /testnet_transaction_reference/);
  assert.match(sql, /frontend_commit_sha ~ '\^\[0-9a-fA-F\]\{40\}\$'/);
  assert.match(sql, /api_commit_sha ~ '\^\[0-9a-fA-F\]\{40\}\$'/);
  assert.match(sql, /evidence_sha256 ~ '\^\[0-9a-fA-F\]\{64\}\$'/);
  assert.match(sql, /verified_by_admin_session_id IS NOT NULL/);
  assert.match(sql, /verified_at IS NOT NULL/);
});

check('Evidence verifier must be an active Testnet Super Admin session', () => {
  assert.match(sql, /s\.network = 'testnet'/);
  assert.match(sql, /s\.revoked_at IS NULL/);
  assert.match(sql, /s\.expires_at > now\(\)/);
  assert.match(sql, /'super_admin' = ANY\(s\.roles\)/);
});

check('Evidence cannot be changed while Withdrawals are active', () => {
  assert.match(sql, /v_withdrawals_enabled IS DISTINCT FROM false/);
  assert.match(sql, /GLOBAL_WITHDRAWALS_MUST_BE_PAUSED_BEFORE_EVIDENCE_CHANGE/);
  assert.match(sql, /FOR SHARE/);
  assert.match(sql, /v_withdrawals_enabled IS DISTINCT FROM false/);
});

check('Evidence table and audit history are not directly accessible to browser or service_role', () => {
  assert.match(sql, /ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /REVOKE ALL ON TABLE public\.testnet_withdrawal_readiness_evidence[\s\S]*FROM PUBLIC, anon, authenticated/);
  assert.match(sql, /testnet_withdrawal_readiness_evidence_audit[\s\S]*FROM PUBLIC, anon, authenticated, service_role/);
  assert.match(sql, /has_table_privilege\('service_role', 'public\.testnet_withdrawal_readiness_evidence_audit', 'DELETE'\)/);
});

check('Only narrow service_role RPCs can read and certify evidence', () => {
  assert.match(sql, /get_testnet_withdrawal_readiness_evidence\(\)/);
  assert.match(sql, /record_testnet_withdrawal_readiness_evidence/);
  assert.match(sql, /TO service_role/);
  assert.match(api, /supabase\.rpc\('get_testnet_withdrawal_readiness_evidence'\)/);
  assert.match(api, /supabase\.rpc\('record_testnet_withdrawal_readiness_evidence'/);
});

check('Database activation RPC and direct policy updates are both fail-closed', () => {
  assert.match(sql, /assert_testnet_withdrawal_readiness_evidence/);
  assert.match(sql, /GLOBAL_WITHDRAWAL_READINESS_EVIDENCE_INCOMPLETE/);
  assert.match(sql, /CREATE TRIGGER testnet_withdrawal_policy_activation_evidence_guard/);
  assert.match(sql, /BEFORE INSERT OR UPDATE OF withdrawal_enabled/);
});

check('API endpoints authenticate the active Testnet Super Admin and use only Testnet network', () => {
  assert.match(api, /const NETWORK = 'testnet'/);
  assert.match(api, /\.eq\('network', NETWORK\)/);
  assert.match(api, /\.eq\('session_hash', hashToken\(token\)\)/);
  assert.match(api, /data\.revoked_at/);
  assert.match(api, /data\.expires_at/);
  assert.match(api, /roles\.includes\('super_admin'\)/);
});

check('API exposes separate status, certification and enablement endpoints', () => {
  assert.match(api, /\/admin\/withdrawal-readiness\/status/);
  assert.match(api, /\/admin\/withdrawal-readiness\/certify/);
  assert.match(api, /\/admin\/withdrawal-readiness\/enablement/);
  assert.match(api, /p_control: 'withdrawals'/);
});

check('API does not write directly to evidence tables', () => {
  assert.doesNotMatch(api, /\.from\('testnet_withdrawal_readiness_evidence'\)\s*\.insert/);
  assert.doesNotMatch(api, /\.from\('testnet_withdrawal_readiness_evidence'\)\s*\.update/);
});

check('Admin UI is Testnet-host and Super Admin restricted, with the three evidence categories', () => {
  assert.match(ui, /test\.albukhr\.com/);
  assert.match(ui, /env\.isTestnet\(\)/);
  assert.match(ui, /super_admin/);
  assert.match(ui, /u2a_fee_payment/);
  assert.match(ui, /a2u_payout/);
  assert.match(ui, /reconciliation/);
});

check('Admin UI sends API requests only and does not write directly to Supabase or browser storage', () => {
  assert.doesNotMatch(ui, /supabase\.from|supabase\.rpc/);
  assert.doesNotMatch(ui, /localStorage|sessionStorage/);
  assert.match(ui, /x-testnet-admin-session/);
});

check('Existing server integration is additive and the UI script loads after the current controls script', () => {
  assert.match(serverIntegration, /createTestnetWithdrawalReadinessEvidenceRouter/);
  assert.match(serverIntegration, /app\.use\([\s\S]*"\/staking"/);
  assert.match(uiIntegration, /testnet-withdrawal-readiness-evidence-admin\.js/);
  assert.match(uiIntegration, /testnet-global-transaction-control-admin\.js/);
});

console.log(JSON.stringify({
  suite: 'testnet-withdrawal-readiness-evidence-gate-smoke',
  assertions: checks.length,
  checks,
  network_calls: false,
  database_writes: false,
  result: 'PASS'
}, null, 2));
