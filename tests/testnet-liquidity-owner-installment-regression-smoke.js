'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const apiPath = path.join(__dirname, '..', 'testnet-liquidity-payment-router.js');
const ownerPagePath = path.join(
  __dirname,
  '..',
  '..',
  'test-albukhr-app',
  'js',
  'testnet-project-owner.js'
);

const api = fs.readFileSync(apiPath, 'utf8');
const ownerPage = fs.readFileSync(ownerPagePath, 'utf8');

const helperStart = api.indexOf('async function assertOwnerIdentityBound(');
assert.notEqual(helperStart, -1, 'Testnet owner identity binding helper exists');
const helperEnd = api.indexOf('async function assertGlobalTreasuryActiveForNewApproval()', helperStart);
assert.notEqual(helperEnd, -1, 'owner identity helper closes before Treasury helper');
const helper = api.slice(helperStart, helperEnd);

assert(helper.includes('.from("users")'));
assert(helper.includes('.eq("id", ownerUserId)'));
assert(helper.includes('.eq("network", NETWORK)'));
assert(helper.includes('data.pi_uid'));
assert(helper.includes('data.testnet_pi_uid'));
assert(!api.includes('from("project_owner_profiles")'),
  'liquidity payment router no longer has a parallel profile-verification gate');
assert.equal((api.match(/assertOwnerIdentityBound\(/g) || []).length, 10,
  'all ten liquidity approval/completion/recovery/cancellation paths re-check owner identity');

const fundingStart = api.indexOf('  async function validateFunding(');
const fundingEnd = api.indexOf('  async function readExistingPayment(', fundingStart);
const funding = api.slice(fundingStart, fundingEnd);
assert(funding.includes('state.due <= 0'),
  'new payments stop after the configured project liquidity target is met');
assert(funding.includes('amount === null || amount < MIN_LIQUIDITY'),
  'each installment must be positive and meet the 100 PI minimum');
assert(!funding.includes('amount < state.due'),
  'partial payments below the remaining target are accepted');

assert(ownerPage.includes('var ownerBound ='));
assert(ownerPage.includes('!!clean(owner.user_id || owner.id)'));
assert(ownerPage.includes('!!clean(owner.pi_uid)'));
assert(ownerPage.includes('payment.isAuthenticated()'));
assert(ownerPage.includes('ensurePiAuthentication()'));
assert(ownerPage.includes('amountNode.min = "100"'));
assert(ownerPage.includes('if (amount < 100)'));
assert(!ownerPage.includes('ownerVerified'));
assert(!ownerPage.includes('PROJECT_OWNER_PROFILE_NOT_VERIFIED'));
assert(!ownerPage.includes('amount < due'));

const startPayment = ownerPage.slice(
  ownerPage.indexOf('async function startLiquidityPayment()'),
  ownerPage.indexOf('/* =======================================================\n     SAVE OWNER PROFILE')
);
assert(startPayment.includes('clean(owner.user_id || owner.id)'));
assert(startPayment.includes('clean(owner.pi_uid)'));
assert(startPayment.includes('payment.createLiquidityPayment'));
assert(!startPayment.includes('profile.verification_status'));

console.log('TESTNET_LIQUIDITY_OWNER_INSTALLMENT_REGRESSION_OK');
