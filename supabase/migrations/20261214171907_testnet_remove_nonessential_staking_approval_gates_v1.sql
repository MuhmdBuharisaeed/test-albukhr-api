
-- ALBUKHR Testnet only:
-- Remove per-project risk-control review/approval and the obsolete
-- 100 PI / 25% intake capacity gates without weakening Pi payment,
-- ledger, reward-reserve or asset-coverage controls.
-- Mainnet objects are never referenced by unqualified network writes.

CREATE OR REPLACE FUNCTION public.create_testnet_stake_intent(
  p_project_id uuid,
  p_project_code text,
  p_pi_uid text,
  p_amount numeric,
  p_duration_days integer
)
RETURNS public.testnet_stake_intents
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_project public.projects%ROWTYPE;
  v_treasury public.project_treasury%ROWTYPE;
  v_policy public.testnet_global_treasury_policy%ROWTYPE;
  v_risk_policy jsonb;
  v_coverage record;
  v_intent public.testnet_stake_intents%ROWTYPE;
  v_term public.project_staking_terms%ROWTYPE;
  v_reward_cap numeric;
  v_amount numeric := round(coalesce(p_amount, 0)::numeric, 7);
  v_uid text := nullif(trim(p_pi_uid), '');
  v_reward_rate numeric;
  v_min_stake numeric;
  v_reward numeric;
  v_capital_reserve_percent numeric;
  v_maximum_deployment_percent numeric;
BEGIN
  IF p_project_id IS NULL OR nullif(trim(p_project_code), '') IS NULL THEN
    RAISE EXCEPTION USING errcode = '22023', message = 'PROJECT_ID_AND_CODE_REQUIRED';
  END IF;
  IF v_uid IS NULL THEN
    RAISE EXCEPTION USING errcode = '22023', message = 'PI_UID_REQUIRED';
  END IF;
  IF v_amount <= 0 OR p_duration_days IS NULL OR p_duration_days <= 0 THEN
    RAISE EXCEPTION USING errcode = '22023', message = 'STAKE_AMOUNT_AND_DURATION_REQUIRED';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('albukhr:testnet:staking:' || p_project_id::text, 0)
  );

  IF EXISTS (
    SELECT 1
    FROM public.testnet_stake_intents
    WHERE project_id = p_project_id
      AND network = 'testnet'
      AND pi_uid = v_uid
      AND status = 'pending_payment'
  ) THEN
    RAISE EXCEPTION USING errcode = '23505', message = 'STAKE_INTENT_ALREADY_PENDING';
  END IF;

  SELECT *
  INTO v_project
  FROM public.projects
  WHERE id = p_project_id
    AND project_code = trim(p_project_code)
    AND network = 'testnet'
    AND status = 'approved'
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION USING errcode = '22023', message = 'PROJECT_NOT_APPROVED_FOR_TESTNET_STAKING';
  END IF;

  SELECT *
  INTO v_policy
  FROM public.testnet_global_treasury_policy
  WHERE singleton_id = 1
    AND network = 'testnet'
  FOR SHARE;

  IF NOT FOUND OR v_policy.active IS DISTINCT FROM true
     OR v_policy.staking_policy_active IS DISTINCT FROM true THEN
    RAISE EXCEPTION USING errcode = '55000', message = 'GLOBAL_STAKING_POLICY_INACTIVE';
  END IF;

  IF NOT coalesce(p_duration_days = ANY(v_policy.allowed_duration_days), false) THEN
    RAISE EXCEPTION USING errcode = '22023', message = 'STAKING_DURATION_NOT_ALLOWED';
  END IF;

  SELECT *
  INTO v_term
  FROM public.project_staking_terms
  WHERE project_code = v_project.project_code
    AND network = 'testnet'
    AND duration_days = p_duration_days
    AND active IS TRUE
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION USING errcode = '55000', message = 'STAKING_OFFER_NOT_CONFIGURED';
  END IF;

  IF jsonb_typeof(v_policy.staking_reward_rates_by_duration) IS DISTINCT FROM 'object'
     OR nullif(v_policy.staking_reward_rates_by_duration ->> p_duration_days::text, '') IS NULL THEN
    RAISE EXCEPTION USING errcode = '55000', message = 'STAKING_REWARD_LIMIT_NOT_CONFIGURED';
  END IF;

  v_reward_cap := (v_policy.staking_reward_rates_by_duration ->> p_duration_days::text)::numeric;
  v_reward_rate := v_term.reward_rate;

  IF v_reward_cap <= 0 OR v_reward_cap > 1
     OR v_reward_rate IS NULL OR v_reward_rate <= 0
     OR v_reward_rate > v_reward_cap THEN
    RAISE EXCEPTION USING errcode = '22023', message = 'STAKING_REWARD_RATE_EXCEEDS_ALBUKHR_LIMIT';
  END IF;

  v_min_stake := v_policy.staking_minimum_stake_amount;

  IF v_min_stake IS NULL OR v_min_stake <= 0 OR v_amount < v_min_stake
     OR v_term.min_stake IS NULL OR v_amount < v_term.min_stake THEN
    RAISE EXCEPTION USING errcode = '22023', message = 'STAKE_AMOUNT_BELOW_GLOBAL_MINIMUM';
  END IF;

  -- These percentages remain accounting allocations on each stake.
  -- They are not admission ceilings on total active principal.
  v_risk_policy := v_policy.staking_universal_risk_policy;

  IF jsonb_typeof(v_risk_policy) IS DISTINCT FROM 'object'
     OR nullif(v_risk_policy ->> 'capital_reserve_percent', '') IS NULL
     OR nullif(v_risk_policy ->> 'maximum_deployment_percent', '') IS NULL THEN
    RAISE EXCEPTION USING errcode = '55000', message = 'GLOBAL_UNIVERSAL_RISK_POLICY_NOT_CONFIGURED';
  END IF;

  v_capital_reserve_percent := (v_risk_policy ->> 'capital_reserve_percent')::numeric;
  v_maximum_deployment_percent := (v_risk_policy ->> 'maximum_deployment_percent')::numeric;

  IF v_capital_reserve_percent < 0 OR v_capital_reserve_percent > 100
     OR v_maximum_deployment_percent < 0 OR v_maximum_deployment_percent > 100
     OR v_capital_reserve_percent + v_maximum_deployment_percent > 100 THEN
    RAISE EXCEPTION USING errcode = '22023', message = 'GLOBAL_UNIVERSAL_RISK_POLICY_INVALID';
  END IF;

  SELECT *
  INTO v_treasury
  FROM public.project_treasury
  WHERE project_id = p_project_id
    AND network = 'testnet'
  FOR SHARE;

  IF NOT FOUND
     OR v_treasury.status IS DISTINCT FROM 'active'
     OR nullif(btrim(v_treasury.treasury_wallet), '') IS NULL
     OR nullif(btrim(v_policy.treasury_wallet), '') IS NULL
     OR btrim(v_treasury.treasury_wallet) IS DISTINCT FROM btrim(v_policy.treasury_wallet)
     OR v_treasury.required_liquidity IS NULL
     OR v_treasury.verified_liquidity IS NULL
     OR v_treasury.required_liquidity < v_policy.minimum_project_liquidity
     OR v_treasury.verified_liquidity < greatest(v_policy.minimum_project_liquidity, v_treasury.required_liquidity) THEN
    RAISE EXCEPTION USING errcode = '22023', message = 'PROJECT_LIQUIDITY_REQUIREMENT_NOT_MET';
  END IF;

  v_reward := round(v_amount * v_reward_rate, 7);

  IF v_reward <= 0 THEN
    RAISE EXCEPTION USING errcode = '22023', message = 'STAKE_REWARD_MUST_BE_POSITIVE';
  END IF;

  SELECT *
  INTO v_coverage
  FROM public.get_testnet_staking_coverage(p_project_id);

  IF NOT FOUND OR coalesce(v_coverage.staking_eligible, false) IS NOT TRUE THEN
    RAISE EXCEPTION USING errcode = '22003', message = 'STAKING_LIQUIDITY_COVERAGE_NOT_ELIGIBLE';
  END IF;

  IF coalesce(v_coverage.owner_liquidity_available, 0) < v_reward THEN
    RAISE EXCEPTION USING errcode = '22003', message = 'REWARD_LIQUIDITY_RESERVE_INSUFFICIENT';
  END IF;

  -- The whole new obligation (principal + reward) must be asset-backed.
  IF coalesce(v_coverage.total_tracked_assets, 0) <
       coalesce(v_coverage.total_liability, 0) + v_amount + v_reward THEN
    RAISE EXCEPTION USING errcode = '22003', message = 'STAKING_COVERAGE_INSUFFICIENT';
  END IF;

  INSERT INTO public.testnet_stake_intents (
    project_id,
    project_code,
    pi_uid,
    network,
    amount,
    duration_days,
    reward_rate,
    reward_amount,
    capital_reserve_percent,
    maximum_deployment_percent,
    status,
    expires_at,
    metadata
  )
  VALUES (
    v_project.id,
    v_project.project_code,
    v_uid,
    'testnet',
    v_amount,
    p_duration_days,
    v_reward_rate,
    v_reward,
    v_capital_reserve_percent,
    v_maximum_deployment_percent,
    'pending_payment',
    now() + interval '20 minutes',
    jsonb_build_object(
      'origin', 'testnet_staking',
      'policy_version', v_policy.staking_policy_version,
      'reward_withdrawal', 'immediate',
      'capital_unlock_days', p_duration_days,
      'policy_source', 'testnet_global_treasury_policy'
    )
  )
  RETURNING * INTO v_intent;

  INSERT INTO public.project_staking_ledger (
    network,
    project_id,
    bucket,
    movement,
    event_type,
    amount,
    source_type,
    source_id,
    idempotency_key,
    metadata
  )
  VALUES
  (
    'testnet',
    v_project.id,
    'owner_liquidity',
    'debit',
    'reward_reserved',
    v_reward,
    'stake_intent_reward',
    v_intent.id::text,
    'intent:' || v_intent.id::text || ':reward-source',
    jsonb_build_object('pi_uid', v_uid, 'payment_intent', v_intent.id, 'network', 'testnet')
  ),
  (
    'testnet',
    v_project.id,
    'reward_reserve',
    'credit',
    'reward_reserved',
    v_reward,
    'stake_intent_reward',
    v_intent.id::text,
    'intent:' || v_intent.id::text || ':reward-reserve',
    jsonb_build_object('pi_uid', v_uid, 'payment_intent', v_intent.id, 'network', 'testnet',
      'policy_version', v_policy.staking_policy_version)
  );

  RETURN v_intent;
END;
$function$;

CREATE OR REPLACE FUNCTION public.guard_testnet_stake_intent_universal_deployment()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_project public.projects%ROWTYPE;
  v_policy public.testnet_global_treasury_policy%ROWTYPE;
  v_coverage record;
  v_treasury public.project_treasury%ROWTYPE;
  v_existing_liability numeric;
  v_new_amount numeric := round(coalesce(NEW.amount, 0)::numeric, 7);
  v_new_reward numeric := round(coalesce(NEW.reward_amount, 0)::numeric, 7);
  v_old_amount numeric := 0;
  v_old_reward numeric := 0;
BEGIN
  IF NEW.network IS DISTINCT FROM 'testnet' THEN
    RAISE EXCEPTION USING errcode = '22023', message = 'TESTNET_STAKE_INTENT_NETWORK_INVALID';
  END IF;

  IF TG_OP = 'UPDATE' AND (
    OLD.project_id IS DISTINCT FROM NEW.project_id
    OR OLD.project_code IS DISTINCT FROM NEW.project_code
    OR OLD.pi_uid IS DISTINCT FROM NEW.pi_uid
    OR OLD.network IS DISTINCT FROM NEW.network
    OR OLD.amount IS DISTINCT FROM NEW.amount
    OR OLD.duration_days IS DISTINCT FROM NEW.duration_days
    OR OLD.reward_rate IS DISTINCT FROM NEW.reward_rate
    OR OLD.reward_amount IS DISTINCT FROM NEW.reward_amount
    OR OLD.capital_reserve_percent IS DISTINCT FROM NEW.capital_reserve_percent
    OR OLD.maximum_deployment_percent IS DISTINCT FROM NEW.maximum_deployment_percent
  ) THEN
    RAISE EXCEPTION USING errcode = '22023', message = 'TESTNET_STAKE_INTENT_IDENTITY_IMMUTABLE';
  END IF;

  IF NEW.project_id IS NULL OR v_new_amount <= 0 OR v_new_reward < 0
     OR NEW.capital_reserve_percent IS NULL
     OR NEW.maximum_deployment_percent IS NULL
     OR NEW.capital_reserve_percent < 0 OR NEW.capital_reserve_percent > 100
     OR NEW.maximum_deployment_percent < 0 OR NEW.maximum_deployment_percent > 100
     OR NEW.capital_reserve_percent + NEW.maximum_deployment_percent > 100 THEN
    RAISE EXCEPTION USING errcode = '22023', message = 'TESTNET_STAKE_INTENT_AMOUNT_INVALID';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('albukhr:testnet:staking:' || NEW.project_id::text, 0)
  );

  SELECT *
  INTO v_project
  FROM public.projects
  WHERE id = NEW.project_id
    AND project_code = NEW.project_code
    AND network = 'testnet'
    AND status = 'approved'
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION USING errcode = '55000', message = 'PROJECT_NOT_APPROVED_FOR_TESTNET_STAKING';
  END IF;

  SELECT *
  INTO v_policy
  FROM public.testnet_global_treasury_policy
  WHERE singleton_id = 1
    AND network = 'testnet'
  FOR SHARE;

  IF NOT FOUND OR v_policy.active IS DISTINCT FROM true
     OR v_policy.staking_policy_active IS DISTINCT FROM true THEN
    RAISE EXCEPTION USING errcode = '55000', message = 'GLOBAL_STAKING_POLICY_INACTIVE';
  END IF;

  IF NEW.duration_days IS NULL
     OR coalesce(NEW.duration_days = ANY(v_policy.allowed_duration_days), false) IS NOT TRUE
     OR NEW.amount < coalesce(v_policy.staking_minimum_stake_amount, 0) THEN
    RAISE EXCEPTION USING errcode = '22023', message = 'STAKING_DURATION_OR_MINIMUM_NOT_ALLOWED';
  END IF;

  IF jsonb_typeof(v_policy.staking_reward_rates_by_duration) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION USING errcode = '55000', message = 'STAKING_REWARD_LIMIT_NOT_CONFIGURED';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.project_staking_terms o
    WHERE o.project_code = NEW.project_code
      AND o.network = 'testnet'
      AND o.duration_days = NEW.duration_days
      AND o.active IS TRUE
      AND NEW.amount >= o.min_stake
      AND NEW.reward_rate = o.reward_rate
  ) THEN
    RAISE EXCEPTION USING errcode = '55000', message = 'STAKING_OFFER_NOT_CONFIGURED';
  END IF;

  IF NEW.reward_rate IS NULL
     OR NEW.reward_rate <= 0
     OR NEW.reward_rate > coalesce(
       nullif(v_policy.staking_reward_rates_by_duration ->> NEW.duration_days::text, '')::numeric,
       0
     )
     OR round(v_new_amount * NEW.reward_rate, 7) IS DISTINCT FROM v_new_reward THEN
    RAISE EXCEPTION USING errcode = '22023', message = 'STAKING_REWARD_RATE_OR_AMOUNT_INVALID';
  END IF;

  SELECT *
  INTO v_treasury
  FROM public.project_treasury
  WHERE project_id = NEW.project_id
    AND network = 'testnet'
  FOR SHARE;

  IF NOT FOUND
     OR v_treasury.status IS DISTINCT FROM 'active'
     OR nullif(btrim(v_treasury.treasury_wallet), '') IS NULL
     OR nullif(btrim(v_policy.treasury_wallet), '') IS NULL
     OR btrim(v_treasury.treasury_wallet) IS DISTINCT FROM btrim(v_policy.treasury_wallet)
     OR v_treasury.required_liquidity IS NULL
     OR v_treasury.verified_liquidity IS NULL
     OR v_treasury.required_liquidity < v_policy.minimum_project_liquidity
     OR v_treasury.verified_liquidity < greatest(v_policy.minimum_project_liquidity, v_treasury.required_liquidity) THEN
    RAISE EXCEPTION USING errcode = '55000', message = 'PROJECT_LIQUIDITY_REQUIREMENT_NOT_MET';
  END IF;

  SELECT *
  INTO v_coverage
  FROM public.get_testnet_staking_coverage(NEW.project_id);

  IF NOT FOUND OR coalesce(v_coverage.staking_eligible, false) IS NOT TRUE THEN
    RAISE EXCEPTION USING errcode = '22003', message = 'STAKING_LIQUIDITY_COVERAGE_NOT_ELIGIBLE';
  END IF;

  v_existing_liability := coalesce(v_coverage.total_liability, 0);

  IF TG_OP = 'UPDATE' AND OLD.network = 'testnet'
     AND OLD.status = 'pending_payment' THEN
    v_old_amount := coalesce(OLD.amount, 0);
    v_old_reward := coalesce(OLD.reward_amount, 0);
    v_existing_liability := greatest(
      v_existing_liability - v_old_amount - v_old_reward,
      0
    );
  END IF;

  -- No 100 PI active-principal ceiling or 25% deployment admission cap.
  -- The project must still fully cover its existing and proposed obligations.
  IF coalesce(v_coverage.total_tracked_assets, 0) <
       v_existing_liability + v_new_amount + v_new_reward THEN
    RAISE EXCEPTION USING errcode = '22003', message = 'STAKING_COVERAGE_INSUFFICIENT';
  END IF;

  IF coalesce(v_coverage.owner_liquidity_available, 0) < v_new_reward THEN
    RAISE EXCEPTION USING errcode = '22003', message = 'REWARD_LIQUIDITY_RESERVE_INSUFFICIENT';
  END IF;

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.finalize_testnet_stake_intent(
  p_intent_id uuid,
  p_pi_uid text,
  p_payment_id text
)
RETURNS public.stakes
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_intent public.testnet_stake_intents%ROWTYPE;
  v_payment public.testnet_stake_payments%ROWTYPE;
  v_user_id uuid;
  v_existing public.stakes%ROWTYPE;
  v_stake public.stakes%ROWTYPE;
  v_deploy_amount numeric;
  v_coverage record;
BEGIN
  SELECT *
  INTO v_intent
  FROM public.testnet_stake_intents
  WHERE id = p_intent_id
    AND network = 'testnet'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION USING errcode = 'P0002', message = 'STAKE_INTENT_NOT_FOUND';
  END IF;

  IF v_intent.pi_uid IS DISTINCT FROM nullif(trim(p_pi_uid), '') THEN
    RAISE EXCEPTION USING errcode = '42501', message = 'STAKE_INTENT_USER_MISMATCH';
  END IF;

  IF v_intent.payment_id IS DISTINCT FROM nullif(trim(p_payment_id), '') THEN
    RAISE EXCEPTION USING errcode = '42501', message = 'STAKE_INTENT_PAYMENT_MISMATCH';
  END IF;

  IF v_intent.status = 'created' AND v_intent.stake_id IS NOT NULL THEN
    SELECT *
    INTO v_existing
    FROM public.stakes
    WHERE id = v_intent.stake_id
      AND network = 'testnet';

    IF FOUND THEN
      RETURN v_existing;
    END IF;

    RAISE EXCEPTION USING errcode = 'P0002', message = 'CREATED_STAKE_NOT_FOUND';
  END IF;

  IF v_intent.status <> 'pending_payment' THEN
    RAISE EXCEPTION USING errcode = '22023', message = 'STAKE_INTENT_NOT_PENDING';
  END IF;

  SELECT *
  INTO v_payment
  FROM public.testnet_stake_payments
  WHERE payment_id = v_intent.payment_id
    AND network = 'testnet'
  FOR UPDATE;

  IF NOT FOUND
     OR v_payment.action <> 'stake'
     OR v_payment.pi_status <> 'completed'
     OR v_payment.verification_status <> 'verified'
     OR v_payment.payer_pi_uid IS DISTINCT FROM v_intent.pi_uid
     OR v_payment.project_id IS DISTINCT FROM v_intent.project_id
     OR v_payment.project_code IS DISTINCT FROM v_intent.project_code
     OR round(v_payment.amount, 7) IS DISTINCT FROM round(v_intent.amount, 7) THEN
    RAISE EXCEPTION USING errcode = '22023', message = 'VERIFIED_PAYMENT_DOES_NOT_MATCH_STAKE_INTENT';
  END IF;

  IF nullif(btrim(v_payment.txid), '') IS NULL
     OR v_payment.verified_at IS NULL
     OR nullif(btrim(v_payment.verification_reference), '') IS DISTINCT FROM nullif(btrim(v_payment.txid), '')
     OR v_payment.metadata ->> 'network' IS DISTINCT FROM 'testnet'
     OR v_payment.metadata ->> 'action' IS DISTINCT FROM 'stake'
     OR v_payment.metadata ->> 'stake_intent_id' IS DISTINCT FROM v_intent.id::text
     OR v_payment.metadata ->> 'project_id' IS DISTINCT FROM v_intent.project_id::text
     OR v_payment.metadata ->> 'project_code' IS DISTINCT FROM v_intent.project_code
     OR v_payment.metadata ->> 'duration_days' IS DISTINCT FROM v_intent.duration_days::text
     OR v_payment.metadata ->> 'txid' IS DISTINCT FROM v_payment.txid
     OR NOT EXISTS (
       SELECT 1
       FROM public.project_treasury t
       JOIN public.testnet_global_treasury_policy g
         ON g.singleton_id = 1
        AND g.network = 'testnet'
        AND g.active IS TRUE
       JOIN public.users u
         ON u.pi_uid = v_intent.pi_uid
        AND u.network = 'testnet'
       WHERE t.project_id = v_intent.project_id
         AND t.network = 'testnet'
         AND t.status = 'active'
         AND nullif(btrim(t.treasury_wallet), '') IS NOT NULL
         AND btrim(v_payment.recipient_wallet) = btrim(t.treasury_wallet)
         AND btrim(v_payment.recipient_wallet) = btrim(g.treasury_wallet)
         AND nullif(btrim(u.testnet_pi_uid), '') IS NOT NULL
         AND btrim(v_payment.metadata ->> 'testnet_pi_uid') = btrim(u.testnet_pi_uid)
     ) THEN
    RAISE EXCEPTION USING errcode = '22023', message = 'VERIFIED_PAYMENT_EVIDENCE_INVALID';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.projects p
    WHERE p.id = v_intent.project_id
      AND p.project_code = v_intent.project_code
      AND p.network = 'testnet'
      AND p.status = 'approved'
  ) THEN
    RAISE EXCEPTION USING errcode = '55000', message = 'PROJECT_NOT_APPROVED_FOR_TESTNET_STAKING';
  END IF;

  -- Deliberately no project_staking_risk_controls approval gate here.
  IF NOT EXISTS (
    SELECT 1
    FROM public.project_treasury t
    JOIN public.testnet_global_treasury_policy g
      ON g.singleton_id = 1
     AND g.network = 'testnet'
     AND g.active IS TRUE
    WHERE t.project_id = v_intent.project_id
      AND t.network = 'testnet'
      AND t.status = 'active'
      AND t.required_liquidity >= g.minimum_project_liquidity
      AND t.verified_liquidity >= greatest(t.required_liquidity, g.minimum_project_liquidity)
      AND btrim(t.treasury_wallet) = btrim(g.treasury_wallet)
  ) THEN
    RAISE EXCEPTION USING errcode = '22003', message = 'PROJECT_LIQUIDITY_REQUIREMENT_NOT_MET';
  END IF;

  SELECT *
  INTO v_existing
  FROM public.stakes
  WHERE payment_id = v_payment.payment_id
    AND network = 'testnet';

  IF FOUND THEN
    IF v_existing.pi_uid IS DISTINCT FROM v_intent.pi_uid
       OR v_existing.project_id IS DISTINCT FROM v_intent.project_id
       OR v_existing.duration_days IS DISTINCT FROM v_intent.duration_days THEN
      RAISE EXCEPTION USING errcode = '23505', message = 'STAKE_PAYMENT_IDEMPOTENCY_MISMATCH';
    END IF;

    UPDATE public.testnet_stake_intents
    SET status = 'created',
        stake_id = v_existing.id,
        updated_at = now()
    WHERE id = v_intent.id
      AND network = 'testnet';

    RETURN v_existing;
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('albukhr:testnet:staking:' || v_intent.project_id::text, 0)
  );

  SELECT u.id
  INTO v_user_id
  FROM public.users u
  WHERE u.pi_uid = v_intent.pi_uid
    AND u.network = 'testnet'
  LIMIT 1;

  IF v_user_id IS NULL THEN
    RAISE EXCEPTION USING errcode = 'P0002', message = 'TESTNET_USER_NOT_FOUND';
  END IF;

  INSERT INTO public.stakes (
    project_id,
    project_code,
    user_id,
    pi_uid,
    network,
    amount,
    duration_days,
    reward_rate,
    reward_amount,
    status,
    payment_record_id,
    payment_id,
    start_at,
    unlock_at,
    created_at,
    updated_at
  )
  VALUES (
    v_intent.project_id,
    v_intent.project_code,
    v_user_id,
    v_intent.pi_uid,
    'testnet',
    v_intent.amount,
    v_intent.duration_days,
    v_intent.reward_rate,
    v_intent.reward_amount,
    'active',
    v_payment.id,
    v_payment.payment_id,
    now(),
    now() + pg_catalog.make_interval(days => v_intent.duration_days),
    now(),
    now()
  )
  RETURNING * INTO v_stake;

  INSERT INTO public.project_staking_ledger (
    network,
    project_id,
    stake_id,
    stake_payment_id,
    bucket,
    movement,
    event_type,
    amount,
    source_type,
    source_id,
    idempotency_key,
    metadata
  )
  VALUES (
    'testnet',
    v_intent.project_id,
    v_stake.id,
    v_payment.id,
    'capital_reserve',
    'credit',
    'stake_principal_received',
    v_intent.amount,
    'stake_payment',
    v_payment.payment_id,
    'stake:' || v_payment.payment_id || ':principal',
    jsonb_build_object('intent_id', v_intent.id, 'duration_days', v_intent.duration_days,
      'reward_rate', v_intent.reward_rate)
  );

  v_deploy_amount := round(
    v_intent.amount * least(
      v_intent.maximum_deployment_percent,
      100 - v_intent.capital_reserve_percent
    ) / 100,
    7
  );

  IF v_deploy_amount > 0 THEN
    INSERT INTO public.project_staking_ledger (
      network,
      project_id,
      stake_id,
      stake_payment_id,
      bucket,
      movement,
      event_type,
      amount,
      source_type,
      source_id,
      idempotency_key,
      metadata
    )
    VALUES
    (
      'testnet',
      v_intent.project_id,
      v_stake.id,
      v_payment.id,
      'capital_reserve',
      'debit',
      'capital_released_to_project',
      v_deploy_amount,
      'stake_payment',
      v_payment.payment_id,
      'stake:' || v_payment.payment_id || ':reserve-debit',
      jsonb_build_object('deployment_percent', v_intent.maximum_deployment_percent)
    ),
    (
      'testnet',
      v_intent.project_id,
      v_stake.id,
      v_payment.id,
      'project_operating',
      'credit',
      'capital_released_to_project',
      v_deploy_amount,
      'stake_payment',
      v_payment.payment_id,
      'stake:' || v_payment.payment_id || ':operating-credit',
      jsonb_build_object('deployment_percent', v_intent.maximum_deployment_percent)
    );
  END IF;

  UPDATE public.project_staking_ledger
  SET stake_id = v_stake.id,
      stake_payment_id = v_payment.id
  WHERE network = 'testnet'
    AND project_id = v_intent.project_id
    AND source_type = 'stake_intent_reward'
    AND source_id = v_intent.id::text
    AND idempotency_key IN (
      'intent:' || v_intent.id::text || ':reward-source',
      'intent:' || v_intent.id::text || ':reward-reserve'
    );

  UPDATE public.testnet_stake_intents
  SET status = 'created',
      stake_id = v_stake.id,
      updated_at = now()
  WHERE id = v_intent.id
    AND network = 'testnet';

  SELECT *
  INTO v_coverage
  FROM public.get_testnet_staking_coverage(v_intent.project_id);

  IF coalesce(v_coverage.total_tracked_assets, 0) < coalesce(v_coverage.total_liability, 0)
     OR coalesce(v_coverage.reward_reserve_balance, 0) <
        coalesce(v_coverage.outstanding_rewards, 0) * coalesce((
          SELECT g.staking_reward_reserve_coverage_percent
          FROM public.testnet_global_treasury_policy g
          WHERE g.singleton_id = 1
            AND g.network = 'testnet'
            AND g.active IS TRUE
        ), 100) / 100
     OR coalesce(v_coverage.liquidity_buffer, 0) < coalesce((
          SELECT g.minimum_project_liquidity
          FROM public.testnet_global_treasury_policy g
          WHERE g.singleton_id = 1
            AND g.network = 'testnet'
            AND g.active IS TRUE
        ), 0)
     OR coalesce(v_coverage.verified_liquidity_contributed, 0) < coalesce((
          SELECT t.required_liquidity
          FROM public.project_treasury t
          WHERE t.project_id = v_intent.project_id
            AND t.network = 'testnet'
            AND t.status = 'active'
        ), 0) THEN
    RAISE EXCEPTION USING errcode = '22003', message = 'POST_STAKE_FINANCIAL_COVERAGE_CHECK_FAILED';
  END IF;

  RETURN v_stake;
END;
$function$;

CREATE OR REPLACE FUNCTION public.update_testnet_project_staking_offer(
  p_project_id uuid,
  p_pi_uid text,
  p_duration_days integer,
  p_reward_rate numeric
)
RETURNS public.project_staking_terms
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_project public.projects%ROWTYPE;
  v_owner_id uuid;
  v_policy public.testnet_global_treasury_policy%ROWTYPE;
  v_treasury public.project_treasury%ROWTYPE;
  v_offer public.project_staking_terms%ROWTYPE;
  v_reward_rate numeric := round(coalesce(p_reward_rate, 0)::numeric, 8);
  v_reward_cap numeric;
  v_prev text := current_setting('albukhr.testnet_staking_offer_write', true);
  v_uid text := nullif(trim(coalesce(p_pi_uid, '')), '');
BEGIN
  IF p_project_id IS NULL OR v_uid IS NULL THEN
    RAISE EXCEPTION USING errcode = '42501', message = 'PROJECT_OWNER_ACCESS_DENIED';
  END IF;

  IF p_duration_days IS NULL OR p_duration_days <= 0 THEN
    RAISE EXCEPTION USING errcode = '22023', message = 'STAKING_DURATION_NOT_ALLOWED';
  END IF;

  IF p_reward_rate IS NULL
     OR p_reward_rate::text IN ('NaN', 'Infinity', '-Infinity')
     OR v_reward_rate <= 0
     OR v_reward_rate > 1 THEN
    RAISE EXCEPTION USING errcode = '22023', message = 'STAKING_REWARD_RATE_INVALID';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      'albukhr:testnet:owner-offer:' || p_project_id::text || ':' || p_duration_days::text,
      0
    )
  );

  SELECT *
  INTO v_project
  FROM public.projects
  WHERE id = p_project_id
    AND network = 'testnet'
    AND status = 'approved'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION USING errcode = '42501', message = 'PROJECT_OWNER_ACCESS_DENIED';
  END IF;

  SELECT u.id
  INTO v_owner_id
  FROM public.users u
  WHERE u.pi_uid = v_uid
    AND u.network = 'testnet'
  FOR SHARE;

  IF NOT FOUND OR v_project.owner_user_id IS DISTINCT FROM v_owner_id THEN
    RAISE EXCEPTION USING errcode = '42501', message = 'PROJECT_OWNER_ACCESS_DENIED';
  END IF;

  SELECT *
  INTO v_policy
  FROM public.testnet_global_treasury_policy
  WHERE singleton_id = 1
    AND network = 'testnet'
  FOR SHARE;

  IF NOT FOUND OR v_policy.minimum_project_liquidity IS NULL
     OR v_policy.staking_minimum_stake_amount IS NULL THEN
    RAISE EXCEPTION USING errcode = '55000', message = 'GLOBAL_TESTNET_POLICY_NOT_CONFIGURED';
  END IF;

  IF NOT coalesce(p_duration_days = ANY(v_policy.allowed_duration_days), false) THEN
    RAISE EXCEPTION USING errcode = '22023', message = 'STAKING_DURATION_NOT_ALLOWED';
  END IF;

  IF jsonb_typeof(v_policy.staking_reward_rates_by_duration) IS DISTINCT FROM 'object'
     OR nullif(v_policy.staking_reward_rates_by_duration ->> p_duration_days::text, '') IS NULL THEN
    RAISE EXCEPTION USING errcode = '55000', message = 'STAKING_REWARD_LIMIT_NOT_CONFIGURED';
  END IF;

  v_reward_cap := (v_policy.staking_reward_rates_by_duration ->> p_duration_days::text)::numeric;

  IF v_reward_cap <= 0 OR v_reward_cap > 1 THEN
    RAISE EXCEPTION USING errcode = '55000', message = 'STAKING_REWARD_LIMIT_CONFIGURATION_INVALID';
  END IF;

  IF v_reward_rate > v_reward_cap THEN
    RAISE EXCEPTION USING errcode = '22023', message = 'STAKING_REWARD_RATE_EXCEEDS_ALBUKHR_LIMIT';
  END IF;

  SELECT *
  INTO v_treasury
  FROM public.project_treasury
  WHERE project_id = p_project_id
    AND network = 'testnet'
  FOR SHARE;

  IF NOT FOUND
     OR v_treasury.status IS DISTINCT FROM 'active'
     OR nullif(btrim(v_treasury.treasury_wallet), '') IS NULL
     OR nullif(btrim(v_policy.treasury_wallet), '') IS NULL
     OR btrim(v_treasury.treasury_wallet) IS DISTINCT FROM btrim(v_policy.treasury_wallet)
     OR v_treasury.required_liquidity IS NULL
     OR v_treasury.required_liquidity < v_policy.minimum_project_liquidity THEN
    RAISE EXCEPTION USING errcode = '55000', message = 'PROJECT_TREASURY_NOT_CONFIGURED';
  END IF;

  -- Owner offers may be prepared during the global pause.
  -- Only authenticated, bound Testnet project owners can write here.
  PERFORM pg_catalog.set_config('albukhr.testnet_staking_offer_write', 'on', true);

  SELECT *
  INTO v_offer
  FROM public.project_staking_terms
  WHERE project_code = v_project.project_code
    AND network = 'testnet'
    AND duration_days = p_duration_days
  FOR UPDATE;

  IF FOUND THEN
    UPDATE public.project_staking_terms
    SET min_stake = v_policy.staking_minimum_stake_amount,
        reward_rate = v_reward_rate,
        active = true,
        updated_at = now()
    WHERE id = v_offer.id
    RETURNING * INTO v_offer;
  ELSE
    INSERT INTO public.project_staking_terms (
      project_code,
      network,
      duration_days,
      min_stake,
      reward_rate,
      active
    )
    VALUES (
      v_project.project_code,
      'testnet',
      p_duration_days,
      v_policy.staking_minimum_stake_amount,
      v_reward_rate,
      true
    )
    RETURNING * INTO v_offer;
  END IF;

  PERFORM pg_catalog.set_config(
    'albukhr.testnet_staking_offer_write',
    coalesce(nullif(v_prev, ''), 'off'),
    true
  );

  RETURN v_offer;
END;
$function$;
