/**
 * Read-only static smoke test for the Testnet paused-withdrawal HTTP mapping.
 *
 * Run from the API repository root:
 *   node tests/testnet-withdrawal-paused-error-status-smoke.js
 *
 * This test does not call the API, Supabase, Pi, or Stellar.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const assert = require("assert");

const routerPath = path.join(
  __dirname,
  "..",
  "testnet-outflow-fee-router.js"
);
const source = fs.readFileSync(routerPath, "utf8");

assert(
  /GLOBAL_WITHDRAWALS_PAUSED\s*:\s*423\s*,/.test(source),
  "GLOBAL_WITHDRAWALS_PAUSED must map to HTTP 423 Locked"
);

assert(
  /TESTNET_GLOBAL_TREASURY_POLICY_INACTIVE\s*:\s*423\s*,/.test(source),
  "Existing inactive-policy HTTP 423 mapping must remain"
);

assert(
  /assert_testnet_outflow_fee_ready/.test(source),
  "Existing outflow fee readiness guard must remain"
);

console.log("PASS: paused withdrawal errors map to HTTP 423.");
console.log("PASS: existing inactive-policy and fee-readiness guards remain.");
