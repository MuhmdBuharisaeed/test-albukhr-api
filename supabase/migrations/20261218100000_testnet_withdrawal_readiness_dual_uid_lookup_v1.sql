-- ALBUKHR Testnet withdrawal-readiness dual-identity lookup correction.
-- Forward-only. Testnet only. Fixes Sandbox UID resolution without changing
-- users, investor balances, fee state, the one-time test slot or withdrawal policy.
--
-- Root cause:
-- Pi Browser sandbox authentication returns the Testnet UID. ALBUKHR stores
-- that identity in public.users.testnet_pi_uid; public.users.pi_uid remains
-- the canonical ALBUKHR identity. The previous function queried pi_uid only.
--
-- This migration changes only the lookup inside the readiness-run RPC.
-- It does not create users, alter existing UID values, enable withdrawals,
-- submit payments, or modify Stellar payout/reconciliation behavior.

BEGIN;

DO $preflight$
DECLARE
  v_function oid;
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'users'
      AND column_name = 'testnet_pi_uid'
      AND data_type = 'text'
  ) THEN
    RAISE EXCEPTION 'PRECHECK_FAILED: public.users.testnet_pi_uid is missing';
  END IF;

  IF to_regclass('public.users_testnet_pi_uid_unique') IS NULL THEN
    RAISE EXCEPTION 'PRECHECK_FAILED: Testnet Sandbox UID uniqueness index is missing';
  END IF;

  v_function := to_regprocedure(
    'public.create_testnet_withdrawal_readiness_run(uuid,text,text,text,text)'
  );
  IF v_function IS NULL THEN
    RAISE EXCEPTION 'PRECHECK_FAILED: readiness run RPC is missing';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_proc p
    WHERE p.oid = v_function
      AND p.prosecdef
      AND pg_get_userbyid(p.proowner) = 'postgres'
  ) THEN
    RAISE EXCEPTION 'PRECHECK_FAILED: readiness run RPC security owner/definer contract differs';
  END IF;

  IF to_regclass('public.testnet_withdrawal_readiness_runs') IS NULL
     OR to_regclass('public.testnet_outflow_fee_assessments') IS NULL
     OR to_regclass('public.testnet_admin_sessions') IS NULL
     OR to_regclass('public.testnet_global_treasury_policy') IS NULL THEN
    RAISE EXCEPTION 'PRECHECK_FAILED: Testnet readiness prerequisites are missing';
  END IF;
END;
$preflight$;

CREATE OR REPLACE FUNCTION public.create_testnet_withdrawal_readiness_run(
  p_admin_session_id uuid,
  p_actor_pi_uid text,
  p_wallet_address text,
  p_pi_testnet_app_wallet text,
  p_payout_memo text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_admin public.testnet_admin_sessions%ROWTYPE;
  v_user public.users%ROWTYPE;
  v_policy public.testnet_global_treasury_policy%ROWTYPE;
  v_run public.testnet_withdrawal_readiness_runs%ROWTYPE;
  v_assessment public.testnet_outflow_fee_assessments%ROWTYPE;
  v_pi_uid text := nullif(trim(coalesce(p_actor_pi_uid, '')), '');
  v_wallet text := nullif(trim(coalesce(p_wallet_address, '')), '');
  v_app_wallet text := nullif(trim(coalesce(p_pi_testnet_app_wallet, '')), '');
  v_memo text := nullif(trim(coalesce(p_payout_memo, '')), '');
  v_fee numeric(20,7);
  v_day date;
BEGIN
  -- Keep PostgREST 14.5 service-role claim compatibility.
  IF coalesce(
       nullif(current_setting('request.jwt.claim.role', true), ''),
       nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role',
       ''
     ) <> 'service_role' THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'SERVICE_ROLE_REQUIRED';
  END IF;

  IF p_admin_session_id IS NULL OR v_pi_uid IS NULL OR v_wallet IS NULL
     OR v_app_wallet IS NULL OR v_memo IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'READINESS_TEST_FIELDS_REQUIRED';
  END IF;

  IF v_wallet !~ '^G[A-Z2-7]{55}$' OR v_memo !~ '^ALB-[0-9a-f]{24}$' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'READINESS_TEST_DESTINATION_OR_MEMO_INVALID';
  END IF;

  SELECT * INTO v_admin
  FROM public.testnet_admin_sessions s
  WHERE s.id = p_admin_session_id
    AND s.network = 'testnet'
    AND s.revoked_at IS NULL
    AND s.expires_at > now()
    AND 'super_admin' = ANY(s.roles)
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION USING
      ERRCODE = '42501',
      MESSAGE = 'WITHDRAWAL_EVIDENCE_VERIFIER_NOT_ACTIVE_TESTNET_SUPER_ADMIN';
  END IF;

  -- Pi Browser sandbox UID is the Testnet UID. Resolve it against the
  -- dedicated Testnet identity column first, preserving the canonical pi_uid.
  SELECT * INTO v_user
  FROM public.users u
  WHERE u.testnet_pi_uid = v_pi_uid
    AND u.network = 'testnet'
  FOR SHARE;

  -- Backward compatibility is restricted to legacy Testnet rows that have
  -- no testnet_pi_uid mapping. Never accept canonical pi_uid when a different
  -- Sandbox UID is already linked to the row.
  IF NOT FOUND THEN
    SELECT * INTO v_user
    FROM public.users u
    WHERE u.pi_uid = v_pi_uid
      AND u.testnet_pi_uid IS NULL
      AND u.network = 'testnet'
    FOR SHARE;
  END IF;

  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'READINESS_TEST_PI_USER_NOT_REGISTERED';
  END IF;

  SELECT * INTO v_policy
  FROM public.testnet_global_treasury_policy p
  WHERE p.singleton_id = 1
    AND p.network = 'testnet'
  FOR SHARE;

  IF NOT FOUND OR v_policy.active IS DISTINCT FROM true THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'TESTNET_GLOBAL_TREASURY_POLICY_INACTIVE';
  END IF;

  IF v_policy.withdrawal_enabled IS DISTINCT FROM false THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'READINESS_TEST_REQUIRES_WITHDRAWALS_PAUSED';
  END IF;

  IF nullif(trim(coalesce(v_policy.treasury_wallet, '')), '') IS NULL
     OR trim(v_policy.treasury_wallet) IS DISTINCT FROM v_app_wallet THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'GLOBAL_TREASURY_WALLET_MISMATCH';
  END IF;

  IF v_wallet = v_app_wallet THEN
    RAISE EXCEPTION USING
      ERRCODE = '22023',
      MESSAGE = 'READINESS_TEST_DESTINATION_MUST_DIFFER_FROM_APP_WALLET';
  END IF;

  IF coalesce(v_policy.fee_tier_size, 0) <= 0
     OR coalesce(v_policy.fee_per_tier, 0) < 0
     OR coalesce(v_policy.business_day_timezone, '') = '' THEN
    RAISE EXCEPTION USING
      ERRCODE = '55000',
      MESSAGE = 'GLOBAL_TREASURY_CONFIGURATION_INCOMPLETE';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('albukhr:testnet:readiness-test:stellar_sdk_withdrawal_v1', 0)
  );

  SELECT * INTO v_run
  FROM public.testnet_withdrawal_readiness_runs r
  WHERE r.network = 'testnet'
    AND r.test_key = 'stellar_sdk_withdrawal_v1'
  FOR UPDATE;

  IF FOUND THEN
    IF v_run.actor_user_id IS DISTINCT FROM v_user.id
       OR v_run.actor_pi_uid IS DISTINCT FROM v_pi_uid
       OR v_run.wallet_address IS DISTINCT FROM v_wallet
       OR v_run.payout_memo IS DISTINCT FROM v_memo THEN
      RAISE EXCEPTION USING
        ERRCODE = '23505',
        MESSAGE = 'READINESS_TEST_ALREADY_BOUND_TO_DIFFERENT_ACTOR_OR_WALLET';
    END IF;

    SELECT * INTO v_assessment
    FROM public.testnet_outflow_fee_assessments a
    WHERE a.id = v_run.fee_assessment_id
      AND a.network = 'testnet';

    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'READINESS_TEST_FEE_ASSESSMENT_MISSING';
    END IF;

    RETURN jsonb_build_object(
      'success', true,
      'network', 'testnet',
      'run', to_jsonb(v_run),
      'assessment', to_jsonb(v_assessment),
      'already_prepared', true
    );
  END IF;

  v_fee := round(floor(5.0000000 / v_policy.fee_tier_size) * v_policy.fee_per_tier, 7);
  IF v_fee IS DISTINCT FROM 0.0100000 THEN
    RAISE EXCEPTION USING
      ERRCODE = '55000',
      MESSAGE = 'READINESS_TEST_EXPECTED_FEE_MUST_BE_0_01_PI';
  END IF;

  v_day := (now() AT TIME ZONE v_policy.business_day_timezone)::date;

  INSERT INTO public.testnet_withdrawal_readiness_runs (
    network,
    test_key,
    admin_session_id,
    actor_user_id,
    actor_pi_uid,
    wallet_address,
    requested_amount,
    payout_memo,
    status,
    metadata
  ) VALUES (
    'testnet',
    'stellar_sdk_withdrawal_v1',
    v_admin.id,
    v_user.id,
    v_pi_uid,
    v_wallet,
    5.0000000,
    v_memo,
    'fee_pending',
    jsonb_build_object(
      'network', 'testnet',
      'test_type', 'stellar_sdk_withdrawal_readiness',
      'withdrawal_enabled_at_prepare', false,
      'prepared_by_admin_session_id', v_admin.id,
      'actor_identity_type', 'testnet_pi_uid'
    )
  )
  RETURNING * INTO v_run;

  INSERT INTO public.testnet_outflow_fee_assessments (
    network,
    actor_user_id,
    actor_pi_uid,
    project_id,
    source_type,
    source_id,
    local_day,
    sub_tier_ordinal,
    requested_amount,
    fee_amount,
    sender_total_debit,
    recipient_amount,
    fee_policy_version,
    fee_basis,
    fee_status,
    idempotency_key,
    metadata
  ) VALUES (
    'testnet',
    v_user.id,
    v_pi_uid,
    NULL,
    'other_external_outflow',
    v_run.id,
    v_day,
    NULL,
    5.0000000,
    v_fee,
    5.0100000,
    5.0000000,
    v_policy.policy_version,
    'complete_tier_fee',
    'payment_pending',
    'testnet-outflow-fee:readiness-test:' || v_run.id::text,
    jsonb_build_object(
      'network', 'testnet',
      'readiness_test', true,
      'readiness_test_key', v_run.test_key,
      'readiness_test_run_id', v_run.id,
      'fee_policy_version', v_policy.policy_version,
      'business_day_timezone', v_policy.business_day_timezone,
      'fee_assessed_at', now(),
      'actor_identity_type', 'testnet_pi_uid'
    )
  )
  RETURNING * INTO v_assessment;

  UPDATE public.testnet_withdrawal_readiness_runs
  SET fee_assessment_id = v_assessment.id,
      updated_at = now()
  WHERE id = v_run.id
    AND network = 'testnet'
  RETURNING * INTO v_run;

  RETURN jsonb_build_object(
    'success', true,
    'network', 'testnet',
    'run', to_jsonb(v_run),
    'assessment', to_jsonb(v_assessment),
    'already_prepared', false
  );
END;
$function$;

-- CREATE OR REPLACE preserves the existing function identity and ACL. Reassert
-- least-privilege execution explicitly: only the backend service role may call it.
ALTER FUNCTION public.create_testnet_withdrawal_readiness_run(uuid,text,text,text,text)
  OWNER TO postgres;
REVOKE ALL ON FUNCTION public.create_testnet_withdrawal_readiness_run(uuid,text,text,text,text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_testnet_withdrawal_readiness_run(uuid,text,text,text,text)
  TO service_role;

COMMENT ON FUNCTION public.create_testnet_withdrawal_readiness_run(uuid,text,text,text,text) IS
  'Testnet-only one-time Stellar SDK withdrawal readiness run. Resolves Pi Browser sandbox UID through users.testnet_pi_uid; preserves global withdrawals paused.';

DO $postflight$
DECLARE
  v_definition text;
  v_function regprocedure := to_regprocedure(
    'public.create_testnet_withdrawal_readiness_run(uuid,text,text,text,text)'
  );
BEGIN
  v_definition := pg_get_functiondef(v_function);

  IF position('u.testnet_pi_uid = v_pi_uid' IN v_definition) = 0
     OR position('u.pi_uid = v_pi_uid' IN v_definition) = 0
     OR position('u.testnet_pi_uid IS NULL' IN v_definition) = 0
     OR position('u.network = ''testnet''' IN v_definition) = 0 THEN
    RAISE EXCEPTION 'POSTCHECK_FAILED: readiness RPC does not implement the dual-identity Testnet lookup';
  END IF;

  IF NOT has_function_privilege(
       'service_role',
       'public.create_testnet_withdrawal_readiness_run(uuid,text,text,text,text)',
       'EXECUTE'
     ) THEN
    RAISE EXCEPTION 'POSTCHECK_FAILED: service_role cannot execute the readiness RPC';
  END IF;

  IF has_function_privilege(
       'anon',
       'public.create_testnet_withdrawal_readiness_run(uuid,text,text,text,text)',
       'EXECUTE'
     ) OR has_function_privilege(
       'authenticated',
       'public.create_testnet_withdrawal_readiness_run(uuid,text,text,text,text)',
       'EXECUTE'
     ) THEN
    RAISE EXCEPTION 'POSTCHECK_FAILED: untrusted database roles can execute the readiness RPC';
  END IF;
END;
$postflight$;

COMMIT;
