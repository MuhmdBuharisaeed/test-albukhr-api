-- ALBUKHR Testnet one-time Stellar SDK Withdrawal readiness test.
-- TESTNET ONLY. This is a separate Super Admin controlled test run, not an
-- investor withdrawal. It deliberately requires withdrawal_enabled = false.
-- The live migration was applied as version 20261216225637.

BEGIN;

DO $preflight$
BEGIN
  IF to_regclass('public.testnet_global_treasury_policy') IS NULL
     OR to_regclass('public.testnet_admin_sessions') IS NULL
     OR to_regclass('public.testnet_withdrawal_readiness_evidence') IS NULL
     OR to_regclass('public.testnet_outflow_fee_assessments') IS NULL
     OR to_regclass('public.testnet_outflow_fee_payment_attempts') IS NULL
     OR to_regclass('public.testnet_platform_fee_ledger') IS NULL THEN
    RAISE EXCEPTION 'PRECHECK_FAILED: Testnet withdrawal readiness prerequisites are missing';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.testnet_outflow_fee_assessments'::regclass
      AND conname = 'testnet_outflow_fee_assessments_source_type_check'
      AND pg_get_constraintdef(oid) LIKE '%other_external_outflow%'
  ) THEN
    RAISE EXCEPTION 'PRECHECK_FAILED: other_external_outflow fee source is not supported';
  END IF;
END;
$preflight$;

CREATE TABLE IF NOT EXISTS public.testnet_withdrawal_readiness_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  network text NOT NULL DEFAULT 'testnet',
  test_key text NOT NULL DEFAULT 'stellar_sdk_withdrawal_v1',
  admin_session_id uuid NOT NULL REFERENCES public.testnet_admin_sessions(id) ON DELETE RESTRICT,
  actor_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  actor_pi_uid text NOT NULL,
  wallet_address text NOT NULL,
  requested_amount numeric(20,7) NOT NULL DEFAULT 5.0000000,
  fee_assessment_id uuid REFERENCES public.testnet_outflow_fee_assessments(id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'fee_pending',
  fee_payment_id text,
  fee_payment_txid text,
  payout_txid text,
  payout_memo text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  reconciled_at timestamptz,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  CONSTRAINT testnet_withdrawal_readiness_runs_network_check CHECK (network = 'testnet'),
  CONSTRAINT testnet_withdrawal_readiness_runs_test_key_check CHECK (test_key = 'stellar_sdk_withdrawal_v1'),
  CONSTRAINT testnet_withdrawal_readiness_runs_amount_check CHECK (requested_amount = 5.0000000),
  CONSTRAINT testnet_withdrawal_readiness_runs_status_check CHECK (status IN ('fee_pending','fee_paid','payout_processing','payout_uncertain','payout_submitted','reconciled')),
  CONSTRAINT testnet_withdrawal_readiness_runs_wallet_check CHECK (wallet_address ~ '^G[A-Z2-7]{55}$'),
  CONSTRAINT testnet_withdrawal_readiness_runs_memo_check CHECK (payout_memo ~ '^ALB-[0-9a-f]{24}$'),
  CONSTRAINT testnet_withdrawal_readiness_runs_actor_check CHECK (length(trim(actor_pi_uid)) > 0),
  CONSTRAINT testnet_withdrawal_readiness_runs_slot_unique UNIQUE (network, test_key),
  CONSTRAINT testnet_withdrawal_readiness_runs_fee_assessment_unique UNIQUE (fee_assessment_id)
);

COMMENT ON TABLE public.testnet_withdrawal_readiness_runs IS
  'One-time Testnet-only Super Admin controlled Stellar payout test. It is not an investor withdrawal and never toggles withdrawal_enabled.';
COMMENT ON COLUMN public.testnet_withdrawal_readiness_runs.requested_amount IS
  'Fixed 5 Pi controlled payout amount for the Stellar SDK readiness test.';
COMMENT ON COLUMN public.testnet_withdrawal_readiness_runs.wallet_address IS
  'Explicitly supplied Pi Testnet destination account for the controlled payout test.';

ALTER TABLE public.testnet_withdrawal_readiness_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.testnet_withdrawal_readiness_runs FROM PUBLIC, anon, authenticated, service_role;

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
  IF coalesce(current_setting('request.jwt.claim.role', true), '') <> 'service_role' THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'SERVICE_ROLE_REQUIRED';
  END IF;
  IF p_admin_session_id IS NULL OR v_pi_uid IS NULL OR v_wallet IS NULL OR v_app_wallet IS NULL OR v_memo IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'READINESS_TEST_FIELDS_REQUIRED';
  END IF;
  IF v_wallet !~ '^G[A-Z2-7]{55}$' OR v_memo !~ '^ALB-[0-9a-f]{24}$' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'READINESS_TEST_DESTINATION_OR_MEMO_INVALID';
  END IF;

  SELECT * INTO v_admin
  FROM public.testnet_admin_sessions s
  WHERE s.id = p_admin_session_id AND s.network = 'testnet'
    AND s.revoked_at IS NULL AND s.expires_at > now()
    AND 'super_admin' = ANY(s.roles)
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'WITHDRAWAL_EVIDENCE_VERIFIER_NOT_ACTIVE_TESTNET_SUPER_ADMIN';
  END IF;

  SELECT * INTO v_user
  FROM public.users u
  WHERE u.pi_uid = v_pi_uid AND u.network = 'testnet'
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'READINESS_TEST_PI_USER_NOT_REGISTERED';
  END IF;

  SELECT * INTO v_policy
  FROM public.testnet_global_treasury_policy p
  WHERE p.singleton_id = 1 AND p.network = 'testnet'
  FOR SHARE;
  IF NOT FOUND OR v_policy.active IS DISTINCT FROM true THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'TESTNET_GLOBAL_TREASURY_POLICY_INACTIVE';
  END IF;
  IF v_policy.withdrawal_enabled IS DISTINCT FROM false THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'READINESS_TEST_REQUIRES_WITHDRAWALS_PAUSED';
  END IF;
  IF nullif(trim(coalesce(v_policy.treasury_wallet, '')), '') IS NULL OR trim(v_policy.treasury_wallet) IS DISTINCT FROM v_app_wallet THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'GLOBAL_TREASURY_WALLET_MISMATCH';
  END IF;
  IF v_wallet = v_app_wallet THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'READINESS_TEST_DESTINATION_MUST_DIFFER_FROM_APP_WALLET';
  END IF;
  IF coalesce(v_policy.fee_tier_size, 0) <= 0 OR coalesce(v_policy.fee_per_tier, 0) < 0 OR
     coalesce(v_policy.business_day_timezone, '') = '' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'GLOBAL_TREASURY_CONFIGURATION_INCOMPLETE';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('albukhr:testnet:readiness-test:stellar_sdk_withdrawal_v1', 0));
  SELECT * INTO v_run
  FROM public.testnet_withdrawal_readiness_runs r
  WHERE r.network = 'testnet' AND r.test_key = 'stellar_sdk_withdrawal_v1'
  FOR UPDATE;
  IF FOUND THEN
    IF v_run.actor_user_id IS DISTINCT FROM v_user.id OR v_run.actor_pi_uid IS DISTINCT FROM v_pi_uid OR
       v_run.wallet_address IS DISTINCT FROM v_wallet OR v_run.payout_memo IS DISTINCT FROM v_memo THEN
      RAISE EXCEPTION USING ERRCODE = '23505', MESSAGE = 'READINESS_TEST_ALREADY_BOUND_TO_DIFFERENT_ACTOR_OR_WALLET';
    END IF;
    SELECT * INTO v_assessment
    FROM public.testnet_outflow_fee_assessments a
    WHERE a.id = v_run.fee_assessment_id AND a.network = 'testnet';
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'READINESS_TEST_FEE_ASSESSMENT_MISSING';
    END IF;
    RETURN jsonb_build_object('success', true, 'network', 'testnet', 'run', to_jsonb(v_run),
      'assessment', to_jsonb(v_assessment), 'already_prepared', true);
  END IF;

  v_fee := round(floor(5.0000000 / v_policy.fee_tier_size) * v_policy.fee_per_tier, 7);
  IF v_fee IS DISTINCT FROM 0.0100000 THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'READINESS_TEST_EXPECTED_FEE_MUST_BE_0_01_PI';
  END IF;
  v_day := (now() AT TIME ZONE v_policy.business_day_timezone)::date;

  INSERT INTO public.testnet_withdrawal_readiness_runs (
    network, test_key, admin_session_id, actor_user_id, actor_pi_uid,
    wallet_address, requested_amount, payout_memo, status, metadata
  ) VALUES (
    'testnet', 'stellar_sdk_withdrawal_v1', v_admin.id, v_user.id, v_pi_uid,
    v_wallet, 5.0000000, v_memo, 'fee_pending',
    jsonb_build_object('network', 'testnet', 'test_type', 'stellar_sdk_withdrawal_readiness',
      'withdrawal_enabled_at_prepare', false, 'prepared_by_admin_session_id', v_admin.id)
  ) RETURNING * INTO v_run;

  INSERT INTO public.testnet_outflow_fee_assessments (
    network, actor_user_id, actor_pi_uid, project_id, source_type, source_id,
    local_day, sub_tier_ordinal, requested_amount, fee_amount, sender_total_debit,
    recipient_amount, fee_policy_version, fee_basis, fee_status, idempotency_key, metadata
  ) VALUES (
    'testnet', v_user.id, v_pi_uid, NULL, 'other_external_outflow', v_run.id,
    v_day, NULL, 5.0000000, v_fee, 5.0100000, 5.0000000,
    v_policy.policy_version, 'complete_tier_fee', 'payment_pending',
    'testnet-outflow-fee:readiness-test:' || v_run.id::text,
    jsonb_build_object('network', 'testnet', 'readiness_test', true,
      'readiness_test_key', v_run.test_key, 'readiness_test_run_id', v_run.id,
      'fee_policy_version', v_policy.policy_version, 'business_day_timezone', v_policy.business_day_timezone,
      'fee_assessed_at', now())
  ) RETURNING * INTO v_assessment;

  UPDATE public.testnet_withdrawal_readiness_runs
  SET fee_assessment_id = v_assessment.id, updated_at = now()
  WHERE id = v_run.id AND network = 'testnet'
  RETURNING * INTO v_run;

  RETURN jsonb_build_object('success', true, 'network', 'testnet', 'run', to_jsonb(v_run),
    'assessment', to_jsonb(v_assessment), 'already_prepared', false);
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_testnet_withdrawal_readiness_run(p_admin_session_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_admin public.testnet_admin_sessions%ROWTYPE;
  v_run public.testnet_withdrawal_readiness_runs%ROWTYPE;
  v_assessment public.testnet_outflow_fee_assessments%ROWTYPE;
BEGIN
  IF coalesce(current_setting('request.jwt.claim.role', true), '') <> 'service_role' THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'SERVICE_ROLE_REQUIRED';
  END IF;
  SELECT * INTO v_admin FROM public.testnet_admin_sessions s
  WHERE s.id = p_admin_session_id AND s.network = 'testnet'
    AND s.revoked_at IS NULL AND s.expires_at > now()
    AND 'super_admin' = ANY(s.roles)
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'WITHDRAWAL_EVIDENCE_VERIFIER_NOT_ACTIVE_TESTNET_SUPER_ADMIN';
  END IF;
  SELECT * INTO v_run FROM public.testnet_withdrawal_readiness_runs r
  WHERE r.network = 'testnet' AND r.test_key = 'stellar_sdk_withdrawal_v1';
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', true, 'network', 'testnet', 'run', NULL, 'assessment', NULL);
  END IF;
  SELECT * INTO v_assessment FROM public.testnet_outflow_fee_assessments a
  WHERE a.id = v_run.fee_assessment_id AND a.network = 'testnet';
  RETURN jsonb_build_object('success', true, 'network', 'testnet', 'run', to_jsonb(v_run),
    'assessment', CASE WHEN v_assessment.id IS NULL THEN NULL ELSE to_jsonb(v_assessment) END);
END;
$function$;

CREATE OR REPLACE FUNCTION public.mark_testnet_withdrawal_readiness_fee_paid(
  p_admin_session_id uuid, p_run_id uuid, p_assessment_id uuid,
  p_actor_pi_uid text, p_payment_id text, p_payment_txid text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_admin public.testnet_admin_sessions%ROWTYPE;
  v_run public.testnet_withdrawal_readiness_runs%ROWTYPE;
  v_assessment public.testnet_outflow_fee_assessments%ROWTYPE;
  v_payment_id text := nullif(trim(coalesce(p_payment_id, '')), '');
  v_txid text := lower(nullif(trim(coalesce(p_payment_txid, '')), ''));
  v_pi_uid text := nullif(trim(coalesce(p_actor_pi_uid, '')), '');
BEGIN
  IF coalesce(current_setting('request.jwt.claim.role', true), '') <> 'service_role' THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'SERVICE_ROLE_REQUIRED';
  END IF;
  SELECT * INTO v_admin FROM public.testnet_admin_sessions s
  WHERE s.id = p_admin_session_id AND s.network = 'testnet'
    AND s.revoked_at IS NULL AND s.expires_at > now()
    AND 'super_admin' = ANY(s.roles)
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'WITHDRAWAL_EVIDENCE_VERIFIER_NOT_ACTIVE_TESTNET_SUPER_ADMIN';
  END IF;
  IF p_run_id IS NULL OR p_assessment_id IS NULL OR v_pi_uid IS NULL OR v_payment_id IS NULL OR v_txid !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'READINESS_TEST_FEE_FIELDS_INVALID';
  END IF;
  SELECT * INTO v_run FROM public.testnet_withdrawal_readiness_runs r
  WHERE r.id = p_run_id AND r.network = 'testnet' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'READINESS_TEST_RUN_NOT_FOUND'; END IF;
  IF v_run.fee_assessment_id IS DISTINCT FROM p_assessment_id OR v_run.actor_pi_uid IS DISTINCT FROM v_pi_uid THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'READINESS_TEST_FEE_ACTOR_OR_ASSESSMENT_MISMATCH';
  END IF;
  SELECT * INTO v_assessment FROM public.testnet_outflow_fee_assessments a
  WHERE a.id = p_assessment_id AND a.network = 'testnet' FOR UPDATE;
  IF NOT FOUND OR v_assessment.source_type IS DISTINCT FROM 'other_external_outflow' OR
     v_assessment.source_id IS DISTINCT FROM v_run.id OR v_assessment.actor_pi_uid IS DISTINCT FROM v_pi_uid OR
     v_assessment.fee_status IS DISTINCT FROM 'paid' OR v_assessment.fee_payment_id IS DISTINCT FROM v_payment_id OR
     v_assessment.fee_payment_txid IS DISTINCT FROM v_txid THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'READINESS_TEST_FEE_PAYMENT_NOT_VERIFIED';
  END IF;
  IF v_run.status = 'fee_paid' THEN
    IF v_run.fee_payment_id IS DISTINCT FROM v_payment_id OR v_run.fee_payment_txid IS DISTINCT FROM v_txid THEN
      RAISE EXCEPTION USING ERRCODE = '23505', MESSAGE = 'READINESS_TEST_FEE_PAYMENT_MISMATCH';
    END IF;
    RETURN jsonb_build_object('success', true, 'network', 'testnet', 'run', to_jsonb(v_run), 'already_recorded', true);
  END IF;
  IF v_run.status IS DISTINCT FROM 'fee_pending' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'READINESS_TEST_NOT_WAITING_FOR_FEE';
  END IF;
  UPDATE public.testnet_withdrawal_readiness_runs
  SET status = 'fee_paid', fee_payment_id = v_payment_id, fee_payment_txid = v_txid,
      updated_at = now(), metadata = metadata || jsonb_build_object('fee_paid_at', now(), 'fee_payment_txid', v_txid)
  WHERE id = v_run.id AND network = 'testnet' RETURNING * INTO v_run;
  RETURN jsonb_build_object('success', true, 'network', 'testnet', 'run', to_jsonb(v_run));
END;
$function$;

CREATE OR REPLACE FUNCTION public.claim_testnet_withdrawal_readiness_payout(p_admin_session_id uuid, p_run_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_admin public.testnet_admin_sessions%ROWTYPE;
  v_run public.testnet_withdrawal_readiness_runs%ROWTYPE;
  v_policy public.testnet_global_treasury_policy%ROWTYPE;
  v_assessment public.testnet_outflow_fee_assessments%ROWTYPE;
BEGIN
  IF coalesce(current_setting('request.jwt.claim.role', true), '') <> 'service_role' THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'SERVICE_ROLE_REQUIRED';
  END IF;
  SELECT * INTO v_admin FROM public.testnet_admin_sessions s
  WHERE s.id = p_admin_session_id AND s.network = 'testnet'
    AND s.revoked_at IS NULL AND s.expires_at > now() AND 'super_admin' = ANY(s.roles)
  FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'WITHDRAWAL_EVIDENCE_VERIFIER_NOT_ACTIVE_TESTNET_SUPER_ADMIN'; END IF;
  SELECT * INTO v_policy FROM public.testnet_global_treasury_policy p
  WHERE p.singleton_id = 1 AND p.network = 'testnet' FOR SHARE;
  IF NOT FOUND OR v_policy.active IS DISTINCT FROM true THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'TESTNET_GLOBAL_TREASURY_POLICY_INACTIVE';
  END IF;
  IF v_policy.withdrawal_enabled IS DISTINCT FROM false THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'READINESS_TEST_REQUIRES_WITHDRAWALS_PAUSED';
  END IF;
  SELECT * INTO v_run FROM public.testnet_withdrawal_readiness_runs r
  WHERE r.id = p_run_id AND r.network = 'testnet' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'READINESS_TEST_RUN_NOT_FOUND'; END IF;
  SELECT * INTO v_assessment FROM public.testnet_outflow_fee_assessments a
  WHERE a.id = v_run.fee_assessment_id AND a.network = 'testnet' FOR SHARE;
  IF NOT FOUND OR v_assessment.fee_status IS DISTINCT FROM 'paid' OR
     v_assessment.fee_payment_txid IS DISTINCT FROM v_run.fee_payment_txid OR v_run.status IS DISTINCT FROM 'fee_paid' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'READINESS_TEST_FEE_MUST_BE_PAID_BEFORE_PAYOUT';
  END IF;
  UPDATE public.testnet_withdrawal_readiness_runs
  SET status = 'payout_processing', admin_session_id = v_admin.id, updated_at = now(),
      metadata = metadata || jsonb_build_object('payout_claimed_at', now(), 'claimed_by_admin_session_id', v_admin.id)
  WHERE id = v_run.id AND network = 'testnet' RETURNING * INTO v_run;
  RETURN jsonb_build_object('success', true, 'network', 'testnet', 'run', to_jsonb(v_run));
END;
$function$;

CREATE OR REPLACE FUNCTION public.mark_testnet_withdrawal_readiness_payout_uncertain(p_admin_session_id uuid, p_run_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_admin public.testnet_admin_sessions%ROWTYPE;
  v_run public.testnet_withdrawal_readiness_runs%ROWTYPE;
BEGIN
  IF coalesce(current_setting('request.jwt.claim.role', true), '') <> 'service_role' THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'SERVICE_ROLE_REQUIRED';
  END IF;
  SELECT * INTO v_admin FROM public.testnet_admin_sessions s
  WHERE s.id = p_admin_session_id AND s.network = 'testnet'
    AND s.revoked_at IS NULL AND s.expires_at > now() AND 'super_admin' = ANY(s.roles)
  FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'WITHDRAWAL_EVIDENCE_VERIFIER_NOT_ACTIVE_TESTNET_SUPER_ADMIN'; END IF;
  SELECT * INTO v_run FROM public.testnet_withdrawal_readiness_runs r
  WHERE r.id = p_run_id AND r.network = 'testnet' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'READINESS_TEST_RUN_NOT_FOUND'; END IF;
  IF v_run.status = 'payout_uncertain' THEN
    RETURN jsonb_build_object('success', true, 'network', 'testnet', 'run', to_jsonb(v_run), 'already_uncertain', true);
  END IF;
  IF v_run.status IS DISTINCT FROM 'payout_processing' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'READINESS_TEST_PAYOUT_NOT_PROCESSING';
  END IF;
  UPDATE public.testnet_withdrawal_readiness_runs
  SET status = 'payout_uncertain', updated_at = now(),
      metadata = metadata || jsonb_build_object('payout_uncertain_at', now())
  WHERE id = v_run.id AND network = 'testnet' RETURNING * INTO v_run;
  RETURN jsonb_build_object('success', true, 'network', 'testnet', 'run', to_jsonb(v_run));
END;
$function$;

CREATE OR REPLACE FUNCTION public.record_testnet_withdrawal_readiness_payout(p_admin_session_id uuid, p_run_id uuid, p_txid text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_admin public.testnet_admin_sessions%ROWTYPE;
  v_run public.testnet_withdrawal_readiness_runs%ROWTYPE;
  v_txid text := lower(nullif(trim(coalesce(p_txid, '')), ''));
BEGIN
  IF coalesce(current_setting('request.jwt.claim.role', true), '') <> 'service_role' THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'SERVICE_ROLE_REQUIRED';
  END IF;
  SELECT * INTO v_admin FROM public.testnet_admin_sessions s
  WHERE s.id = p_admin_session_id AND s.network = 'testnet'
    AND s.revoked_at IS NULL AND s.expires_at > now() AND 'super_admin' = ANY(s.roles)
  FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'WITHDRAWAL_EVIDENCE_VERIFIER_NOT_ACTIVE_TESTNET_SUPER_ADMIN'; END IF;
  IF v_txid !~ '^[a-f0-9]{64}$' THEN RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'READINESS_TEST_PAYOUT_TXID_INVALID'; END IF;
  SELECT * INTO v_run FROM public.testnet_withdrawal_readiness_runs r
  WHERE r.id = p_run_id AND r.network = 'testnet' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'READINESS_TEST_RUN_NOT_FOUND'; END IF;
  IF v_run.payout_txid IS NOT NULL THEN
    IF v_run.payout_txid IS DISTINCT FROM v_txid THEN RAISE EXCEPTION USING ERRCODE = '23505', MESSAGE = 'READINESS_TEST_PAYOUT_TXID_MISMATCH'; END IF;
    RETURN jsonb_build_object('success', true, 'network', 'testnet', 'run', to_jsonb(v_run), 'already_recorded', true);
  END IF;
  IF v_run.status NOT IN ('payout_processing','payout_uncertain') THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'READINESS_TEST_PAYOUT_NOT_CLAIMED';
  END IF;
  UPDATE public.testnet_withdrawal_readiness_runs
  SET status = 'payout_submitted', payout_txid = v_txid, updated_at = now(),
      metadata = metadata || jsonb_build_object('payout_submitted_at', now(), 'payout_txid', v_txid)
  WHERE id = v_run.id AND network = 'testnet' RETURNING * INTO v_run;
  UPDATE public.testnet_outflow_fee_assessments SET payout_txid = v_txid, updated_at = now()
  WHERE id = v_run.fee_assessment_id AND network = 'testnet';
  RETURN jsonb_build_object('success', true, 'network', 'testnet', 'run', to_jsonb(v_run));
END;
$function$;

CREATE OR REPLACE FUNCTION public.complete_testnet_withdrawal_readiness_reconciliation(p_admin_session_id uuid, p_run_id uuid, p_txid text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_admin public.testnet_admin_sessions%ROWTYPE;
  v_run public.testnet_withdrawal_readiness_runs%ROWTYPE;
  v_assessment public.testnet_outflow_fee_assessments%ROWTYPE;
  v_txid text := lower(nullif(trim(coalesce(p_txid, '')), ''));
BEGIN
  IF coalesce(current_setting('request.jwt.claim.role', true), '') <> 'service_role' THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'SERVICE_ROLE_REQUIRED';
  END IF;
  SELECT * INTO v_admin FROM public.testnet_admin_sessions s
  WHERE s.id = p_admin_session_id AND s.network = 'testnet'
    AND s.revoked_at IS NULL AND s.expires_at > now() AND 'super_admin' = ANY(s.roles)
  FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'WITHDRAWAL_EVIDENCE_VERIFIER_NOT_ACTIVE_TESTNET_SUPER_ADMIN'; END IF;
  IF v_txid !~ '^[a-f0-9]{64}$' THEN RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'READINESS_TEST_RECONCILIATION_TXID_INVALID'; END IF;
  SELECT * INTO v_run FROM public.testnet_withdrawal_readiness_runs r
  WHERE r.id = p_run_id AND r.network = 'testnet' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'READINESS_TEST_RUN_NOT_FOUND'; END IF;
  IF v_run.status = 'reconciled' THEN
    IF v_run.payout_txid IS DISTINCT FROM v_txid THEN RAISE EXCEPTION USING ERRCODE = '23505', MESSAGE = 'READINESS_TEST_PAYOUT_TXID_MISMATCH'; END IF;
    RETURN jsonb_build_object('success', true, 'network', 'testnet', 'run', to_jsonb(v_run), 'already_reconciled', true);
  END IF;
  IF v_run.status NOT IN ('payout_processing','payout_uncertain','payout_submitted') THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'READINESS_TEST_PAYOUT_NOT_RECONCILABLE';
  END IF;
  IF v_run.payout_txid IS NOT NULL AND v_run.payout_txid IS DISTINCT FROM v_txid THEN
    RAISE EXCEPTION USING ERRCODE = '23505', MESSAGE = 'READINESS_TEST_PAYOUT_TXID_MISMATCH';
  END IF;
  SELECT * INTO v_assessment FROM public.testnet_outflow_fee_assessments a
  WHERE a.id = v_run.fee_assessment_id AND a.network = 'testnet' FOR SHARE;
  IF NOT FOUND OR v_assessment.fee_status IS DISTINCT FROM 'paid' OR v_assessment.fee_payment_txid IS DISTINCT FROM v_run.fee_payment_txid THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'READINESS_TEST_FEE_MUST_BE_PAID_BEFORE_RECONCILIATION';
  END IF;
  UPDATE public.testnet_withdrawal_readiness_runs
  SET status = 'reconciled', payout_txid = v_txid, reconciled_at = now(), updated_at = now(),
      metadata = metadata || jsonb_build_object('reconciled_at', now(), 'reconciled_txid', v_txid)
  WHERE id = v_run.id AND network = 'testnet' RETURNING * INTO v_run;
  UPDATE public.testnet_outflow_fee_assessments SET payout_txid = v_txid, updated_at = now()
  WHERE id = v_run.fee_assessment_id AND network = 'testnet';
  RETURN jsonb_build_object('success', true, 'network', 'testnet', 'run', to_jsonb(v_run));
END;
$function$;

CREATE OR REPLACE FUNCTION public.guard_testnet_withdrawal_readiness_evidence_actual_run()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_run public.testnet_withdrawal_readiness_runs%ROWTYPE;
BEGIN
  IF NEW.status IS DISTINCT FROM 'verified' THEN RETURN NEW; END IF;
  SELECT * INTO v_run FROM public.testnet_withdrawal_readiness_runs r
  WHERE r.network = 'testnet' AND r.id::text = trim(coalesce(NEW.test_run_reference, ''))
    AND r.status = 'reconciled'
  FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'READINESS_EVIDENCE_REQUIRES_RECONCILED_TEST_RUN'; END IF;
  IF NEW.evidence_key = 'u2a_fee_payment' AND NEW.testnet_transaction_reference IS DISTINCT FROM v_run.fee_payment_txid THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'READINESS_EVIDENCE_FEE_TXID_MISMATCH';
  END IF;
  IF NEW.evidence_key IN ('a2u_payout','reconciliation') AND NEW.testnet_transaction_reference IS DISTINCT FROM v_run.payout_txid THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'READINESS_EVIDENCE_PAYOUT_TXID_MISMATCH';
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.create_testnet_withdrawal_readiness_run(uuid,text,text,text,text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_testnet_withdrawal_readiness_run(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mark_testnet_withdrawal_readiness_fee_paid(uuid,uuid,uuid,text,text,text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_testnet_withdrawal_readiness_payout(uuid,uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mark_testnet_withdrawal_readiness_payout_uncertain(uuid,uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.record_testnet_withdrawal_readiness_payout(uuid,uuid,text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.complete_testnet_withdrawal_readiness_reconciliation(uuid,uuid,text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_testnet_withdrawal_readiness_evidence_actual_run() FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.create_testnet_withdrawal_readiness_run(uuid,text,text,text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.get_testnet_withdrawal_readiness_run(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.mark_testnet_withdrawal_readiness_fee_paid(uuid,uuid,uuid,text,text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_testnet_withdrawal_readiness_payout(uuid,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.mark_testnet_withdrawal_readiness_payout_uncertain(uuid,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.record_testnet_withdrawal_readiness_payout(uuid,uuid,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_testnet_withdrawal_readiness_reconciliation(uuid,uuid,text) TO service_role;

DROP TRIGGER IF EXISTS testnet_withdrawal_readiness_evidence_actual_run_guard ON public.testnet_withdrawal_readiness_evidence;
CREATE TRIGGER testnet_withdrawal_readiness_evidence_actual_run_guard
  BEFORE INSERT OR UPDATE ON public.testnet_withdrawal_readiness_evidence
  FOR EACH ROW EXECUTE FUNCTION public.guard_testnet_withdrawal_readiness_evidence_actual_run();

DO $postflight$
BEGIN
  IF to_regprocedure('public.create_testnet_withdrawal_readiness_run(uuid,text,text,text,text)') IS NULL
     OR to_regprocedure('public.get_testnet_withdrawal_readiness_run(uuid)') IS NULL
     OR to_regprocedure('public.claim_testnet_withdrawal_readiness_payout(uuid,uuid)') IS NULL
     OR to_regprocedure('public.complete_testnet_withdrawal_readiness_reconciliation(uuid,uuid,text)') IS NULL THEN
    RAISE EXCEPTION 'POSTCHECK_FAILED: readiness test RPCs are missing';
  END IF;
  IF has_table_privilege('anon','public.testnet_withdrawal_readiness_runs','SELECT')
     OR has_table_privilege('authenticated','public.testnet_withdrawal_readiness_runs','SELECT')
     OR has_table_privilege('service_role','public.testnet_withdrawal_readiness_runs','SELECT')
     OR has_table_privilege('service_role','public.testnet_withdrawal_readiness_runs','INSERT')
     OR has_table_privilege('service_role','public.testnet_withdrawal_readiness_runs','UPDATE')
     OR has_table_privilege('service_role','public.testnet_withdrawal_readiness_runs','DELETE') THEN
    RAISE EXCEPTION 'POSTCHECK_FAILED: readiness run table is directly accessible';
  END IF;
  IF has_function_privilege('anon','public.create_testnet_withdrawal_readiness_run(uuid,text,text,text,text)','EXECUTE')
     OR has_function_privilege('authenticated','public.create_testnet_withdrawal_readiness_run(uuid,text,text,text,text)','EXECUTE')
     OR NOT has_function_privilege('service_role','public.create_testnet_withdrawal_readiness_run(uuid,text,text,text,text)','EXECUTE') THEN
    RAISE EXCEPTION 'POSTCHECK_FAILED: readiness RPC grants are not service_role-only';
  END IF;
END;
$postflight$;

COMMIT;
