'use strict';

// Static, local-only source contract test. No network calls and no DB writes.
// Usage: node tests/testnet-universal-risk-source-contract-smoke.js <api-root> <app-root>
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const apiRoot = path.resolve(process.argv[2] || process.cwd());
const appRoot = path.resolve(process.argv[3] || process.cwd());
const read = (file) => fs.readFileSync(file, 'utf8');
const api = read(path.join(apiRoot, 'testnet-staking-router.js'));
const owner = read(path.join(appRoot, 'js/testnet-owner-staking.js'));

function section(source, start, end, label) {
  const a = source.indexOf(start);
  assert.notEqual(a, -1, label + ': start marker missing');
  const b = source.indexOf(end, a + start.length);
  assert.notEqual(b, -1, label + ': end marker missing');
  return source.slice(a, b);
}

// Owner offers are configured by the real bound Testnet project owner.
// A separate local risk-control approval row is not required.
const ownerOffers = section(
  api,
  'router.post("/owner/offers", async (req, res) => {',
  'router.post("/owner/offer-settings", async (req, res) => {',
  'API owner offers route'
);
assert.match(ownerOffers, /getOwnedProject/);
assert.match(ownerOffers, /staking_universal_risk_policy/);
assert.match(ownerOffers, /capitalReservePercent/);
assert.match(ownerOffers, /maximumDeploymentPercent/);
assert.match(ownerOffers, /capitalReservePercent \+ maximumDeploymentPercent <= 100/);
assert.match(ownerOffers, /staking_reward_rates_by_duration/);
assert.match(ownerOffers, /get_testnet_staking_coverage/);
assert.match(ownerOffers, /GLOBAL_STAKING_POLICY_INACTIVE/);
assert.match(ownerOffers, /remaining_asset_capacity/);
assert.doesNotMatch(ownerOffers, /\.from\("project_staking_risk_controls"\)/);
assert.doesNotMatch(ownerOffers, /approval_status === ["']approved["']/);
assert.doesNotMatch(ownerOffers, /remainingPrincipalCapacity|capacityFitsMinimumOffer/);

// Owner configuration readiness is separate from global investor admission.
const configureBlock = section(
  ownerOffers,
  'const canConfigure =',
  'const existingTerms =',
  'Owner offer configuration readiness'
);
assert.doesNotMatch(configureBlock, /globalPolicy\.active|staking_policy_active/);
assert.match(ownerOffers, /const canStake =[\s\S]{0,400}globalStakingEnabled/);
assert.match(ownerOffers, /coverageReady/);
assert.match(ownerOffers, /targetMet/);

// Project lookup and investor offers do not use lifecycle stage as admission.
assert.doesNotMatch(api, /select\("id,project_code,name,network,status,owner_user_id,staking_stage"\)/);
const investorOffers = section(
  api,
  'router.post("/offers", async (req, res) => {',
  'router.post("/owner/offers", async (req, res) => {',
  'Investor offers route'
);
assert.doesNotMatch(investorOffers, /\.from\("project_staking_risk_controls"\)/);
assert.doesNotMatch(investorOffers, /remainingPrincipalCapacity|capacityFitsMinimumOffer|deploymentLimit/);
assert.match(investorOffers, /get_testnet_staking_coverage/);
assert.match(investorOffers, /coverage\.staking_eligible === true/);
assert.match(investorOffers, /globalPolicy\.staking_policy_active === true/);

// Legacy stage administration remains available as a separate admin function.
assert.match(api, /router\.post\("\/admin\/project-stages"/);
assert.match(api, /router\.post\("\/admin\/project-stages\/set"/);

// Risk-control provisioning stays pending/review-only; it never enables staking.
const provision = section(
  api,
  'router.post("/admin/policy/provision", async (req, res) => {',
  'router.post("/admin/policy/review", async (req, res) => {',
  'Admin provision route'
);
assert.match(provision, /GLOBAL_UNIVERSAL_RISK_POLICY_NOT_CONFIGURED/);
assert.match(provision, /GLOBAL_UNIVERSAL_RISK_POLICY_INVALID/);
assert.match(provision, /requires_manual_review: true/);
assert.match(provision, /staking_enabled: false/);
assert.doesNotMatch(provision, /PROJECT_STAKING_STAGE_REQUIRED/);

// Owner offer updates continue to call the secure owner-bound PostgreSQL RPC.
const ownerOfferUpdate = section(
  api,
  'router.post("/owner/offer-settings", async (req, res) => {',
  'router.post("/pending", async (req, res) => {',
  'Owner offer update route'
);
assert.match(ownerOfferUpdate, /update_testnet_project_staking_offer/);
assert.match(ownerOfferUpdate, /p_project_id: owned\.project\.id/);
assert.match(ownerOfferUpdate, /p_pi_uid: clean\(session\.pi_uid\)/);

// Project Owner UI presents the new asset-backed preview, not the old 100 PI
// aggregate principal cap as a new-investor admission limit.
assert.doesNotMatch(owner, /Current staking stage/);
assert.doesNotMatch(owner, /must assign a staking stage/);
assert.match(owner, /no separate per-project risk-control approval gate/i);
assert.match(owner, /remaining_asset_capacity/);
assert.match(owner, /maxByAssetCoverage/);
assert.doesNotMatch(owner, /remaining active-principal capacity/);
assert.doesNotMatch(owner, /p\.max_active_principal/);

assert.doesNotMatch(api, /staking_policy_active\s*=\s*true/);

console.log(JSON.stringify({
  result: 'PASS',
  checks: 34,
  network_calls: false,
  database_writes: false,
  local_project_risk_approval_gate: false,
  aggregate_principal_admission_cap: false,
  global_activation_and_financial_coverage_gates_retained: true,
  legacy_stage_admin_preserved: true
}, null, 2));
