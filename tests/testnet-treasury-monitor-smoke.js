'use strict';

// Static contract test: does not open a network connection or write to a database.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const router = fs.readFileSync(path.join(root, 'testnet-treasury-monitor-router.js'), 'utf8');
const patch = fs.readFileSync(path.join(root, 'server.js.integration.patch'), 'utf8');

assert.match(router, /router\.get\("\/summary"/);
assert.match(router, /router\.get\("\/transactions"/);
assert.match(router, /x-testnet-admin-session/);
assert.match(router, /\.from\("testnet_admin_sessions"\)/);
assert.match(router, /\.eq\("network", NETWORK\)/);
assert.match(router, /horizonServer\.loadAccount\(wallet\)/);
assert.match(router, /horizonServer\.operations\(\)[\s\S]*?\.forAccount\(wallet\)/);
assert.match(router, /balance_source: "pi_testnet_horizon"/);
assert.match(router, /can_send: false/);
assert.match(router, /can_sign: false/);
assert.match(router, /"project_liquidity_payments"/);
assert.match(router, /"testnet_stake_payments"/);
assert.match(router, /"testnet_platform_fee_ledger"/);
assert.match(router, /"withdrawal_requests"/);
assert.match(router, /"project_owner_withdrawals"/);
assert.match(router, /"testnet_outflow_fee_assessments"/);
assert.match(router, /"testnet_withdrawal_readiness_runs"/);

assert.doesNotMatch(router, /\.from\([^)]*\)\.(insert|update|upsert|delete)\(/);
assert.doesNotMatch(router, /supabase\.rpc\(/);
assert.doesNotMatch(router, /Keypair\.fromSecret/);
assert.doesNotMatch(router, /WALLET_PRIVATE_SEED/);

assert.match(patch, /createTestnetTreasuryMonitorRouter/);
assert.match(patch, /horizonServer: server/);
assert.match(patch, /treasuryWallet: CONFIGURED_TESTNET_APP_WALLET/);

console.log(JSON.stringify({
  suite: 'albukhr-treasury-readonly-smoke',
  admin_session_auth: true,
  testnet_scoped: true,
  horizon_live_balance: true,
  horizon_operation_history: true,
  supabase_txid_reconciliation: true,
  wallet_signing: false,
  payments_or_transfers: false,
  database_writes: false,
  result: 'PASS'
}, null, 2));
