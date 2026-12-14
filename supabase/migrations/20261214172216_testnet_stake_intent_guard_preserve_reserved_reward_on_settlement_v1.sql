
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

  SELECT * INTO v_project
  FROM public.projects
  WHERE id = NEW.project_id
    AND project_code = NEW.project_code
    AND network = 'testnet'
    AND status = 'approved'
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION USING errcode = '55000', message = 'PROJECT_NOT_APPROVED_FOR_TESTNET_STAKING';
  END IF;

  SELECT * INTO v_policy
  FROM public.testnet_global_treasury_policy
  WHERE singleton_id = 1 AND network = 'testnet'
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
    SELECT 1 FROM public.project_staking_terms o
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

  SELECT * INTO v_treasury
  FROM public.project_treasury
  WHERE project_id = NEW.project_id AND network = 'testnet'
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

  SELECT * INTO v_coverage
  FROM public.get_testnet_staking_coverage(NEW.project_id);

  IF NOT FOUND OR coalesce(v_coverage.staking_eligible, false) IS NOT TRUE THEN
    RAISE EXCEPTION USING errcode = '22003', message = 'STAKING_LIQUIDITY_COVERAGE_NOT_ELIGIBLE';
  END IF;

  v_existing_liability := coalesce(v_coverage.total_liability, 0);

  IF TG_OP = 'UPDATE' AND OLD.network = 'testnet'
     AND OLD.status = 'pending_payment' THEN
    v_old_amount := coalesce(OLD.amount, 0);
    v_old_reward := coalesce(OLD.reward_amount, 0);
    v_existing_liability := greatest(v_existing_liability - v_old_amount - v_old_reward, 0);
  END IF;

  IF coalesce(v_coverage.total_tracked_assets, 0) <
       v_existing_liability + v_new_amount + v_new_reward THEN
    RAISE EXCEPTION USING errcode = '22003', message = 'STAKING_COVERAGE_INSUFFICIENT';
  END IF;

  -- At INSERT time reward liquidity must be free before the reservation is
  -- written. On settlement UPDATE the reward is already reserved by intent,
  -- so rechecking it as free liquidity would reject a valid paid stake.
  IF TG_OP = 'INSERT'
     AND coalesce(v_coverage.owner_liquidity_available, 0) < v_new_reward THEN
    RAISE EXCEPTION USING errcode = '22003', message = 'REWARD_LIQUIDITY_RESERVE_INSUFFICIENT';
  END IF;

  RETURN NEW;
END;
$function$;
