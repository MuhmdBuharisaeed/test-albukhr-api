-- ALBUKHR Testnet Treasury Monitor
-- Migration: grant read-only access for reconciliation monitoring
-- Date: 2026-12-20
-- Scope: Testnet Supabase project only
--
-- Purpose:
-- The Treasury monitoring API reads withdrawal readiness records while
-- reconciling Testnet wallet operations. The service_role previously lacked
-- SELECT privilege on this table, causing reconciliation reads to fail.
--
-- Security:
-- Grants SELECT only. This migration does not grant INSERT, UPDATE, or DELETE.
-- No table data is changed.

GRANT SELECT
ON TABLE public.testnet_withdrawal_readiness_runs
TO service_role;
