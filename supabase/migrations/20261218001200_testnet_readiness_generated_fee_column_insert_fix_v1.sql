-- Testnet-only correction for the one-time Stellar SDK readiness preparation.
-- sender_total_debit is GENERATED ALWAYS AS (requested_amount + fee_amount).
-- Preserve the live function verbatim except omit that generated column and its
-- explicitly supplied value from the fee-assessment INSERT.
-- No investor withdrawals, payments, balances, Mainnet, or sync behavior changes.

BEGIN;

DO $fix$
DECLARE
  d text;
  d2 text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_attribute
    WHERE attrelid='public.testnet_outflow_fee_assessments'::regclass
      AND attname='sender_total_debit'
      AND attgenerated='s'
      AND NOT attisdropped
  ) THEN
    RAISE EXCEPTION 'PRECHECK_FAILED: expected generated fee column not found';
  END IF;

  d := pg_get_functiondef(
    'public.create_testnet_withdrawal_readiness_run(uuid,text,text,text,text)'::regprocedure
  );

  d2 := replace(d, E'    sender_total_debit,\n', '');
  d2 := replace(
    d2,
    E'    v_fee,\n    5.0100000,\n    5.0000000,',
    E'    v_fee,\n    5.0000000,'
  );

  IF d2=d
     OR position('    sender_total_debit,' IN d2)>0
     OR position('    5.0100000,' IN d2)>0 THEN
    RAISE EXCEPTION 'PRECHECK_FAILED: generated-column insert fragments were not found';
  END IF;

  EXECUTE d2;
END;
$fix$;

REVOKE ALL ON FUNCTION public.create_testnet_withdrawal_readiness_run(uuid,text,text,text,text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_testnet_withdrawal_readiness_run(uuid,text,text,text,text)
  TO service_role;

DO $verify$
DECLARE
  d text;
BEGIN
  d := pg_get_functiondef(
    'public.create_testnet_withdrawal_readiness_run(uuid,text,text,text,text)'::regprocedure
  );

  IF position('u.testnet_pi_uid = v_pi_uid' IN d)=0
     OR position('u.testnet_pi_uid IS NULL' IN d)=0
     OR position('sender_total_debit,' IN d)>0 THEN
    RAISE EXCEPTION 'POSTCHECK_FAILED: readiness function correction is incomplete';
  END IF;

  IF (SELECT withdrawal_enabled
      FROM public.testnet_global_treasury_policy
      WHERE singleton_id=1 AND network='testnet') IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'POSTCHECK_FAILED: Testnet withdrawals must remain OFF';
  END IF;
END;
$verify$;

COMMIT;
