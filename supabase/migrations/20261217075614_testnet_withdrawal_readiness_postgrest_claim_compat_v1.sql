-- ALBUKHR Testnet withdrawal-readiness PostgREST role-claim compatibility.
-- Fixes the readiness service-role guard for PostgREST 14.5 JWT claim settings.
-- Forward-only. Testnet functions only; no table data or withdrawal policy changes.

BEGIN;

DO $preflight$
DECLARE
  v_names text[] := ARRAY[
    'claim_testnet_withdrawal_readiness_payout',
    'complete_testnet_withdrawal_readiness_reconciliation',
    'create_testnet_withdrawal_readiness_run',
    'get_testnet_withdrawal_readiness_evidence',
    'get_testnet_withdrawal_readiness_run',
    'guard_testnet_withdrawal_readiness_evidence_write',
    'mark_testnet_withdrawal_readiness_fee_paid',
    'mark_testnet_withdrawal_readiness_payout_uncertain',
    'record_testnet_withdrawal_readiness_evidence',
    'record_testnet_withdrawal_readiness_payout'
  ];
  v_found integer;
  v_bad integer;
BEGIN
  SELECT count(*) INTO v_found
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname = ANY(v_names);

  IF v_found <> cardinality(v_names) THEN
    RAISE EXCEPTION 'PRECHECK_FAILED: expected 10 named Testnet readiness functions; found %', v_found;
  END IF;

  SELECT count(*) INTO v_bad
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname = ANY(v_names)
    AND (
      NOT p.prosecdef
      OR pg_get_userbyid(p.proowner) <> 'postgres'
      OR position(
        'coalesce(current_setting(''request.jwt.claim.role'', true), '''') <> ''service_role'''
        IN p.prosrc
      ) = 0
    );

  IF v_bad <> 0 THEN
    RAISE EXCEPTION 'PRECHECK_FAILED: % readiness functions are missing the expected SECURITY DEFINER owner or legacy guard', v_bad;
  END IF;
END;
$preflight$;

DO $replace$
DECLARE
  v_names text[] := ARRAY[
    'claim_testnet_withdrawal_readiness_payout',
    'complete_testnet_withdrawal_readiness_reconciliation',
    'create_testnet_withdrawal_readiness_run',
    'get_testnet_withdrawal_readiness_evidence',
    'get_testnet_withdrawal_readiness_run',
    'guard_testnet_withdrawal_readiness_evidence_write',
    'mark_testnet_withdrawal_readiness_fee_paid',
    'mark_testnet_withdrawal_readiness_payout_uncertain',
    'record_testnet_withdrawal_readiness_evidence',
    'record_testnet_withdrawal_readiness_payout'
  ];
  v_oid oid;
  v_definition text;
  v_old text := 'coalesce(current_setting(''request.jwt.claim.role'', true), '''') <> ''service_role''';
  v_new text := 'coalesce(nullif(current_setting(''request.jwt.claim.role'', true), ''''), nullif(current_setting(''request.jwt.claims'', true), '''')::jsonb ->> ''role'', '''') <> ''service_role''';
  v_updated integer := 0;
BEGIN
  FOR v_oid IN
    SELECT p.oid
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname = ANY(v_names)
    ORDER BY p.proname, p.oid
  LOOP
    v_definition := pg_get_functiondef(v_oid);

    IF position(v_old IN v_definition) = 0 THEN
      RAISE EXCEPTION 'UPDATE_ABORTED: expected legacy role guard not found in function OID %', v_oid;
    END IF;

    v_definition := replace(v_definition, v_old, v_new);
    EXECUTE v_definition;
    v_updated := v_updated + 1;
  END LOOP;

  IF v_updated <> cardinality(v_names) THEN
    RAISE EXCEPTION 'UPDATE_ABORTED: expected to update 10 functions; updated %', v_updated;
  END IF;
END;
$replace$;

DO $postflight$
DECLARE
  v_remaining integer;
BEGIN
  SELECT count(*) INTO v_remaining
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname = ANY(ARRAY[
      'claim_testnet_withdrawal_readiness_payout',
      'complete_testnet_withdrawal_readiness_reconciliation',
      'create_testnet_withdrawal_readiness_run',
      'get_testnet_withdrawal_readiness_evidence',
      'get_testnet_withdrawal_readiness_run',
      'guard_testnet_withdrawal_readiness_evidence_write',
      'mark_testnet_withdrawal_readiness_fee_paid',
      'mark_testnet_withdrawal_readiness_payout_uncertain',
      'record_testnet_withdrawal_readiness_evidence',
      'record_testnet_withdrawal_readiness_payout'
    ])
    AND position(
      'coalesce(current_setting(''request.jwt.claim.role'', true), '''') <> ''service_role'''
      IN p.prosrc
    ) > 0;

  IF v_remaining <> 0 THEN
    RAISE EXCEPTION 'POSTCHECK_FAILED: % readiness functions still contain the legacy-only guard', v_remaining;
  END IF;
END;
$postflight$;

COMMIT;
