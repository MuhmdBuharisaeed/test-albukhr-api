-- READ-ONLY postflight checks for use ONLY after a reviewed migration is applied
-- to an existing Testnet database. This file performs SELECTs only.

SELECT c.relname AS table_name,
       c.relrowsecurity AS rls_enabled,
       c.relforcerowsecurity AS force_rls
FROM pg_catalog.pg_class AS c
JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relname IN (
    'testnet_withdrawal_payout_attempts',
    'testnet_withdrawal_exception_audit'
  )
ORDER BY c.relname;

SELECT schemaname, tablename, indexname, indexdef
FROM pg_catalog.pg_indexes
WHERE schemaname = 'public'
  AND tablename IN (
    'testnet_withdrawal_payout_attempts',
    'testnet_withdrawal_exception_audit'
  )
ORDER BY tablename, indexname;

SELECT routine_name, grantee, privilege_type
FROM information_schema.routine_privileges
WHERE specific_schema = 'public'
  AND routine_name IN (
    'reserve_testnet_withdrawal_payout_attempt',
    'transition_testnet_withdrawal_payout_attempt',
    'record_testnet_withdrawal_exception_audit'
  )
ORDER BY routine_name, grantee, privilege_type;

SELECT event_object_table, trigger_name, action_timing, event_manipulation
FROM information_schema.triggers
WHERE trigger_schema = 'public'
  AND event_object_table IN (
    'testnet_withdrawal_payout_attempts',
    'testnet_withdrawal_exception_audit'
  )
ORDER BY event_object_table, trigger_name, event_manipulation;

-- Existing contracts must remain present after the additive migration.
SELECT to_regprocedure('public.create_testnet_withdrawal_idempotent(text,uuid,text,numeric,text,text)') AS existing_prepare_rpc,
       to_regprocedure('public.claim_testnet_withdrawal(uuid,text)') AS existing_claim_rpc,
       to_regprocedure('public.complete_testnet_withdrawal_and_ledger(uuid,text)') AS existing_settlement_rpc,
       to_regprocedure('public.assert_testnet_outflow_fee_ready(text,uuid)') AS existing_fee_guard,
       to_regprocedure('public.assert_testnet_global_withdrawals_enabled()') AS existing_global_guard;

-- The existing withdrawal table must not gain a trigger from Phase 1.
SELECT trigger_name, action_timing, event_manipulation
FROM information_schema.triggers
WHERE trigger_schema = 'public'
  AND event_object_table = 'withdrawal_requests'
ORDER BY trigger_name, event_manipulation;

-- Function configuration and security mode.
SELECT p.oid::regprocedure::text AS signature, p.prosecdef AS security_definer,
       p.proconfig AS function_settings, p.proacl AS function_acl
FROM pg_catalog.pg_proc AS p
JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname IN (
    'reserve_testnet_withdrawal_payout_attempt',
    'transition_testnet_withdrawal_payout_attempt',
    'record_testnet_withdrawal_exception_audit',
    'guard_testnet_withdrawal_exception_audit_immutable'
  )
ORDER BY p.proname;

-- Confirm active Testnet withdrawal controls were not changed.
SELECT network, active, withdrawal_enabled
FROM public.testnet_global_treasury_policy
WHERE singleton_id = 1 AND network = 'testnet';
