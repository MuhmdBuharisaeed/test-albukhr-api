-- ============================================================================
-- ALBUKHR TESTNET WITHDRAWAL EXCEPTION RECOVERY — PHASE 1 ADDITIVE MIGRATION
-- Scope: existing Testnet Supabase project only. Never apply to Mainnet.
--
-- Design goals:
--   1. Add a Testnet payout-attempt journal and append-only exception audit.
--   2. Preserve every existing withdrawal table, function, trigger, policy,
--      index, fee rule, payout route, and settlement contract.
--   3. Never permit a second active payout attempt for one withdrawal.
--   4. Treat uncertain submission/verification as unresolved, never as failed.
--   5. Allow only the Testnet service-role backend to invoke write RPCs.
--
-- This migration intentionally contains no ALTER/UPDATE/DELETE/DROP of existing
-- ALBUKHR objects. It is additive and includes preflight collision checks.
-- ============================================================================

BEGIN;

DO $preflight$
BEGIN
  IF to_regclass('public.withdrawal_requests') IS NULL
     OR to_regclass('public.testnet_global_treasury_policy') IS NULL
     OR to_regclass('public.testnet_outflow_fee_assessments') IS NULL
     OR to_regclass('public.testnet_admin_sessions') IS NULL THEN
    RAISE EXCEPTION 'PRECHECK_FAILED: an existing Testnet withdrawal dependency is missing';
  END IF;

  IF to_regprocedure('public.assert_testnet_outflow_fee_ready(text,uuid)') IS NULL
     OR to_regprocedure('public.assert_testnet_global_withdrawals_enabled()') IS NULL
     OR to_regprocedure('public.complete_testnet_withdrawal_and_ledger(uuid,text)') IS NULL THEN
    RAISE EXCEPTION 'PRECHECK_FAILED: an existing withdrawal safety RPC is missing';
  END IF;

  IF to_regclass('public.testnet_withdrawal_payout_attempts') IS NOT NULL
     OR to_regclass('public.testnet_withdrawal_exception_audit') IS NOT NULL
     OR to_regprocedure('public.guard_testnet_withdrawal_exception_audit_immutable()') IS NOT NULL
     OR to_regprocedure('public.reserve_testnet_withdrawal_payout_attempt(uuid,text,text,text,numeric,text)') IS NOT NULL
     OR to_regprocedure('public.transition_testnet_withdrawal_payout_attempt(uuid,text,text,text)') IS NOT NULL
     OR to_regprocedure('public.record_testnet_withdrawal_exception_audit(uuid,uuid,uuid,text,text,jsonb,jsonb,jsonb)') IS NOT NULL THEN
    RAISE EXCEPTION 'PRECHECK_FAILED: a Phase 1 object already exists; inspect it instead of replacing it';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'withdrawal_requests'
      AND column_name = 'wallet_address'
      AND data_type = 'text'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'withdrawal_requests'
      AND column_name = 'net_amount'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'withdrawal_requests'
      AND column_name = 'txid'
  ) THEN
    RAISE EXCEPTION 'PRECHECK_FAILED: withdrawal_requests no longer matches the reviewed contract';
  END IF;
END;
$preflight$;

-- ---------------------------------------------------------------------------
-- 1. Payout attempt journal. No existing withdrawal row is altered.
-- ---------------------------------------------------------------------------

CREATE TABLE public.testnet_withdrawal_payout_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  network text NOT NULL DEFAULT 'testnet'
    CHECK (network = 'testnet'),
  withdrawal_id uuid NOT NULL
    REFERENCES public.withdrawal_requests(id) ON DELETE RESTRICT,
  attempt_number integer NOT NULL CHECK (attempt_number > 0),
  idempotency_key text NOT NULL UNIQUE
    CHECK (length(idempotency_key) BETWEEN 16 AND 128),
  source_wallet text NOT NULL
    CHECK (source_wallet ~ '^G[A-Z2-7]{55}$'),
  destination_wallet text NOT NULL
    CHECK (destination_wallet ~ '^G[A-Z2-7]{55}$'),
  payout_amount numeric(24,7) NOT NULL CHECK (payout_amount > 0),
  memo text NOT NULL
    CHECK (memo ~ '^ALB-[0-9a-f]{24}$'),
  status text NOT NULL DEFAULT 'reserved'
    CHECK (status IN ('reserved','submitted','uncertain','verified','settled')),
  transaction_id text
    CHECK (transaction_id IS NULL OR transaction_id ~ '^[0-9a-fA-F]{64}$'),
  error_code text,
  evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
  reserved_at timestamptz NOT NULL DEFAULT now(),
  submitted_at timestamptz,
  verified_at timestamptz,
  settled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT testnet_withdrawal_payout_attempt_no_unique
    UNIQUE (network, withdrawal_id, attempt_number)
);

-- Only one non-terminal attempt may exist per withdrawal. In particular,
-- uncertain and verified attempts block all new submissions.
CREATE UNIQUE INDEX testnet_withdrawal_payout_one_active_attempt_uidx
  ON public.testnet_withdrawal_payout_attempts (network, withdrawal_id)
  WHERE status IN ('reserved','submitted','uncertain','verified');

-- A Horizon transaction may not be attached to two ALBUKHR payout attempts.
CREATE UNIQUE INDEX testnet_withdrawal_payout_txid_uidx
  ON public.testnet_withdrawal_payout_attempts (transaction_id)
  WHERE transaction_id IS NOT NULL;

CREATE INDEX testnet_withdrawal_payout_status_created_idx
  ON public.testnet_withdrawal_payout_attempts (network, status, created_at DESC);

CREATE INDEX testnet_withdrawal_payout_withdrawal_created_idx
  ON public.testnet_withdrawal_payout_attempts (withdrawal_id, created_at DESC);

ALTER TABLE public.testnet_withdrawal_payout_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON TABLE public.testnet_withdrawal_payout_attempts
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.testnet_withdrawal_payout_attempts TO service_role;

COMMENT ON TABLE public.testnet_withdrawal_payout_attempts IS
  'Append-only-by-RPC Testnet payout attempt state journal. An uncertain attempt must be reconciled; it must never trigger an automatic second payout.';

-- ---------------------------------------------------------------------------
-- 2. Testnet Admin exception audit. This is a separate journal, not a change
--    to the existing global-control or withdrawal-readiness audit tables.
-- ---------------------------------------------------------------------------

CREATE TABLE public.testnet_withdrawal_exception_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  network text NOT NULL DEFAULT 'testnet'
    CHECK (network = 'testnet'),
  withdrawal_id uuid NOT NULL
    REFERENCES public.withdrawal_requests(id) ON DELETE RESTRICT,
  payout_attempt_id uuid
    REFERENCES public.testnet_withdrawal_payout_attempts(id) ON DELETE RESTRICT,
  admin_session_id uuid NOT NULL
    REFERENCES public.testnet_admin_sessions(id) ON DELETE RESTRICT,
  admin_user_id uuid NOT NULL,
  admin_email text,
  admin_roles text[] NOT NULL DEFAULT ARRAY[]::text[],
  action text NOT NULL
    CHECK (action IN ('review','reconcile')),
  reason text NOT NULL
    CHECK (length(trim(reason)) BETWEEN 10 AND 500),
  before_state jsonb NOT NULL DEFAULT '{}'::jsonb,
  after_state jsonb NOT NULL DEFAULT '{}'::jsonb,
  evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX testnet_withdrawal_exception_audit_request_created_idx
  ON public.testnet_withdrawal_exception_audit (network, withdrawal_id, created_at DESC);

CREATE INDEX testnet_withdrawal_exception_audit_admin_created_idx
  ON public.testnet_withdrawal_exception_audit (admin_user_id, created_at DESC);

ALTER TABLE public.testnet_withdrawal_exception_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON TABLE public.testnet_withdrawal_exception_audit
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.testnet_withdrawal_exception_audit TO service_role;

COMMENT ON TABLE public.testnet_withdrawal_exception_audit IS
  'Append-only Testnet Admin exception activity. Each entry records a live Testnet Admin session, action, reason, state snapshots, and evidence.';

-- Prevent accidental mutation/deletion of the audit history, including by the
-- service-role application client. Database owner/superuser remains privileged.
CREATE FUNCTION public.guard_testnet_withdrawal_exception_audit_immutable()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO ''
AS $function$
BEGIN
  RAISE EXCEPTION USING
    ERRCODE = '55000',
    MESSAGE = 'TESTNET_WITHDRAWAL_EXCEPTION_AUDIT_APPEND_ONLY';
END;
$function$;

REVOKE ALL ON FUNCTION public.guard_testnet_withdrawal_exception_audit_immutable()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER testnet_withdrawal_exception_audit_immutable_guard
  BEFORE UPDATE OR DELETE ON public.testnet_withdrawal_exception_audit
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_testnet_withdrawal_exception_audit_immutable();

-- ---------------------------------------------------------------------------
-- 3. Reserve one payout attempt. This does not submit/sign a blockchain tx.
--    The active fee and global-withdrawal guards are reused, not replaced.
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.reserve_testnet_withdrawal_payout_attempt(
  p_withdrawal_id uuid,
  p_idempotency_key text,
  p_source_wallet text,
  p_destination_wallet text,
  p_amount numeric,
  p_memo text
)
RETURNS public.testnet_withdrawal_payout_attempts
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_withdrawal public.withdrawal_requests%ROWTYPE;
  v_existing public.testnet_withdrawal_payout_attempts%ROWTYPE;
  v_active public.testnet_withdrawal_payout_attempts%ROWTYPE;
  v_policy public.testnet_global_treasury_policy%ROWTYPE;
  v_expected_amount numeric;
  v_attempt_number integer;
  v_key text := nullif(trim(coalesce(p_idempotency_key, '')), '');
  v_source text := upper(trim(coalesce(p_source_wallet, '')));
  v_destination text := upper(trim(coalesce(p_destination_wallet, '')));
  v_memo text := coalesce(p_memo, '');
BEGIN
  IF coalesce(auth.jwt() ->> 'role', '') <> 'service_role' THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'SERVICE_ROLE_REQUIRED';
  END IF;

  IF p_withdrawal_id IS NULL OR v_key IS NULL
     OR length(v_key) < 16 OR length(v_key) > 128
     OR v_key !~ '^[A-Za-z0-9._:-]+$'
     OR v_source !~ '^G[A-Z2-7]{55}$'
     OR v_destination !~ '^G[A-Z2-7]{55}$'
     OR p_amount IS NULL OR p_amount <= 0
     OR octet_length(v_memo) < 1 OR octet_length(v_memo) > 28 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'TESTNET_PAYOUT_ATTEMPT_FIELDS_INVALID';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('albukhr:testnet:payout-attempt:' || p_withdrawal_id::text, 0)
  );

  SELECT w.* INTO v_withdrawal
  FROM public.withdrawal_requests AS w
  WHERE w.id = p_withdrawal_id
    AND w.network = 'testnet'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'TESTNET_WITHDRAWAL_NOT_FOUND';
  END IF;

  IF v_withdrawal.status <> 'processing' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'TESTNET_WITHDRAWAL_NOT_PROCESSING';
  END IF;

  IF nullif(trim(coalesce(v_withdrawal.txid, '')), '') IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'TESTNET_WITHDRAWAL_TXID_ALREADY_RECORDED';
  END IF;

  v_expected_amount := round(
    coalesce(v_withdrawal.net_amount, v_withdrawal.requested_amount), 7
  );

  IF upper(trim(coalesce(v_withdrawal.wallet_address, ''))) IS DISTINCT FROM v_destination
     OR round(p_amount, 7) IS DISTINCT FROM v_expected_amount THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'TESTNET_PAYOUT_EXPECTED_DETAILS_MISMATCH';
  END IF;

  SELECT p.* INTO v_policy
  FROM public.testnet_global_treasury_policy AS p
  WHERE p.singleton_id = 1 AND p.network = 'testnet'
  FOR SHARE;

  IF NOT FOUND OR upper(trim(coalesce(v_policy.treasury_wallet, ''))) IS DISTINCT FROM v_source THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'TESTNET_PAYOUT_SOURCE_WALLET_MISMATCH';
  END IF;

  -- Reuse the existing fee and global-control gates. This does not create a fee.
  PERFORM public.assert_testnet_outflow_fee_ready('staker_withdrawal', p_withdrawal_id);
  PERFORM public.assert_testnet_global_withdrawals_enabled();

  SELECT a.* INTO v_existing
  FROM public.testnet_withdrawal_payout_attempts AS a
  WHERE a.network = 'testnet' AND a.idempotency_key = v_key
  FOR UPDATE;

  IF FOUND THEN
    IF v_existing.withdrawal_id IS DISTINCT FROM p_withdrawal_id
       OR v_existing.source_wallet IS DISTINCT FROM v_source
       OR v_existing.destination_wallet IS DISTINCT FROM v_destination
       OR v_existing.payout_amount IS DISTINCT FROM round(p_amount, 7)
       OR v_existing.memo IS DISTINCT FROM v_memo THEN
      RAISE EXCEPTION USING ERRCODE = '23505', MESSAGE = 'TESTNET_PAYOUT_IDEMPOTENCY_KEY_REUSED';
    END IF;
    RETURN v_existing;
  END IF;

  SELECT a.* INTO v_active
  FROM public.testnet_withdrawal_payout_attempts AS a
  WHERE a.network = 'testnet'
    AND a.withdrawal_id = p_withdrawal_id
    AND a.status IN ('reserved','submitted','uncertain','verified')
  FOR UPDATE;

  IF FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'TESTNET_PAYOUT_ATTEMPT_ALREADY_ACTIVE';
  END IF;

  SELECT coalesce(max(a.attempt_number), 0) + 1 INTO v_attempt_number
  FROM public.testnet_withdrawal_payout_attempts AS a
  WHERE a.network = 'testnet' AND a.withdrawal_id = p_withdrawal_id;

  INSERT INTO public.testnet_withdrawal_payout_attempts (
    network, withdrawal_id, attempt_number, idempotency_key,
    source_wallet, destination_wallet, payout_amount, memo, status
  ) VALUES (
    'testnet', p_withdrawal_id, v_attempt_number, v_key,
    v_source, v_destination, round(p_amount, 7), v_memo, 'reserved'
  ) RETURNING * INTO v_existing;

  RETURN v_existing;
END;
$function$;

REVOKE ALL ON FUNCTION public.reserve_testnet_withdrawal_payout_attempt(uuid,text,text,text,numeric,text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reserve_testnet_withdrawal_payout_attempt(uuid,text,text,text,numeric,text)
  TO service_role;

-- ---------------------------------------------------------------------------
-- 4. Controlled attempt transition. A submitted/uncertain/verified attempt
--    cannot be reset to reserved or failed by this RPC.
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.transition_testnet_withdrawal_payout_attempt(
  p_attempt_id uuid,
  p_next_status text,
  p_transaction_id text DEFAULT NULL,
  p_error_code text DEFAULT NULL
)
RETURNS public.testnet_withdrawal_payout_attempts
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_attempt public.testnet_withdrawal_payout_attempts%ROWTYPE;
  v_withdrawal public.withdrawal_requests%ROWTYPE;
  v_withdrawal_id uuid;
  v_next text := lower(trim(coalesce(p_next_status, '')));
  v_txid text := lower(trim(coalesce(p_transaction_id, '')));
  v_error text := nullif(trim(coalesce(p_error_code, '')), '');
BEGIN
  IF coalesce(auth.jwt() ->> 'role', '') <> 'service_role' THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'SERVICE_ROLE_REQUIRED';
  END IF;

  IF p_attempt_id IS NULL OR v_next NOT IN ('submitted','uncertain','verified','settled') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'TESTNET_PAYOUT_ATTEMPT_TRANSITION_INVALID';
  END IF;

  -- First discover the immutable parent ID without locking. Then follow the
  -- same lock order as reservation: advisory lock -> withdrawal row -> attempt.
  SELECT a.withdrawal_id INTO v_withdrawal_id
  FROM public.testnet_withdrawal_payout_attempts AS a
  WHERE a.id = p_attempt_id AND a.network = 'testnet';

  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'TESTNET_PAYOUT_ATTEMPT_NOT_FOUND';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('albukhr:testnet:payout-attempt:' || v_withdrawal_id::text, 0)
  );

  SELECT w.* INTO v_withdrawal
  FROM public.withdrawal_requests AS w
  WHERE w.id = v_withdrawal_id AND w.network = 'testnet'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'TESTNET_WITHDRAWAL_NOT_FOUND';
  END IF;

  SELECT a.* INTO v_attempt
  FROM public.testnet_withdrawal_payout_attempts AS a
  WHERE a.id = p_attempt_id
    AND a.withdrawal_id = v_withdrawal.id
    AND a.network = 'testnet'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'TESTNET_PAYOUT_ATTEMPT_PARENT_CHANGED';
  END IF;

  -- Idempotent replay of the exact same transition.
  IF v_attempt.status = v_next THEN
    IF v_next IN ('submitted','verified','settled')
       AND v_attempt.transaction_id IS DISTINCT FROM v_txid THEN
      RAISE EXCEPTION USING ERRCODE = '23505', MESSAGE = 'TESTNET_PAYOUT_ATTEMPT_TXID_MISMATCH';
    END IF;
    RETURN v_attempt;
  END IF;

  IF v_next = 'submitted' THEN
    IF v_attempt.status <> 'reserved' OR v_txid !~ '^[0-9a-f]{64}$' THEN
      RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'TESTNET_PAYOUT_SUBMISSION_TRANSITION_DENIED';
    END IF;
    UPDATE public.testnet_withdrawal_payout_attempts
    SET status = 'submitted', transaction_id = v_txid,
        submitted_at = coalesce(submitted_at, pg_catalog.now()),
        error_code = NULL, updated_at = pg_catalog.now()
    WHERE id = p_attempt_id AND network = 'testnet'
    RETURNING * INTO v_attempt;
    RETURN v_attempt;
  END IF;

  IF v_next = 'uncertain' THEN
    IF v_attempt.status NOT IN ('reserved','submitted') OR v_error IS NULL THEN
      RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'TESTNET_PAYOUT_UNCERTAIN_TRANSITION_DENIED';
    END IF;
    UPDATE public.testnet_withdrawal_payout_attempts
    SET status = 'uncertain', error_code = v_error,
        updated_at = pg_catalog.now()
    WHERE id = p_attempt_id AND network = 'testnet'
    RETURNING * INTO v_attempt;
    RETURN v_attempt;
  END IF;

  IF v_next = 'verified' THEN
    IF v_attempt.status NOT IN ('reserved','submitted','uncertain')
       OR v_txid !~ '^[0-9a-f]{64}$'
       OR (v_attempt.transaction_id IS NOT NULL AND v_attempt.transaction_id <> v_txid) THEN
      RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'TESTNET_PAYOUT_VERIFICATION_TRANSITION_DENIED';
    END IF;
    UPDATE public.testnet_withdrawal_payout_attempts
    SET status = 'verified', transaction_id = v_txid,
        verified_at = coalesce(verified_at, pg_catalog.now()),
        error_code = NULL, updated_at = pg_catalog.now()
    WHERE id = p_attempt_id AND network = 'testnet'
    RETURNING * INTO v_attempt;
    RETURN v_attempt;
  END IF;

  IF v_next = 'settled' THEN
    IF v_attempt.status <> 'verified'
       OR v_attempt.transaction_id IS NULL
       OR v_withdrawal.status <> 'completed'
       OR lower(trim(coalesce(v_withdrawal.txid, ''))) <> v_attempt.transaction_id THEN
      RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'TESTNET_PAYOUT_SETTLEMENT_TRANSITION_DENIED';
    END IF;
    UPDATE public.testnet_withdrawal_payout_attempts
    SET status = 'settled', settled_at = coalesce(settled_at, pg_catalog.now()),
        updated_at = pg_catalog.now()
    WHERE id = p_attempt_id AND network = 'testnet'
    RETURNING * INTO v_attempt;
    RETURN v_attempt;
  END IF;

  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'TESTNET_PAYOUT_ATTEMPT_TRANSITION_UNSUPPORTED';
END;
$function$;

REVOKE ALL ON FUNCTION public.transition_testnet_withdrawal_payout_attempt(uuid,text,text,text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.transition_testnet_withdrawal_payout_attempt(uuid,text,text,text)
  TO service_role;

-- ---------------------------------------------------------------------------
-- 5. Append one Admin exception audit entry after server-side authorization.
--    The database also validates the live Testnet session before accepting it.
--    Actual release/reject state changes will be implemented later as atomic
--    action-specific RPCs that write their audit row in the same transaction.
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.record_testnet_withdrawal_exception_audit(
  p_admin_session_id uuid,
  p_withdrawal_id uuid,
  p_payout_attempt_id uuid,
  p_action text,
  p_reason text,
  p_before_state jsonb DEFAULT '{}'::jsonb,
  p_after_state jsonb DEFAULT '{}'::jsonb,
  p_evidence jsonb DEFAULT '{}'::jsonb
)
RETURNS public.testnet_withdrawal_exception_audit
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_admin public.testnet_admin_sessions%ROWTYPE;
  v_withdrawal public.withdrawal_requests%ROWTYPE;
  v_attempt public.testnet_withdrawal_payout_attempts%ROWTYPE;
  v_result public.testnet_withdrawal_exception_audit%ROWTYPE;
  v_action text := lower(trim(coalesce(p_action, '')));
  v_reason text := trim(coalesce(p_reason, ''));
  v_before jsonb := coalesce(p_before_state, '{}'::jsonb);
  v_after jsonb := coalesce(p_after_state, '{}'::jsonb);
  v_evidence jsonb := coalesce(p_evidence, '{}'::jsonb);
BEGIN
  IF coalesce(auth.jwt() ->> 'role', '') <> 'service_role' THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'SERVICE_ROLE_REQUIRED';
  END IF;

  IF p_admin_session_id IS NULL OR p_withdrawal_id IS NULL
     OR v_action NOT IN ('review','reconcile')
     OR length(v_reason) < 10 OR length(v_reason) > 500
     OR pg_catalog.octet_length(v_before::text) > 32768
     OR pg_catalog.octet_length(v_after::text) > 32768
     OR pg_catalog.octet_length(v_evidence::text) > 32768 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'TESTNET_WITHDRAWAL_EXCEPTION_AUDIT_FIELDS_INVALID';
  END IF;

  SELECT s.* INTO v_admin
  FROM public.testnet_admin_sessions AS s
  WHERE s.id = p_admin_session_id
    AND s.network = 'testnet'
    AND s.revoked_at IS NULL
    AND s.expires_at > pg_catalog.now()
  FOR SHARE;

  IF NOT FOUND OR coalesce(pg_catalog.cardinality(v_admin.roles), 0) = 0 THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'TESTNET_ADMIN_SESSION_INVALID';
  END IF;

  SELECT w.* INTO v_withdrawal
  FROM public.withdrawal_requests AS w
  WHERE w.id = p_withdrawal_id AND w.network = 'testnet'
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'TESTNET_WITHDRAWAL_NOT_FOUND';
  END IF;

  IF p_payout_attempt_id IS NOT NULL THEN
    SELECT a.* INTO v_attempt
    FROM public.testnet_withdrawal_payout_attempts AS a
    WHERE a.id = p_payout_attempt_id
      AND a.withdrawal_id = p_withdrawal_id
      AND a.network = 'testnet'
    FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = '23503', MESSAGE = 'TESTNET_WITHDRAWAL_AUDIT_ATTEMPT_MISMATCH';
    END IF;
  END IF;

  INSERT INTO public.testnet_withdrawal_exception_audit (
    network, withdrawal_id, payout_attempt_id, admin_session_id,
    admin_user_id, admin_email, admin_roles, action, reason,
    before_state, after_state, evidence
  ) VALUES (
    'testnet', p_withdrawal_id, p_payout_attempt_id, v_admin.id,
    v_admin.admin_user_id, v_admin.email, v_admin.roles, v_action, v_reason,
    v_before, v_after, v_evidence
  ) RETURNING * INTO v_result;

  RETURN v_result;
END;
$function$;

REVOKE ALL ON FUNCTION public.record_testnet_withdrawal_exception_audit(uuid,uuid,uuid,text,text,jsonb,jsonb,jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.record_testnet_withdrawal_exception_audit(uuid,uuid,uuid,text,text,jsonb,jsonb,jsonb)
  TO service_role;

COMMIT;

-- END OF ADDITIVE TESTNET MIGRATION. This phase does not wire the journal into
-- the live payout helper and does not add Admin release/reject/retry actions.
