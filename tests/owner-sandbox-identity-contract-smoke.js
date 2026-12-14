'use strict';

// Read-only source-contract smoke test. It does not call Pi API,
// Supabase or submit a payment.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const source = fs.readFileSync(
  path.join(__dirname, '..', 'testnet-liquidity-payment-router.js'),
  'utf8'
);

function has(label, pattern) {
  assert.match(source, pattern, 'Missing Testnet Owner identity contract: ' + label);
}

has('Testnet session supports distinct Sandbox UID',
  /select\([\s\S]{0,140}pi_uid,testnet_pi_uid[\s\S]{0,160}network,expires_at/);
has('Pi Sandbox UID comes from the verified Pi API identity',
  /const piUser = await getPiUser\(bearer\(req\)\)/);
has('canonical UID comes from the Testnet session',
  /const gatewayPiUid = clean\(session\.pi_uid\)/);
has('canonical user record is resolved from the users table',
  /\.from\("users"\)[\s\S]{0,220}\.eq\("pi_uid", gatewayPiUid\)/);
has('Sandbox UID must be linked to the canonical identity',
  /clean\(ownerIdentity\.testnet_pi_uid\) !== sandboxPiUid/);
has('actual project owner is bound to the Testnet users row',
  /async function assertOwnerIdentityBound\(project\)[\s\S]{0,500}\.from\("users"\)[\s\S]{0,200}\.eq\("id", ownerUserId\)/);
assert(!source.includes('.from("project_owner_profiles")'),
  'a separate owner profile verification row is not a second liquidity payment gate');
assert(!source.includes('assertOwnerIdentityVerified'),
  'legacy profile-verification helper must be absent');
has('canonical project owner session check remains',
  /function assertSessionIsProjectOwner\(session, owner\)[\s\S]{0,250}sessionPiUid !== ownerPiUid/);
has('payment payer is checked against bound Sandbox UID',
  /function assertPaymentIsProjectOwnerPayment\(payment, owner\)[\s\S]{0,320}owner\?\.testnet_pi_uid/);
has('Pi payment DTO payer remains independently verified',
  /function validatePaymentUser\(payment, piUser\)[\s\S]{0,240}paymentUid !== verifiedUid/);
has('global Treasury recipient validation remains',
  /function assertPaymentRecipientIsGlobalTreasury\(/);
has('Testnet payment metadata validation remains',
  /clean\(metadata\.network\)\.toLowerCase\(\)[\s\S]{0,80}network !== NETWORK/);
has('verified transaction completion remains authoritative',
  /function isVerifiedCompletedPayment\([\s\S]{0,350}paymentDeveloperCompleted\(payment\)[\s\S]{0,180}transactionVerified\(payment\)/);

console.log(JSON.stringify({
  structural_checks: 13,
  canonical_owner_identity_preserved: true,
  Testnet_Sandbox_identity_binding_preserved: true,
  project_owner_profiles_secondary_gate_removed: true,
  Pi_payer_and_Treasury_checks_preserved: true,
  Pi_transaction_verification_preserved: true,
  network_calls: false,
  database_writes: false,
  result: 'PASS'
}, null, 2));
