'use strict';

// Static security contract: no network, Supabase writes, Pi payment or payout.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const router = fs.readFileSync(path.join(root, 'testnet-global-transaction-control-router.js'), 'utf8');
const serverPath = path.join(root, 'server.js');
const server = fs.existsSync(serverPath) ? fs.readFileSync(serverPath, 'utf8') : null;

assert.match(router, /require\(["']\.\/testnet-withdrawal-readiness-evidence-router["']\)/,
  'Existing evidence-gate router dependency must remain connected');
assert.match(router, /router\.use\(createTestnetWithdrawalReadinessEvidenceRouter\(/,
  'Existing Super Admin evidence gate must remain mounted');
assert.match(router, /async function getTestnetSession\(req\)/,
  'Investor status must require a Testnet user session');
assert.match(router, /\.from\("testnet_sessions"\)[\s\S]*?\.eq\("network", NETWORK\)/,
  'Session lookup must be isolated to Testnet');
assert.match(router, /router\.post\("\/withdrawal\/status"/,
  'Read-only withdrawal status route must be registered');
assert.match(router, /\.from\("testnet_global_treasury_policy"\)[\s\S]*?\.select\("network,active,withdrawal_enabled"\)[\s\S]*?\.eq\("singleton_id", 1\)[\s\S]*?\.eq\("network", NETWORK\)/,
  'Status must read only the Testnet global policy singleton');
assert.match(router, /enabled:\s*policy\.active\s*===\s*true\s*&&\s*policy\.withdrawal_enabled\s*===\s*true/,
  'Client enablement must require active Treasury and withdrawal_enabled');
if (server) {
  assert.match(server, /app\.use\([\s\S]*?"\/staking"[\s\S]*?createTestnetGlobalTransactionControlRouter\(/,
    'The status route must be available under the existing /staking mount');
}

const routeStart = router.indexOf('router.post("/withdrawal/status"');
const routeEnd = router.indexOf('router.post("/admin/global-controls"', routeStart);
assert.ok(routeStart >= 0 && routeEnd > routeStart, 'Status route boundaries must be identifiable');
const statusRoute = router.slice(routeStart, routeEnd);
assert.doesNotMatch(statusRoute, /\.insert\(|\.update\(|\.upsert\(|\.delete\(/,
  'Status route must remain read-only');

console.log(JSON.stringify({
  suite: 'testnet-withdrawal-server-status-smoke',
  testnet_session_required: true,
  network_scope_testnet_only: true,
  policy_read_only: true,
  server_authoritative_enablement: true,
  database_writes: false,
  real_pi_payments: false,
  real_stellar_payouts: false,
  existing_staking_mount_verified_when_server_source_is_present: server ? true : 'not-included-in-delivery-package',
  result: 'PASS'
}, null, 2));
