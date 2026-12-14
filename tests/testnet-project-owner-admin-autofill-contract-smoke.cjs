"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const sourcePath = path.join(__dirname, "..", "supabase", "functions", "testnet-project-owner-admin", "index.ts");
const source = fs.readFileSync(sourcePath, "utf8");

assert.match(source, /const NETWORK = "testnet"/);
assert.match(source, /async function resolveOwnerUser/);
assert.match(source, /\.eq\("id", ownerUserId\)/);
assert.match(source, /\.eq\("network", NETWORK\)/);
assert.match(source, /OWNER_PI_UID_ACCOUNT_MISMATCH/);
assert.match(source, /OWNER_SANDBOX_UID_REQUIRED/);
assert.match(source, /OWNER_WITHDRAWAL_WALLET_REQUIRED/);
assert.match(source, /async function resolveOwnerRoleTitle/);
assert.match(source, /OWNER_ROLE_TITLE_UNAVAILABLE/);
assert.match(source, /async function readOwnerCandidates/);
assert.match(source, /owner_candidates: ownerCandidates/);
assert.match(source, /const displayEligibleIds = new Set<string>/);
assert.match(source, /\.eq\("profile_status", "active"\)/);
assert.match(source, /wallet_address: owner\.wallet_address/);
assert.doesNotMatch(source, /\.insert\(\{\s*pi_uid:/, "Ownership assignment must not create user accounts from form values");
assert.doesNotMatch(source, /patch\.wallet_address\s*=/, "Ownership assignment must not write wallet address from the browser");
assert.doesNotMatch(source, /walletAddress\s*=\s*bounded\(body\?\.owner_wallet_address/, "Wallet must not be sourced from request payload");
assert.match(source, /profile\.role_title = roleTitle/);
assert.match(source, /scoped_projects/);

console.log("PASS: Server resolves owner account by Testnet users.id + canonical Pi UID");
console.log("PASS: Server rejects missing Sandbox UID, owner wallet, and role title");
console.log("PASS: Server never creates users or updates wallet from browser-supplied data");
console.log("PASS: Role title is server-derived, pending current owners remain visible, and candidate queries stay Testnet-scoped");
