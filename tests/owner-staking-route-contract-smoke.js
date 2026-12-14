'use strict';

// Static source-contract smoke test. Reads source only: no network calls,
// Pi payments or database writes.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const source = fs.readFileSync(
  path.join(__dirname, '..', 'testnet-staking-router.js'),
  'utf8'
);

function has(label, pattern) {
  assert.match(source, pattern, 'Missing Testnet Owner Offers contract: ' + label);
}

const ownedProjectMatch = source.match(
  /async function getOwnedProject\([\s\S]*?\n  async function getIntent\(/
);
assert.ok(ownedProjectMatch, 'getOwnedProject helper must exist');
const ownedProject = ownedProjectMatch[0];

assert.match(
  ownedProject,
  /\.from\("projects"\)[\s\S]{0,180}\.select\("id,project_code,name,network,status,owner_user_id"\)/,
  'Owner project lookup must include actual owner_user_id binding'
);
assert.match(ownedProject, /\.eq\("network", NETWORK\)/);
assert.match(ownedProject, /\.eq\("status", "approved"\)/);
assert.match(ownedProject, /\.from\("users"\)/);
assert.match(ownedProject, /\.eq\("pi_uid", clean\(session\.pi_uid\)\)/);
assert.match(ownedProject, /owner\.id !== project\.owner_user_id/);
assert.doesNotMatch(ownedProject, /staking_stage/,
  'Owner lookup must not depend on lifecycle stage');

has('owner session is authenticated before project read',
  /router\.post\("\/owner\/offers", async \(req, res\) => \{[\s\S]{0,350}getTestnetSession\(req\)/);
has('owner identity is passed to the project authorization helper',
  /getOwnedProject\([\s\S]{0,260}session\s*\)/);

const match = source.match(
  /router\.post\("\/owner\/offers", async \(req, res\) => \{[\s\S]*?\n  router\.post\("\/owner\/offer-settings"/
);
assert.ok(match, 'Owner offers route must exist');
const ownerOffers = match[0];

assert.doesNotMatch(ownerOffers, /\.from\("project_staking_risk_controls"\)/,
  'Owner offer preview no longer reads local approval row');
assert.doesNotMatch(ownerOffers, /approval_status === ["']approved["']/,
  'Local per-project approval is not an owner-offer admission gate');
assert.match(ownerOffers, /staking_universal_risk_policy/);
assert.match(ownerOffers, /capitalReservePercent/);
assert.match(ownerOffers, /maximumDeploymentPercent/);
assert.match(ownerOffers, /staking_reward_rates_by_duration/);
assert.match(ownerOffers, /get_testnet_staking_coverage/);
assert.match(ownerOffers, /can_configure/);
assert.match(ownerOffers, /can_stake/);
assert.match(ownerOffers, /globalPolicy\.staking_policy_active === true/);
assert.match(ownerOffers, /remaining_asset_capacity/);
assert.doesNotMatch(ownerOffers, /remainingPrincipalCapacity|capacityFitsMinimumOffer/);

const ownerOfferUpdateMatch = source.match(
  /router\.post\("\/owner\/offer-settings", async \(req, res\) => \{[\s\S]*?router\.post\("\/pending"/
);
assert.ok(ownerOfferUpdateMatch, 'Owner offer-settings route must exist');
const ownerOfferUpdate = ownerOfferUpdateMatch[0];
assert.match(ownerOfferUpdate, /update_testnet_project_staking_offer/);
assert.match(ownerOfferUpdate, /p_project_id: owned\.project\.id/);
assert.match(ownerOfferUpdate, /p_pi_uid: clean\(session\.pi_uid\)/);

console.log(JSON.stringify({
  structural_checks: 22,
  owner_project_lookup_uses_approved_testnet_identity: true,
  no_local_project_risk_approval_gate: true,
  offer_setup_can_be_separate_from_investor_activation: true,
  universal_policy_and_coverage_readiness_retained: true,
  total_active_principal_ceiling_not_used_as_api_admission_gate: true,
  owner_identity_binding_preserved: true,
  network_calls: false,
  database_writes: false,
  result: 'PASS'
}, null, 2));
