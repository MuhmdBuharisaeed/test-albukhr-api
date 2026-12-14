'use strict';

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const apiPath = path.join(__dirname, "..", "testnet-staking-router.js");
const ownerUiPath = path.join(
  __dirname,
  "..",
  "..",
  "test-albukhr-app",
  "js",
  "testnet-owner-staking.js"
);

const api = fs.readFileSync(apiPath, "utf8");
const ownerUi = fs.readFileSync(ownerUiPath, "utf8");

function between(source, start, end) {
  const a = source.indexOf(start);
  assert.notEqual(a, -1, "route start marker exists: " + start);
  const b = source.indexOf(end, a + start.length);
  assert.notEqual(b, -1, "route end marker exists: " + end);
  return source.slice(a, b);
}

const investorOffers = between(
  api,
  'router.post("/offers"',
  'router.post("/owner/offers"'
);

assert(investorOffers.includes('get_testnet_staking_coverage'));
assert(investorOffers.includes("coverage.staking_eligible === true"));
assert(investorOffers.includes("staking_policy_active"));
assert(investorOffers.includes("staking_reward_rates_by_duration"));
assert(!investorOffers.includes("project_staking_risk_controls"));
assert(!investorOffers.includes("approval_status"));
assert(!investorOffers.includes("remainingPrincipalCapacity"));
assert(!investorOffers.includes("capacityFitsMinimumOffer"));
assert(!investorOffers.includes("deploymentLimit"));
assert(!investorOffers.includes("remainingPrincipalCapacity"));
assert(!investorOffers.includes("capacityFitsMinimumOffer"));
assert(!investorOffers.includes("Math.min(riskPrincipal"));

const ownerOffers = between(
  api,
  'router.post("/owner/offers"',
  'router.post("/owner/offer-settings"'
);

assert(ownerOffers.includes("getOwnedProject"));
assert(ownerOffers.includes("get_testnet_staking_coverage"));
assert(ownerOffers.includes("staking_reward_rates_by_duration"));
assert(!/supabase\.rpc\(["\']update_testnet_project_staking_offer/.test(ownerOffers),
  "the read-only offers route must not execute owner offer writes");
assert(!ownerOffers.includes('.from("project_staking_risk_controls")'));
assert(!ownerOffers.includes("approval_status ==="));
assert(ownerOffers.includes("can_configure"));
assert(ownerOffers.includes("remaining_asset_capacity"));

assert(ownerUi.includes("remaining_asset_capacity"));
assert(ownerUi.includes("maxByAssetCoverage"));
assert(!ownerUi.includes("p.max_active_principal"));
assert(!ownerUi.includes("remaining active-principal capacity"));

console.log("TESTNET_STAKING_ADMISSION_ALIGNMENT_OK");
