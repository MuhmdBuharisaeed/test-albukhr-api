"use strict";

// Static source guard for the Phase 1 migration; no database connection.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const migrationPath = path.join(
  __dirname,
  "..",
  "supabase",
  "migrations",
  "20261221004019_testnet_withdrawal_exception_recovery_phase1.sql"
);
const indexMigrationPath = path.join(
  __dirname,
  "..",
  "supabase",
  "migrations",
  "20261221004110_testnet_withdrawal_exception_audit_fk_indexes.sql"
);
const sql = fs.readFileSync(migrationPath, "utf8");
const indexSql = fs.readFileSync(indexMigrationPath, "utf8");

function check(label, fn) {
  fn();
  process.stdout.write(`PASS ${label}\n`);
}

check("migration is Testnet-only and additive", () => {
  assert.match(sql, /Scope: existing Testnet Supabase project only/i);
  assert.doesNotMatch(sql, /network\s*=\s*'mainnet'/i);
  assert.doesNotMatch(sql, /ALTER TABLE\s+public\.(withdrawal_requests|testnet_outflow_fee_assessments|testnet_global_treasury_policy)/i);
});

check("only the two new journal tables are created", () => {
  assert.match(sql, /CREATE TABLE public\.testnet_withdrawal_payout_attempts/i);
  assert.match(sql, /CREATE TABLE public\.testnet_withdrawal_exception_audit/i);
});

check("existing payout and settlement functions are not replaced", () => {
  assert.doesNotMatch(sql, /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.(create_testnet_withdrawal|create_testnet_withdrawal_idempotent|claim_testnet_withdrawal|complete_testnet_withdrawal_and_ledger|assert_testnet_outflow_fee_ready|assert_testnet_global_withdrawals_enabled)/i);
});

check("existing withdrawal tables receive no new triggers", () => {
  assert.doesNotMatch(sql, /CREATE\s+TRIGGER[\s\S]{0,300}ON\s+public\.(withdrawal_requests|testnet_outflow_fee_assessments|testnet_global_treasury_policy)/i);
});

check("one active payout attempt is enforced and transaction hashes are unique", () => {
  assert.match(sql, /CREATE UNIQUE INDEX testnet_withdrawal_payout_one_active_attempt_uidx/i);
  assert.match(sql, /status IN \('reserved','submitted','uncertain','verified'\)/i);
  assert.match(sql, /CREATE UNIQUE INDEX testnet_withdrawal_payout_txid_uidx/i);
});

check("uncertain attempts cannot be reset to a new submission", () => {
  assert.match(sql, /IF v_next = 'submitted' THEN[\s\S]*?v_attempt\.status <> 'reserved'/i);
  assert.match(sql, /IF v_next = 'uncertain' THEN[\s\S]*?v_attempt\.status NOT IN \('reserved','submitted'\)/i);
  assert.match(sql, /IF v_next = 'verified' THEN[\s\S]*?v_attempt\.status NOT IN \('reserved','submitted','uncertain'\)/i);
  assert.match(sql, /IF v_next = 'settled' THEN[\s\S]*?v_withdrawal\.status <> 'completed'/i);
});

check("existing fee and global withdrawal guards are reused", () => {
  assert.match(sql, /public\.assert_testnet_outflow_fee_ready\('staker_withdrawal', p_withdrawal_id\)/i);
  assert.match(sql, /public\.assert_testnet_global_withdrawals_enabled\(\)/i);
});

check("new functions use locked-down security settings", () => {
  const defs = sql.match(/CREATE FUNCTION public\.[\s\S]*?\$function\$;/gi) || [];
  assert.equal(defs.length, 4);
  for (const def of defs) assert.match(def, /SET search_path TO ''/i);
  const elevated = defs.filter((def) => !/guard_testnet_withdrawal_exception_audit_immutable/i.test(def));
  assert.equal(elevated.length, 3);
  for (const def of elevated) assert.match(def, /SECURITY DEFINER/i);
  const guard = defs.find((def) => /guard_testnet_withdrawal_exception_audit_immutable/i.test(def));
  assert.ok(guard);
  assert.doesNotMatch(guard, /SECURITY DEFINER/i);
});

check("new RPC EXECUTE is service_role-only", () => {
  for (const name of [
    "reserve_testnet_withdrawal_payout_attempt",
    "transition_testnet_withdrawal_payout_attempt",
    "record_testnet_withdrawal_exception_audit"
  ]) {
    const re = new RegExp(`REVOKE ALL ON FUNCTION public\\.${name}[\\s\\S]*?FROM PUBLIC, anon, authenticated, service_role[\\s\\S]*?GRANT EXECUTE ON FUNCTION public\\.${name}[\\s\\S]*?TO service_role`, "i");
    assert.match(sql, re);
  }
});

check("new tables enable RLS and deny direct client DML", () => {
  for (const name of ["testnet_withdrawal_payout_attempts", "testnet_withdrawal_exception_audit"]) {
    assert.match(sql, new RegExp(`ALTER TABLE public\\.${name} ENABLE ROW LEVEL SECURITY`, "i"));
    assert.match(sql, new RegExp(`REVOKE ALL PRIVILEGES ON TABLE public\\.${name}[\\s\\S]*?FROM PUBLIC, anon, authenticated, service_role`, "i"));
  }
});

check("Admin audit is limited to review and reconcile", () => {
  assert.match(sql, /v_action NOT IN \('review','reconcile'\)/i);
  assert.doesNotMatch(sql, /v_action NOT IN \('review','reconcile','release'/i);
});

check("reservation and transition use the same advisory-first lock order", () => {
  assert.match(sql, /PERFORM pg_catalog\.pg_advisory_xact_lock\([\s\S]{0,220}withdrawal_id/i);
  assert.match(sql, /First discover the immutable parent ID[\s\S]*?advisory lock -> withdrawal row -> attempt/i);
});

check("audit checks live Testnet Admin session and blocks UPDATE/DELETE", () => {
  assert.match(sql, /s\.network = 'testnet'[\s\S]*?s\.revoked_at IS NULL[\s\S]*?s\.expires_at > pg_catalog\.now\(\)/i);
  assert.match(sql, /BEFORE UPDATE OR DELETE ON public\.testnet_withdrawal_exception_audit/i);
  assert.match(sql, /TESTNET_WITHDRAWAL_EXCEPTION_AUDIT_APPEND_ONLY/i);
});

check("follow-up migration adds all audit foreign-key indexes", () => {
  assert.match(indexSql, /testnet_withdrawal_exception_audit_withdrawal_fk_idx/i);
  assert.match(indexSql, /testnet_withdrawal_exception_audit_admin_session_fk_idx/i);
  assert.match(indexSql, /testnet_withdrawal_exception_audit_payout_attempt_fk_idx/i);
});

check("migration contains no wallet signing or transaction submission", () => {
  assert.doesNotMatch(sql, /WALLET_PRIVATE_SEED|submitTransaction|\.sign\s*\(|submitPayment|completePayment/i);
});

process.stdout.write("\nPhase 1 migration static contract: PASS (14 checks)\n");
process.stdout.write("Note: the static source test is not a PostgreSQL runtime test.\n");
