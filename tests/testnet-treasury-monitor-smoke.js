
'use strict';

// ALBUKHR TREASURY — static read-only contract test.
// No network requests and no database writes.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');

const router = fs.readFileSync(
  path.join(root, 'testnet-treasury-monitor-router.js'),
  'utf8'
);

const server = fs.readFileSync(
  path.join(root, 'server.js'),
  'utf8'
);

// Router endpoints and authentication.
assert.match(router, /router\.get\("\/summary"/);
assert.match(router, /router\.get\("\/transactions"/);
assert.match(router, /x-testnet-admin-session/);
assert.match(router, /\.from\("testnet_admin_sessions"\)/);
assert.match(router, /\.eq\("network", NETWORK\)/);

// Pi Testnet Horizon integration.
assert.match(router, /horizonServer\.loadAccount\(wallet\)/);
assert.match(router, /horizonServer\.operations\(\)/);
assert.match(router, /balance_source: "pi_testnet_horizon"/);

// Read-only permissions.
assert.match(router, /can_send: false/);
assert.match(router, /can_sign: false/);

assert.doesNotMatch(
  router,
  /\.from\([^)]*\)\.(insert|update|upsert|delete)\(/
);
assert.doesNotMatch(router, /supabase\.rpc\(/);
assert.doesNotMatch(router, /Keypair\.fromSecret/);
assert.doesNotMatch(router, /WALLET_PRIVATE_SEED/);

// Server integration.
assert.match(
  server,
  /require\("\.\/testnet-treasury-monitor-router"\)/
);

assert.match(server, /app\.use\(\s*"\/admin\/treasury"/);
assert.match(server, /horizonServer:\s*server/);
assert.match(
  server,
  /treasuryWallet:\s*CONFIGURED_TESTNET_APP_WALLET/
);

assert.match(server, /"X-Testnet-Admin-Session"/);
assert.match(server, /"GET"/);

console.log(JSON.stringify({
  suite: 'albukhr-treasury-readonly-smoke',
  router_endpoints: true,
  admin_session_auth: true,
  testnet_scope: true,
  horizon_integration: true,
  server_mount: true,
  read_only_contract: true,
  wallet_signing: false,
  database_writes: false,
  result: 'PASS'
}, null, 2));
