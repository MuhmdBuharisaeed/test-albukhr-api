'use strict';

// Testnet-only dual identity regression for the one-time Stellar readiness flow.
// Static contract test: no Pi API, Horizon, wallet secret, payment or DB write.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const router = fs.readFileSync(
  path.join(root, 'testnet-withdrawal-readiness-payout-test-router.js'),
  'utf8'
);
const migration = fs.readFileSync(
  path.join(root, 'supabase', 'migrations',
    '20261218100000_testnet_withdrawal_readiness_dual_uid_lookup_v1.sql'),
  'utf8'
);

const checks = [];
function check(label, fn) {
  fn();
  checks.push(label);
}

const identityStart = router.indexOf('async function requireAdminPiIdentity(req) {');
const identityEnd = router.indexOf('\n  function payoutWalletKeypair()', identityStart);
assert.ok(identityStart >= 0 && identityEnd > identityStart,
  'READINESS_IDENTITY_HELPER_NOT_FOUND');
const identity = router.slice(identityStart, identityEnd);

check('Super Admin session verification remains mandatory', () => {
  assert.match(identity, /await getSuperAdmin\(req\)/);
  assert.match(router, /roles\.includes\('super_admin'\)/);
});

check('Pi identity comes from the verified Pi API /me response', () => {
  assert.match(identity, /await getPiUser\(bearer\(req\)\)/);
  assert.match(identity, /sandboxPiUid\s*=\s*clean\(piUser\.uid\)/);
});

check('Testnet Sandbox UID is resolved through users.testnet_pi_uid first', () => {
  assert.match(identity, /\.select\(selectedUserFields\)/);
  assert.match(identity, /\.eq\('testnet_pi_uid',\s*sandboxPiUid\)/);
  assert.match(identity, /\.eq\('network',\s*NETWORK\)/);
});

check('Legacy fallback is restricted to rows without a Sandbox UID', () => {
  assert.match(identity, /\.eq\('pi_uid',\s*sandboxPiUid\)/);
  assert.match(identity, /\.is\('testnet_pi_uid',\s*null\)/);
  assert.match(identity, /if\s*\(!identityResult\.data\)\s*\{/);
});

check('Identity lookup failures fail closed and do not create a user', () => {
  assert.match(identity, /READINESS_TEST_RUN_READ_FAILED/);
  assert.match(identity, /PI_USER_NOT_REGISTERED_FOR_TESTNET/);
  assert.doesNotMatch(identity, /insert\(/i);
  assert.doesNotMatch(migration, /INSERT\s+INTO\s+public\.users/i);
});

check('The readiness run continues to bind the Pi Testnet UID', () => {
  assert.match(router, /p_actor_pi_uid:\s*clean\(piUser\.uid\)/);
  assert.match(migration, /v_pi_uid text := nullif\(trim\(coalesce\(p_actor_pi_uid/);
  assert.match(migration, /'actor_identity_type',\s*'testnet_pi_uid'/);
});

check('SQL resolves testnet_pi_uid before the restricted legacy pi_uid fallback', () => {
  assert.match(migration, /u\.testnet_pi_uid\s*=\s*v_pi_uid/);
  assert.match(migration, /u\.pi_uid\s*=\s*v_pi_uid/);
  assert.match(migration, /u\.testnet_pi_uid\s+IS\s+NULL/);
  assert.match(migration, /u\.network\s*=\s*'testnet'/);
});

check('Service-role and Super Admin protections remain in SQL', () => {
  assert.match(migration, /SECURITY DEFINER/);
  assert.match(migration, /'super_admin'\s*=\s*ANY\(s\.roles\)/);
  assert.match(migration, /request\.jwt\.claim\.role/);
  assert.match(migration, /request\.jwt\.claims/);
  assert.match(migration, /GRANT EXECUTE[\s\S]*TO service_role/);
  assert.match(migration, /FROM PUBLIC,\s*anon,\s*authenticated/);
});

check('One-time test, fee, pause and Testnet-only controls are preserved', () => {
  assert.match(migration, /v_policy\.withdrawal_enabled IS DISTINCT FROM false/);
  assert.match(migration, /'stellar_sdk_withdrawal_v1'/);
  assert.match(migration, /5\.0000000/);
  assert.match(migration, /0\.0100000/);
  assert.match(migration, /'testnet'/);
  assert.doesNotMatch(migration, /network\s*=\s*'mainnet'/i);
});

check('Stellar SDK payout and reconciliation source remains unchanged in purpose', () => {
  assert.match(router, /StellarSdk\.TransactionBuilder/);
  assert.match(router, /networkPassphrase:\s*'Pi Testnet'/);
  assert.match(router, /StellarSdk\.Asset\.native\(\)/);
  assert.match(router, /horizon\.submitTransaction/);
  assert.match(router, /findPayoutByMemo/);
  assert.match(router, /complete_testnet_withdrawal_readiness_reconciliation/);
});

console.log(JSON.stringify({
  suite: 'testnet-withdrawal-readiness-dual-identity-smoke',
  result: 'PASS',
  assertions: checks.length,
  checks,
  testnet_only: true,
  mainnet_accessed: false,
  pi_payment_submitted: false,
  stellar_payment_submitted: false,
  database_writes: false
}, null, 2));
