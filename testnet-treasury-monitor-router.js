/* eslint-disable no-console */
"use strict";

const express = require("express");
const crypto = require("crypto");

/*
 * ALBUKHR TREASURY MONITOR ROUTER v1
 * Testnet-only, read-only. No wallet signer or payment capability.
 */
function createTestnetTreasuryMonitorRouter({ supabase, horizonServer, treasuryWallet }) {
  if (!supabase) throw new Error("SUPABASE_CLIENT_REQUIRED");
  if (!horizonServer || typeof horizonServer.loadAccount !== "function" ||
      typeof horizonServer.operations !== "function") {
    throw new Error("TESTNET_HORIZON_SERVER_REQUIRED");
  }

  const router = express.Router();
  const NETWORK = "testnet";
  const WALLET = clean(treasuryWallet);
  const ALLOWED_READ_ROLES = new Set(["super_admin", "finance_admin", "approval_admin"]);
  const DEFAULT_LIMIT = 50;
  const MAX_LIMIT = 100;

  function clean(value) { return String(value == null ? "" : value).trim(); }
  function lower(value) { return clean(value).toLowerCase(); }
  function numeric(value) {
    const result = Number(value);
    return Number.isFinite(result) ? result : null;
  }
  function hashToken(token) {
    return crypto.createHash("sha256").update(token, "utf8").digest("hex");
  }

  function sendError(res, error) {
    const code = clean(error && error.message) || "TREASURY_MONITOR_FAILED";
    const statuses = {
      TESTNET_ADMIN_SESSION_REQUIRED: 401,
      TESTNET_ADMIN_SESSION_INVALID: 401,
      TESTNET_ADMIN_SESSION_REVOKED: 401,
      TESTNET_ADMIN_SESSION_EXPIRED: 401,
      TESTNET_ADMIN_SESSION_LOOKUP_FAILED: 500,
      TREASURY_MONITOR_ROLE_FORBIDDEN: 403,
      TESTNET_TREASURY_WALLET_NOT_CONFIGURED: 503,
      TESTNET_TREASURY_WALLET_INVALID: 503,
      TESTNET_HORIZON_ACCOUNT_NOT_FOUND: 404,
      TESTNET_HORIZON_UNAVAILABLE: 502,
      TESTNET_HORIZON_RESPONSE_INVALID: 502,
      TREASURY_TRANSACTION_READ_FAILED: 502,
      TREASURY_RECONCILIATION_READ_FAILED: 503,
      TREASURY_CURSOR_INVALID: 400,
      TREASURY_PAGE_SIZE_INVALID: 400
    };
    const messages = {
      TESTNET_ADMIN_SESSION_REQUIRED: "A valid Testnet Admin session is required.",
      TESTNET_ADMIN_SESSION_INVALID: "The Testnet Admin session is invalid.",
      TESTNET_ADMIN_SESSION_REVOKED: "The Testnet Admin session has been revoked.",
      TESTNET_ADMIN_SESSION_EXPIRED: "The Testnet Admin session has expired.",
      TREASURY_MONITOR_ROLE_FORBIDDEN: "This Admin role is not authorised to view ALBUKHR TREASURY.",
      TESTNET_TREASURY_WALLET_NOT_CONFIGURED: "PI_TESTNET_APP_WALLET is not configured.",
      TESTNET_TREASURY_WALLET_INVALID: "The configured Testnet Treasury public wallet address is invalid.",
      TESTNET_HORIZON_ACCOUNT_NOT_FOUND: "The configured Testnet wallet was not found on Pi Testnet Horizon.",
      TESTNET_HORIZON_UNAVAILABLE: "Pi Testnet Horizon is unavailable. The balance was not estimated.",
      TESTNET_HORIZON_RESPONSE_INVALID: "Pi Testnet Horizon returned an incomplete account response.",
      TREASURY_TRANSACTION_READ_FAILED: "Testnet wallet transaction history could not be loaded.",
      TREASURY_RECONCILIATION_READ_FAILED: "Supabase transaction references could not be read for reconciliation.",
      TREASURY_CURSOR_INVALID: "The Horizon transaction cursor is invalid.",
      TREASURY_PAGE_SIZE_INVALID: "Transaction page size must be between 1 and 100."
    };
    return res.status(statuses[code] || 500).json({
      success: false, network: NETWORK, error: code,
      message: messages[code] || "The ALBUKHR TREASURY read-only request failed."
    });
  }

  async function requireTreasuryReader(req) {
    const token = clean(req.get("x-testnet-admin-session"));
    if (!token) throw new Error("TESTNET_ADMIN_SESSION_REQUIRED");

    const { data, error } = await supabase
      .from("testnet_admin_sessions")
      .select("id,admin_user_id,email,roles,network,expires_at,revoked_at")
      .eq("session_hash", hashToken(token))
      .eq("network", NETWORK)
      .maybeSingle();

    if (error) throw new Error("TESTNET_ADMIN_SESSION_LOOKUP_FAILED");
    if (!data) throw new Error("TESTNET_ADMIN_SESSION_INVALID");
    if (data.revoked_at) throw new Error("TESTNET_ADMIN_SESSION_REVOKED");
    if (!data.expires_at || new Date(data.expires_at).getTime() <= Date.now()) {
      throw new Error("TESTNET_ADMIN_SESSION_EXPIRED");
    }

    const roles = Array.isArray(data.roles) ? data.roles.map(clean) : [];
    if (!roles.some((role) => ALLOWED_READ_ROLES.has(role))) {
      throw new Error("TREASURY_MONITOR_ROLE_FORBIDDEN");
    }
    return {
      admin_user_id: data.admin_user_id,
      roles: roles.filter((role) => ALLOWED_READ_ROLES.has(role))
    };
  }

  function assertWallet() {
    if (!WALLET) throw new Error("TESTNET_TREASURY_WALLET_NOT_CONFIGURED");
    if (!/^G[A-Z2-7]{55}$/.test(WALLET)) {
      throw new Error("TESTNET_TREASURY_WALLET_INVALID");
    }
    return WALLET;
  }

  function mapHorizonError(error) {
    const status = Number(error && (error.status || (error.response && error.response.status)));
    const message = lower(error && error.message);
    if (status === 404 || message.includes("not found")) {
      return new Error("TESTNET_HORIZON_ACCOUNT_NOT_FOUND");
    }
    return new Error("TESTNET_HORIZON_UNAVAILABLE");
  }

  async function readAccount() {
    const wallet = assertWallet();
    let account;
    try {
      account = await horizonServer.loadAccount(wallet);
    } catch (error) {
      throw mapHorizonError(error);
    }

    if (!account || !Array.isArray(account.balances)) {
      throw new Error("TESTNET_HORIZON_RESPONSE_INVALID");
    }
    const native = account.balances.find((item) => lower(item.asset_type) === "native");
    const balance = native ? numeric(native.balance) : null;
    if (balance === null) throw new Error("TESTNET_HORIZON_RESPONSE_INVALID");

    const otherBalances = account.balances
      .filter((item) => lower(item.asset_type) !== "native")
      .map((item) => ({
        asset_type: clean(item.asset_type),
        asset_code: clean(item.asset_code) || null,
        asset_issuer: clean(item.asset_issuer) || null,
        balance: numeric(item.balance)
      }));

    return { wallet, account, balance, otherBalances };
  }

  function classifyOperation(record, wallet) {
    const type = lower(record.type);
    let from = "";
    let to = "";
    let assetType = "";
    let assetCode = "";
    let assetIssuer = "";
    let amount = null;
    let direction = "unclassified";
    let isPiTransfer = false;

    if (type === "payment") {
      from = clean(record.from);
      to = clean(record.to);
      assetType = clean(record.asset_type);
      assetCode = clean(record.asset_code);
      assetIssuer = clean(record.asset_issuer);
      amount = numeric(record.amount);
    } else if (type === "create_account") {
      from = clean(record.funder);
      to = clean(record.account);
      assetType = "native";
      amount = numeric(record.starting_balance);
    } else if (type === "path_payment_strict_receive" || type === "path_payment_strict_send") {
      from = clean(record.from);
      to = clean(record.to);
      if (from === wallet && lower(record.source_asset_type) === "native") {
        assetType = "native";
        amount = numeric(record.source_amount);
      } else if (to === wallet && lower(record.asset_type) === "native") {
        assetType = "native";
        amount = numeric(record.amount || record.destination_amount);
      } else {
        assetType = clean(record.asset_type || record.source_asset_type);
        amount = numeric(record.amount || record.destination_amount || record.source_amount);
      }
    } else if (type === "account_merge") {
      from = clean(record.account);
      to = clean(record.into);
      assetType = "native";
      amount = numeric(record.amount);
    } else {
      from = clean(record.from || record.source_account || record.funder || record.account);
      to = clean(record.to || record.into);
      assetType = clean(record.asset_type);
      amount = numeric(record.amount || record.starting_balance);
    }

    if (lower(assetType) === "native" && amount !== null) {
      if (from === wallet) direction = "sent";
      else if (to === wallet) direction = "received";
      isPiTransfer = direction !== "unclassified";
    }

    const asset = lower(assetType) === "native"
      ? "PI"
      : (assetCode && assetIssuer
        ? assetCode + " (" + assetIssuer.slice(0, 5) + "…" + assetIssuer.slice(-5) + ")"
        : assetCode || assetType || "UNKNOWN_ASSET");

    return {
      id: clean(record.id || record.paging_token || record.transaction_hash),
      paging_token: clean(record.paging_token) || null,
      txid: clean(record.transaction_hash || record.transactionHash || record.transaction_id) || null,
      created_at: clean(record.created_at) || null,
      operation_type: clean(record.type) || "unknown",
      direction,
      amount,
      asset,
      is_pi_transfer: isPiTransfer,
      from: from || null,
      to: to || null,
      successful: record.transaction_successful !== false
    };
  }

  async function readMatchingSources(txids) {
    const ids = Array.from(new Set(txids.map(clean).filter(Boolean).map(lower)));
    const result = new Map();
    if (!ids.length) return result;

    function add(txid, source) {
      const key = lower(txid);
      if (!key) return;
      const rows = result.get(key) || [];
      const signature = source.type + ":" + clean(source.id || source.status || "");
      if (!rows.some((item) => item.signature === signature)) {
        rows.push({ ...source, signature });
      }
      result.set(key, rows);
    }

    async function query(table, columns, column, mapper) {
      const { data, error } = await supabase.from(table)
        .select(columns)
        .eq("network", NETWORK)
        .in(column, ids)
        .limit(Math.min(500, ids.length * 4));
      if (error) throw new Error("TREASURY_RECONCILIATION_READ_FAILED");
      (data || []).forEach(mapper);
    }

    await Promise.all([
      query("project_liquidity_payments",
        "id,project_code,amount,pi_status,verification_status,verification_reference",
        "verification_reference", (row) => add(row.verification_reference, {
          type: "project_liquidity", label: "Project Liquidity", id: row.id,
          project_code: row.project_code || null, amount: numeric(row.amount),
          status: row.pi_status || null, verification_status: row.verification_status || null
        })),
      query("testnet_stake_payments",
        "id,project_code,amount,pi_status,verification_status,txid",
        "txid", (row) => add(row.txid, {
          type: "staking_payment", label: "Staking Payment", id: row.id,
          project_code: row.project_code || null, amount: numeric(row.amount),
          status: row.pi_status || null, verification_status: row.verification_status || null
        })),
      query("testnet_platform_fee_ledger",
        "id,entry_type,movement,amount,payment_txid",
        "payment_txid", (row) => add(row.payment_txid, {
          type: "platform_fee", label: "Platform Fee", id: row.id,
          amount: numeric(row.amount), status: row.entry_type || null,
          movement: row.movement || null
        })),
      query("withdrawal_requests",
        "id,withdrawal_type,requested_amount,fee_amount,net_amount,status,txid",
        "txid", (row) => add(row.txid, {
          type: "investor_withdrawal",
          label: row.withdrawal_type === "capital" ? "Investor Capital Withdrawal" : "Investor Reward Withdrawal",
          id: row.id, amount: numeric(row.net_amount), status: row.status || null
        })),
      query("project_owner_withdrawals",
        "id,requested_amount,fee_amount,net_amount,status,txid",
        "txid", (row) => add(row.txid, {
          type: "owner_withdrawal", label: "Project Owner Withdrawal",
          id: row.id, amount: numeric(row.net_amount), status: row.status || null
        })),
      query("testnet_outflow_fee_assessments",
        "id,source_type,fee_status,requested_amount,fee_amount,recipient_amount,fee_payment_txid,payout_txid",
        "fee_payment_txid", (row) => add(row.fee_payment_txid, {
          type: "outflow_fee_payment", label: "Withdrawal Fee Payment",
          id: row.id, amount: numeric(row.fee_amount), status: row.fee_status || null,
          source_type: row.source_type || null
        })),
      query("testnet_outflow_fee_assessments",
        "id,source_type,fee_status,requested_amount,fee_amount,recipient_amount,fee_payment_txid,payout_txid",
        "payout_txid", (row) => add(row.payout_txid, {
          type: "outflow_payout", label: "Stellar SDK Payout",
          id: row.id, amount: numeric(row.recipient_amount), status: row.fee_status || null,
          source_type: row.source_type || null
        })),
      query("testnet_withdrawal_readiness_runs",
        "id,test_key,status,requested_amount,fee_payment_txid,payout_txid",
        "fee_payment_txid", (row) => add(row.fee_payment_txid, {
          type: "withdrawal_readiness_fee", label: "Withdrawal Readiness Fee Test",
          id: row.id, amount: numeric(row.requested_amount), status: row.status || null,
          test_key: row.test_key || null
        })),
      query("testnet_withdrawal_readiness_runs",
        "id,test_key,status,requested_amount,fee_payment_txid,payout_txid",
        "payout_txid", (row) => add(row.payout_txid, {
          type: "withdrawal_readiness_payout", label: "Withdrawal Readiness Stellar Payout",
          id: row.id, amount: numeric(row.requested_amount), status: row.status || null,
          test_key: row.test_key || null
        }))
    ]);

    return result;
  }

  router.get("/summary", async (req, res) => {
    try {
      const admin = await requireTreasuryReader(req);
      const { wallet, account, balance, otherBalances } = await readAccount();
      return res.json({
        success: true,
        network: NETWORK,
        module: "ALBUKHR TREASURY",
        requested_by: { admin_user_id: admin.admin_user_id, roles: admin.roles },
        wallet: {
          address: wallet,
          balance,
          asset: "PI",
          balance_label: "WALLET BALANCE",
          balance_source: "pi_testnet_horizon",
          checked_at: new Date().toISOString(),
          sequence: clean(account.sequence),
          subentry_count: numeric(account.subentry_count),
          last_modified_ledger: numeric(account.last_modified_ledger),
          other_balances: otherBalances
        },
        permissions: { read_only: true, can_send: false, can_sign: false }
      });
    } catch (error) {
      console.error("[ALBUKHR TREASURY SUMMARY]", clean(error && error.message));
      return sendError(res, error);
    }
  });

  router.get("/transactions", async (req, res) => {
    try {
      await requireTreasuryReader(req);
      const wallet = assertWallet();
      const rawLimit = req.query.limit == null ? DEFAULT_LIMIT : Number(req.query.limit);
      if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > MAX_LIMIT) {
        throw new Error("TREASURY_PAGE_SIZE_INVALID");
      }

      const cursor = clean(req.query.cursor);
      if (cursor && (!/^[0-9]+$/.test(cursor) || cursor.length > 40)) {
        throw new Error("TREASURY_CURSOR_INVALID");
      }

      let query = horizonServer.operations()
        .forAccount(wallet)
        .order("desc")
        .limit(rawLimit);
      if (cursor) query = query.cursor(cursor);

      let page;
      try {
        page = await query.call();
      } catch (_) {
        throw new Error("TREASURY_TRANSACTION_READ_FAILED");
      }

      const records = Array.isArray(page && page.records) ? page.records : [];
      const operations = records.map((record) => classifyOperation(record, wallet));
      const matches = await readMatchingSources(operations.map((item) => item.txid).filter(Boolean));

      const transactions = operations.map((operation) => {
        const matchesForTx = operation.txid ? (matches.get(lower(operation.txid)) || []) : [];
        const sources = matchesForTx.map(({ signature, ...item }) => item);
        return {
          ...operation,
          reconciliation: {
            status: sources.length ? "matched" : "unmatched",
            sources
          }
        };
      });

      const matched = transactions.filter((item) => item.reconciliation.status === "matched").length;
      const last = records.length ? records[records.length - 1] : null;

      return res.json({
        success: true,
        network: NETWORK,
        module: "ALBUKHR TREASURY",
        wallet: { address: wallet },
        pagination: {
          limit: rawLimit,
          next_cursor: last ? (clean(last.paging_token) || null) : null,
          has_more: records.length === rawLimit
        },
        page_summary: {
          returned_operations: transactions.length,
          matched_operations: matched,
          unmatched_operations: transactions.length - matched,
          native_pi_transfer_operations: transactions.filter((item) => item.is_pi_transfer).length
        },
        transactions
      });
    } catch (error) {
      console.error("[ALBUKHR TREASURY TRANSACTIONS]", clean(error && error.message));
      return sendError(res, error);
    }
  });

  return router;
}

module.exports = createTestnetTreasuryMonitorRouter;
