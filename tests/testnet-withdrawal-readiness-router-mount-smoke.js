'use strict';

// Static integration contract only. No network calls, Supabase writes or payouts.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const apiRoot = path.resolve(__dirname, '..');
const controlsRouter = fs.readFileSync(
  path.join(apiRoot, 'testnet-global-transaction-control-router.js'),
  'utf8'
);

const checks = [];
function check(label, assertion) {
  assertion();
  checks.push(label);
}

check('Existing Global Transaction Control router imports the separate evidence router', () => {
  assert.match(
    controlsRouter,
    /require\(["']\.\/testnet-withdrawal-readiness-evidence-router["']\)/
  );
});

check('Evidence router is mounted after existing Treasury/Staking routes in the same /staking router', () => {
  const mountIndex = controlsRouter.indexOf('router.use(createTestnetWithdrawalReadinessEvidenceRouter(');
  const returnIndex = controlsRouter.lastIndexOf('return router;');
  assert.ok(mountIndex >= 0, 'Evidence router mount is required');
  assert.ok(returnIndex > mountIndex, 'Evidence router must be mounted before returning the parent router');
  assert.ok(controlsRouter.indexOf('router.post("/admin/global-controls/enablement"') < mountIndex);
});

check('Evidence router receives the existing Testnet Supabase client and validated wallet configuration', () => {
  assert.match(
    controlsRouter,
    /router\.use\(createTestnetWithdrawalReadinessEvidenceRouter\(\{[\s\S]*?supabase,[\s\S]*?piApiKey,[\s\S]*?piTestnetAppWallet: APP_WALLET,[\s\S]*?payoutWalletConfigured: PAYOUT_WALLET_CONFIGURED[\s\S]*?\}\)\)/
  );
});

check('The mounted evidence module remains the existing backend router dependency', () => {
  assert.ok(controlsRouter.includes('./testnet-withdrawal-readiness-evidence-router'));
  assert.ok(controlsRouter.includes('createTestnetWithdrawalReadinessEvidenceRouter'));
});

console.log(JSON.stringify({
  suite: 'testnet-withdrawal-readiness-router-mount-smoke',
  assertions: checks.length,
  checks,
  network_calls: false,
  database_writes: false,
  real_pi_payments: false,
  real_stellar_payouts: false,
  result: 'PASS'
}, null, 2));
