-- ALBUKHR Testnet Withdrawal Readiness — single-claim payout CAS hardening.
-- Testnet only. This prevents concurrent Super Admin requests from claiming
-- the one-time readiness payout more than once.
BEGIN;

CREATE OR REPLACE FUNCTION public.claim_testnet_withdrawal_readiness_payout(
  p_admin_session_id uuid,
  p_run_id uuid
)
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

  SELECT * INTO v_admin
  FROM public.testnet_admin_sessions s
  WHERE s.id = p_admin_session_id
    AND s.network = 'testnet'
    AND s.revoked_at IS NULL
    AND s.expires_at > now()
    AND 'super_admin' = ANY(s.roles)
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'WITHDRAWAL_EVIDENCE_VERIFIER_NOT_ACTIVE_TESTNET_SUPER_ADMIN';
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

  SELECT * INTO v_run
  FROM public.testnet_withdrawal_readiness_runs r
  WHERE r.id = p_run_id
    AND r.network = 'testnet'
    AND r.test_key = 'stellar_sdk_withdrawal_v1'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'READINESS_TEST_RUN_NOT_FOUND';
  END IF;

  -- The one-time payout may be claimed only once, from fee_paid.
  -- A second/concurrent request sees the new status after acquiring the row lock.
  IF v_run.status IS DISTINCT FROM 'fee_paid' OR v_run.payout_txid IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'READINESS_TEST_PAYOUT_ALREADY_CLAIMED';
  END IF;

  SELECT * INTO v_assessment
  FROM public.testnet_outflow_fee_assessments a
  WHERE a.id = v_run.fee_assessment_id
    AND a.network = 'testnet'
  FOR SHARE;

  IF NOT FOUND
     OR v_assessment.source_type IS DISTINCT FROM 'other_external_outflow'
     OR v_assessment.source_id IS DISTINCT FROM v_run.id
     OR v_assessment.fee_status IS DISTINCT FROM 'paid'
     OR v_assessment.fee_payment_txid IS DISTINCT FROM v_run.fee_payment_txid
     OR v_run.fee_payment_id IS NULL
     OR v_run.fee_payment_txid IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'READINESS_TEST_FEE_MUST_BE_PAID_BEFORE_PAYOUT';
  END IF;

  UPDATE public.testnet_withdrawal_readiness_runs
  SET status = 'payout_processing',
      admin_session_id = v_admin.id,
      updated_at = now(),
      metadata = metadata || jsonb_build_object(
        'payout_claimed_at', now(),
        'claimed_by_admin_session_id', v_admin.id
      )
  WHERE id = v_run.id
    AND network = 'testnet'
    AND status = 'fee_paid'
    AND payout_txid IS NULL
  RETURNING * INTO v_run;

  IF v_run.id IS NULL OR v_run.status IS DISTINCT FROM 'payout_processing' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'READINESS_TEST_PAYOUT_ALREADY_CLAIMED';
  END IF;

  RETURN jsonb_build_object('success', true, 'network', 'testnet', 'run', to_jsonb(v_run));
END;
$function$;

-- Preserve the existing service_role-only RPC boundary.
REVOKE ALL ON FUNCTION public.claim_testnet_withdrawal_readiness_payout(uuid,uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_testnet_withdrawal_readiness_payout(uuid,uuid)
  TO service_role;

DO $postflight$
DECLARE
  v_definition text;
BEGIN
  SELECT pg_get_functiondef(
    'public.claim_testnet_withdrawal_readiness_payout(uuid,uuid)'::regprocedure
  ) INTO v_definition;

  IF position('v_run.status IS DISTINCT FROM ''fee_paid''' IN v_definition) = 0
     OR position('AND status = ''fee_paid''' IN v_definition) = 0
     OR position('READINESS_TEST_PAYOUT_ALREADY_CLAIMED' IN v_definition) = 0 THEN
    RAISE EXCEPTION 'POSTCHECK_FAILED: readiness payout claim is not single-use';
  END IF;

  IF has_function_privilege('anon', 'public.claim_testnet_withdrawal_readiness_payout(uuid,uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.claim_testnet_withdrawal_readiness_payout(uuid,uuid)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.claim_testnet_withdrawal_readiness_payout(uuid,uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'POSTCHECK_FAILED: readiness payout claim privileges changed';
  END IF;
END;
$postflight$;

COMMIT;
