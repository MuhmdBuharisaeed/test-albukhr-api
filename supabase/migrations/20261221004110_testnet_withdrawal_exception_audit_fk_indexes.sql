-- ALBUKHR Testnet Withdrawal Exception Recovery — audit FK index follow-up
-- Testnet only. Adds indexes only; no data or existing function changes.

BEGIN;

DO $preflight$
BEGIN
  IF to_regclass('public.testnet_withdrawal_exception_audit') IS NULL THEN
    RAISE EXCEPTION 'PRECHECK_FAILED: Testnet withdrawal exception audit table is missing';
  END IF;
  IF to_regclass('public.testnet_withdrawal_exception_audit_withdrawal_fk_idx') IS NOT NULL
     OR to_regclass('public.testnet_withdrawal_exception_audit_admin_session_fk_idx') IS NOT NULL
     OR to_regclass('public.testnet_withdrawal_exception_audit_payout_attempt_fk_idx') IS NOT NULL THEN
    RAISE EXCEPTION 'PRECHECK_FAILED: an audit foreign-key index already exists; inspect it instead of replacing it';
  END IF;
END;
$preflight$;

CREATE INDEX testnet_withdrawal_exception_audit_withdrawal_fk_idx
  ON public.testnet_withdrawal_exception_audit (withdrawal_id);

CREATE INDEX testnet_withdrawal_exception_audit_admin_session_fk_idx
  ON public.testnet_withdrawal_exception_audit (admin_session_id);

CREATE INDEX testnet_withdrawal_exception_audit_payout_attempt_fk_idx
  ON public.testnet_withdrawal_exception_audit (payout_attempt_id);

COMMIT;
