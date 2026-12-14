const express = require("express");
const crypto = require("crypto");

/*
 * ALBUKHR TESTNET STAKING ROUTER v1
 *
 * Additive Testnet-only route module. It does not expose Supabase directly to
 * the browser and does not send payout transactions itself. It verifies the
 * official Pi payment and delegates intent/stake accounting to service-role
 * PostgreSQL RPCs. Do not mount this on the Mainnet API.
 */
function createTestnetStakingRouter({
  supabase,
  axios,
  piApiKey,
  piApiBase = "https://api.minepi.com/v2",
  piTestnetAppWallet = "",
}) {
  if (!supabase) throw new Error("SUPABASE_CLIENT_REQUIRED");
  if (!axios) throw new Error("AXIOS_CLIENT_REQUIRED");
  if (!piApiKey) throw new Error("PI_API_KEY_REQUIRED");

  const router = express.Router();
  const NETWORK = "testnet";

  function clean(value) {
    return String(value == null ? "" : value).trim();
  }

  function numeric(value) {
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
  }

  function hashToken(token) {
    return crypto.createHash("sha256").update(token, "utf8").digest("hex");
  }

  function bearer(req) {
    const value = clean(req.get("authorization"));
    return /^Bearer\s+/i.test(value)
      ? value.replace(/^Bearer\s+/i, "").trim()
      : "";
  }

  function sessionToken(req) {
    return clean(req.get("x-testnet-session"));
  }

  function adminSessionToken(req) {
  return clean(req.get("x-testnet-admin-session"));
  }

  function apiError(res, error) {
    const code = clean(error && error.message) || "TESTNET_STAKING_ERROR";
    const statuses = {
  // TESTNET USER SESSION
  TESTNET_SESSION_REQUIRED: 401,
  TESTNET_SESSION_INVALID: 401,
  TESTNET_SESSION_REVOKED: 401,
  TESTNET_SESSION_EXPIRED: 401,

  // PI ACCESS TOKEN
  PI_ACCESS_TOKEN_REQUIRED: 401,
  PI_ACCESS_TOKEN_INVALID: 401,
  PI_ACCESS_TOKEN_VERIFY_FAILED: 502,
  PI_USER_SESSION_MISMATCH: 403,
  OWNER_IDENTITY_LOOKUP_FAILED: 500,
OWNER_SANDBOX_IDENTITY_NOT_LINKED: 403,

  // PI PAYMENT VALIDATION
  PI_PAYMENT_NOT_FOUND: 404,
  PI_PAYMENT_USER_MISMATCH: 403,
  PI_PAYMENT_NETWORK_INVALID: 400,
  PI_PAYMENT_DIRECTION_INVALID: 400,
  PI_PAYMENT_CANCELLED: 409,
  PI_PAYMENT_CANCELLED_WITH_TRANSACTION_EVIDENCE: 409,
  PI_PAYMENT_AMOUNT_INVALID: 400,
  PI_PAYMENT_DESTINATION_MISMATCH: 400,
  PI_PAYMENT_NOT_APPROVED: 409,
  PI_PAYMENT_NOT_COMPLETED: 409,
  PI_PAYMENT_NOT_VERIFIED: 409,
  PI_PAYMENT_TXID_MISMATCH: 409,
  PI_PAYMENT_NOT_CONFIRMED_CANCELLED: 409,

  // PROJECT VALIDATION
  PROJECT_ID_AND_CODE_REQUIRED: 400,
  PROJECT_NOT_APPROVED: 400,
  PROJECT_NOT_FOUND: 404,
  PROJECT_TREASURY_NOT_ACTIVE: 400,
  PROJECT_TREASURY_APP_WALLET_MISMATCH: 400,

  // STAKE INTENT VALIDATION
  STAKE_INTENT_ID_REQUIRED: 400,
  STAKE_INTENT_NOT_FOUND: 404,
  STAKE_INTENT_MISMATCH: 409,
  STAKE_INTENT_NOT_PENDING: 409,
  STAKE_INTENT_ALREADY_PENDING: 409,
  STAKE_INTENT_ALREADY_BOUND_TO_PAYMENT: 409,
  STAKE_INTENT_EXPIRED: 409,
  STAKE_INTENT_PAYMENT_NOT_ARMED: 409,
  STAKE_INTENT_BIND_FAILED: 409,
  STAKE_INTENT_CANCEL_FAILED: 409,
  STAKE_INTENT_FINALIZATION_FAILED: 409,
    STAKE_INTENT_RECOVERY_CONFLICT: 409,
  STAKE_INTENT_RECOVERY_READ_FAILED: 500,

  // STAKING OPERATIONS
  STAKING_OFFERS_READ_FAILED: 500,
  STAKING_COVERAGE_READ_FAILED: 500,
  STAKING_INTENT_CREATE_FAILED: 409,
  STAKING_OFFER_FIELDS_REQUIRED: 400,
  STAKING_NOT_ENABLED_OR_NOT_APPROVED: 409,
  STAKING_TERM_NOT_ACTIVE: 409,
  PROJECT_OWNER_ACCESS_DENIED: 403,
  TESTNET_STAKING_MAX_DEPLOYMENT_EXCEEDED: 409,
    STAKE_PAYMENT_READ_FAILED: 500,
  STAKE_PAYMENT_RECORD_MISMATCH: 409,
  STAKE_PAYMENT_EVIDENCE_CONFLICT: 409,
  STAKE_PAYMENT_RECORD_WRITE_FAILED: 500,

  // PI PAYMENT EXECUTION
  PI_APPROVE_FAILED: 502,
  PI_COMPLETE_FAILED: 502,

  // TESTNET ADMIN SESSION
  TESTNET_ADMIN_SESSION_REQUIRED: 401,
  TESTNET_ADMIN_SESSION_INVALID: 401,
  TESTNET_ADMIN_SESSION_REVOKED: 401,
  TESTNET_ADMIN_SESSION_EXPIRED: 401,
  TESTNET_ADMIN_SESSION_LOOKUP_FAILED: 500,
  TESTNET_ADMIN_ROLE_REQUIRED: 403,

  // STAKING POLICY ADMINISTRATION
  STAKING_POLICY_SUPER_ADMIN_REQUIRED: 403,
  STAKING_POLICY_PROJECT_SCOPE_REQUIRED: 403,
  STAKING_POLICY_READ_FAILED: 500,
    TESTNET_RISK_PROJECTS_READ_FAILED: 500,
  TESTNET_RISK_TREASURY_READ_FAILED: 500,
  STAKING_POLICY_ALREADY_EXISTS: 409,
  STAKING_POLICY_PROVISION_FAILED: 500,
    STAKING_POLICY_REVIEW_FAILED: 500,
  STAKING_POLICY_REVIEW_DECISION_INVALID: 400,
  STAKING_POLICY_NOT_APPROVED: 409,
  STAKING_POLICY_NOT_PROVISIONED: 409,
  STAKING_POLICY_NOT_PENDING_REVIEW: 409,
  STAKING_POLICY_REVIEW_STALE: 409,
    PROJECT_STAKING_STAGE_REQUIRED: 409,
  GLOBAL_UNIVERSAL_RISK_POLICY_NOT_CONFIGURED: 409,
  GLOBAL_UNIVERSAL_RISK_POLICY_INVALID: 400,
  GLOBAL_UNIVERSAL_RISK_POLICY_MUST_MATCH_APPROVED_LIMITS: 400,
  PROJECT_TREASURY_NOT_CONFIGURED: 409,

  // TESTNET STAKING STAGE ADMINISTRATION
  TESTNET_STAKING_STAGE_SUPER_ADMIN_REQUIRED: 403,
  TESTNET_ADMIN_ACTOR_ID_REQUIRED: 500,

  STAKING_STAGE_PROJECTS_READ_FAILED: 500,
  STAKING_STAGE_TREASURY_READ_FAILED: 500,
  STAKING_STAGE_UPDATE_FAILED: 500,

  // TESTNET PROJECT STAGE VALIDATION
  TESTNET_PROJECT_STAGE_FIELDS_REQUIRED: 400,
  TESTNET_PROJECT_STAKING_STAGE_INVALID: 400,
  TESTNET_APPROVED_PROJECT_REQUIRED: 404,

  TESTNET_PROJECT_STAGE_CHANGE_BLOCKED_PENDING_STAKE_INTENTS: 409,
  TESTNET_PROJECT_STAGE_CAP_BELOW_OUTSTANDING_PRINCIPAL: 409,

  // GLOBAL TESTNET POLICY VALIDATION
  GLOBAL_TESTNET_POLICY_NOT_CONFIGURED: 409,

  // GLOBAL STAKING STAGE POLICY VALIDATION
  GLOBAL_STAKING_STAGE_POLICY_NOT_CONFIGURED: 409,
  GLOBAL_STAKING_STAGE_POLICY_INVALID: 400,

    // TESTNET STAKING COVERAGE
  TESTNET_STAKING_COVERAGE_UNAVAILABLE: 409,

  // TESTNET PROJECT-LEVEL STAKING ENABLEMENT
  TESTNET_STAKING_ENABLEMENT_FIELDS_REQUIRED: 400,
  TESTNET_STAKING_ENABLEMENT_REASON_REQUIRED: 400,
  TESTNET_STAKING_ENABLEMENT_ADMIN_REQUIRED: 403,
  TESTNET_STAKING_ENABLEMENT_PROJECT_NOT_FOUND: 404,
  TESTNET_STAKING_ENABLEMENT_PROJECT_NOT_APPROVED: 409,
  TESTNET_STAKING_ENABLEMENT_MAINNET_APPROVAL_REQUIRED: 409,
  TESTNET_STAKING_ENABLEMENT_RISK_CONTROLS_NOT_APPROVED: 409,
  TESTNET_STAKING_ENABLEMENT_POLICY_NOT_CONFIGURED: 409,
  TESTNET_STAKING_ENABLEMENT_LIMITS_INVALID: 409,
  TESTNET_STAKING_ENABLEMENT_TREASURY_NOT_READY: 409,
  TESTNET_STAKING_ENABLEMENT_OFFERS_NOT_READY: 409,
  TESTNET_STAKING_ENABLEMENT_COVERAGE_NOT_READY: 409,
  TESTNET_STAKING_ENABLEMENT_PENDING_INTENTS: 409,
  TESTNET_STAKING_ENABLEMENT_GUARD_REJECTED: 409,
  TESTNET_STAKING_ENABLEMENT_FAILED: 409
};

    const status = Number(error && error.status) || statuses[code] || 400;
    return res.status(status).json({
      success: false,
      network: NETWORK,
      error: code,
      message: friendlyMessage(code),
    });
  }

  function friendlyMessage(code) {
  const messages = {
    // TESTNET USER SESSION
    TESTNET_SESSION_REQUIRED:
      "A valid ALBUKHR Testnet session is required.",
    TESTNET_SESSION_INVALID:
      "The ALBUKHR Testnet session is invalid.",
    TESTNET_SESSION_REVOKED:
      "The ALBUKHR Testnet session has been revoked.",
    TESTNET_SESSION_EXPIRED:
      "The ALBUKHR Testnet session has expired.",

    // PI AUTHENTICATION
    PI_ACCESS_TOKEN_REQUIRED:
      "Pi authentication is required before staking.",
    PI_ACCESS_TOKEN_INVALID:
      "Pi authentication could not be verified.",
    PI_ACCESS_TOKEN_VERIFY_FAILED:
      "Pi authentication could not be verified because the Pi service is unavailable.",
    PI_USER_SESSION_MISMATCH:
      "Your Pi identity does not match your Testnet session.",

    // PI PAYMENT VALIDATION
    PI_PAYMENT_NOT_FOUND:
      "The requested Pi payment could not be found.",
    PI_PAYMENT_USER_MISMATCH:
      "The Pi payment does not belong to your authenticated Pi account.",
    PI_PAYMENT_NETWORK_INVALID:
      "The Pi payment was not made on the required Testnet network.",
    PI_PAYMENT_DIRECTION_INVALID:
      "The Pi payment direction is invalid for this operation.",
    PI_PAYMENT_CANCELLED:
      "This Pi payment has already been cancelled.",
    PI_PAYMENT_CANCELLED_WITH_TRANSACTION_EVIDENCE:
  "Pi reports cancellation but transaction evidence exists. The reward reserve remains locked for manual review.",
    PI_PAYMENT_AMOUNT_INVALID:
      "The Pi payment amount does not match the required amount.",
    PI_PAYMENT_DESTINATION_MISMATCH:
      "The Pi payment destination is not the approved Testnet treasury.",
    PI_PAYMENT_NOT_APPROVED:
      "The Pi payment has not been approved.",
    PI_PAYMENT_NOT_COMPLETED:
      "The Pi payment has not been completed.",
    PI_PAYMENT_NOT_VERIFIED:
      "The Pi payment could not be verified.",
    PI_PAYMENT_TXID_MISMATCH:
      "The blockchain transaction ID does not match the verified Pi payment.",
    PI_PAYMENT_NOT_CONFIRMED_CANCELLED:
      "Pi has not confirmed the payment cancellation; the reward reserve remains protected until reconciliation.",

    // PROJECT VALIDATION
    PROJECT_ID_AND_CODE_REQUIRED:
      "A valid project ID and project code are required.",
    PROJECT_NOT_APPROVED:
      "This project has not been approved for Testnet staking.",
    PROJECT_NOT_FOUND:
      "The requested project could not be found.",
    PROJECT_TREASURY_NOT_CONFIGURED:
      "The project treasury has not been configured.",
    PROJECT_TREASURY_NOT_ACTIVE:
      "The project treasury is not active.",
    PROJECT_TREASURY_APP_WALLET_MISMATCH:
      "The configured project treasury does not match the Testnet app wallet.",

    // STAKE INTENT VALIDATION
    STAKE_INTENT_ID_REQUIRED:
      "A staking intent ID is required.",
    STAKE_INTENT_NOT_FOUND:
      "The requested staking intent could not be found.",
    STAKE_INTENT_MISMATCH:
      "The staking intent does not match the requested project or payment.",
    STAKE_INTENT_NOT_PENDING:
      "This staking intent is no longer pending.",
    STAKE_INTENT_ALREADY_PENDING:
      "You already have an unresolved staking payment for this project. Reconcile or cancel it before creating another stake.",
    STAKE_INTENT_ALREADY_BOUND_TO_PAYMENT:
      "This staking intent is already linked to another Pi payment.",
    STAKE_INTENT_EXPIRED:
      "This staking intent has expired. Create a new staking request.",
    STAKE_INTENT_PAYMENT_NOT_ARMED:
      "The staking request has not been armed for Pi payment. Start the payment through the ALBUKHR Testnet flow.",
    STAKE_INTENT_BIND_FAILED:
      "The Pi payment could not be safely linked to the staking intent.",
    STAKE_INTENT_CANCEL_FAILED:
      "The staking intent could not be cancelled. Please reconcile its current payment status.",
    STAKE_INTENT_FINALIZATION_FAILED:
      "The payment was verified, but the stake needs safe reconciliation. Do not make a second payment.",
        STAKE_INTENT_RECOVERY_CONFLICT:
      "More than one pending Testnet stake intent exists for this project. Contact ALBUKHR Testnet admin before continuing.",

    STAKE_INTENT_RECOVERY_READ_FAILED:
      "The pending Testnet stake intent could not be retrieved. No new payment should be started until recovery is checked.",

    // STAKING OPERATIONS
    STAKING_OFFERS_READ_FAILED:
      "Staking offers could not be loaded. Please try again later.",
    STAKING_COVERAGE_READ_FAILED:
      "The project's staking liquidity coverage could not be verified.",
    STAKING_INTENT_CREATE_FAILED:
      "The staking offer cannot be reserved under current ALBUKHR policy or liquidity coverage.",
    STAKING_OFFER_FIELDS_REQUIRED:
      "A valid staking duration and reward rate are required.",
    STAKING_NOT_ENABLED_OR_NOT_APPROVED:
      "Staking is not enabled for this approved Testnet project.",
    STAKING_TERM_NOT_ACTIVE:
      "The selected staking term is not currently active for this project.",
    STAKE_PAYMENT_READ_FAILED:
      "The staking payment record could not be retrieved.",
    STAKE_PAYMENT_RECORD_MISMATCH:
      "The staking payment record does not match the verified payment details.",
    STAKE_PAYMENT_RECORD_WRITE_FAILED:
      "The verified staking payment could not be recorded. Reconciliation is required.",

    // PI PAYMENT EXECUTION
    PI_APPROVE_FAILED:
      "Pi could not approve this payment. Please check its status before trying again.",
    PI_COMPLETE_FAILED:
      "Pi could not complete this payment. Check the payment status before attempting another payment.",

    // EXISTING STAKING POLICY RULES
    STAKING_POLICY_NOT_APPROVED:
      "ALBUKHR has not enabled staking for this project yet.",
    STAKING_REWARD_RATE_EXCEEDS_ALBUKHR_LIMIT:
      "The requested reward rate exceeds the maximum approved by ALBUKHR.",
    STAKING_DURATION_NOT_ALLOWED:
      "This staking duration is not in the ALBUKHR-approved duration list.",
    PROJECT_OWNER_ACCESS_DENIED:
      "Only the verified owner of this Testnet project can change its offers.",

    // TESTNET ADMIN SESSION
    TESTNET_ADMIN_SESSION_REQUIRED:
      "A Testnet admin session is required.",
    TESTNET_ADMIN_SESSION_INVALID:
      "The Testnet admin session is invalid.",
    TESTNET_ADMIN_SESSION_REVOKED:
      "The Testnet admin session has been revoked.",
    TESTNET_ADMIN_SESSION_EXPIRED:
      "The Testnet admin session has expired.",
    TESTNET_ADMIN_SESSION_LOOKUP_FAILED:
      "The Testnet admin session could not be verified because of a server error.",
    TESTNET_ADMIN_ROLE_REQUIRED:
      "An authorized Testnet admin role is required.",

    // STAKING POLICY ADMINISTRATION
    STAKING_POLICY_SUPER_ADMIN_REQUIRED:
      "Only a Testnet super admin can provision a staking policy.",
    STAKING_POLICY_PROJECT_SCOPE_REQUIRED:
      "The admin session is not authorized for this project.",
    STAKING_POLICY_READ_FAILED:
      "The staking policy could not be loaded.",
        TESTNET_RISK_PROJECTS_READ_FAILED:
      "Approved Testnet projects could not be loaded for risk-control administration.",
    TESTNET_RISK_TREASURY_READ_FAILED:
      "Testnet project treasury information could not be loaded for risk-control administration.",
    STAKING_POLICY_ALREADY_EXISTS:
      "A staking policy record already exists; provisioning did not change it.",
    STAKING_POLICY_PROVISION_FAILED:
      "The pending staking policy could not be provisioned.",
    STAKING_POLICY_REVIEW_FAILED:
  "The staking risk-control review could not be saved.",

STAKING_POLICY_REVIEW_DECISION_INVALID:
  "Choose approved, rejected, or suspended for the risk-control review.",

STAKING_POLICY_NOT_PROVISIONED:
  "A pending risk-control record must be provisioned before review.",

STAKING_POLICY_NOT_PENDING_REVIEW:
  "This risk-control record is no longer awaiting review.",

STAKING_POLICY_REVIEW_STALE:
  "The project stage or global staking policy changed. Review the current risk limits.",

PROJECT_STAKING_STAGE_REQUIRED:
  "Assign an approved staking stage before provisioning risk controls.",
    GLOBAL_UNIVERSAL_RISK_POLICY_NOT_CONFIGURED:
      "The universal Testnet risk policy is missing or incomplete.",

    GLOBAL_UNIVERSAL_RISK_POLICY_INVALID:
      "The universal Testnet risk policy failed validation.",

    GLOBAL_UNIVERSAL_RISK_POLICY_MUST_MATCH_APPROVED_LIMITS:
      "The universal Testnet risk policy must remain at 50% reserve, 25% deployment and 100 PI maximum active principal.",

PROJECT_TREASURY_NOT_CONFIGURED:
  "Configure an active project treasury and liquidity target before provisioning risk controls.",

OWNER_IDENTITY_LOOKUP_FAILED:
  "ALBUKHR could not verify the identity link. Please try again later.",

OWNER_SANDBOX_IDENTITY_NOT_LINKED:
  "Your Pi Testnet account is not linked to this ALBUKHR Testnet account.",

    // TESTNET STAKING STAGE ADMINISTRATION
    TESTNET_STAKING_STAGE_SUPER_ADMIN_REQUIRED:
      "Only a Testnet super admin can assign or change a project's staking stage.",
    TESTNET_ADMIN_ACTOR_ID_REQUIRED:
      "The verified Testnet admin identity is missing. The staking stage change cannot proceed.",

    STAKING_STAGE_PROJECTS_READ_FAILED:
      "Approved Testnet projects could not be loaded for staking stage management.",
    STAKING_STAGE_TREASURY_READ_FAILED:
      "Testnet project treasury information could not be loaded.",
    STAKING_STAGE_UPDATE_FAILED:
      "The project's staking stage could not be updated. Please verify its current status before trying again.",

    // TESTNET PROJECT STAGE VALIDATION
    TESTNET_PROJECT_STAGE_FIELDS_REQUIRED:
      "A valid project identifier and staking stage are required.",
    TESTNET_PROJECT_STAKING_STAGE_INVALID:
      "The selected staking stage is invalid. Choose an ALBUKHR-supported Testnet stage.",
    TESTNET_APPROVED_PROJECT_REQUIRED:
      "Only an approved Testnet project can be assigned a staking stage.",
    TESTNET_PROJECT_STAGE_CHANGE_BLOCKED_PENDING_STAKE_INTENTS:
      "The project's staking stage cannot be changed while unresolved staking payment intents exist.",
    TESTNET_PROJECT_STAGE_CAP_BELOW_OUTSTANDING_PRINCIPAL:
      "The selected stage capacity is below the project's outstanding staking principal.",

    // GLOBAL TESTNET POLICY VALIDATION
    GLOBAL_TESTNET_POLICY_NOT_CONFIGURED:
      "The global Testnet staking policy has not been configured.",
    GLOBAL_STAKING_STAGE_POLICY_NOT_CONFIGURED:
      "The global staking stage policy has not been configured.",
    GLOBAL_STAKING_STAGE_POLICY_INVALID:
      "The configured global staking stage policy is invalid. Review its configuration before proceeding.",

    // TESTNET STAKING COVERAGE
    TESTNET_STAKING_COVERAGE_UNAVAILABLE:
      "The project's Testnet staking liquidity coverage is unavailable or insufficient."
        ,

    // TESTNET PROJECT-LEVEL STAKING ENABLEMENT
    TESTNET_STAKING_ENABLEMENT_FIELDS_REQUIRED:
      "A Testnet project, enable/disable decision, and valid reason are required.",
    TESTNET_STAKING_ENABLEMENT_REASON_REQUIRED:
      "Enter a reason of at least 10 characters and no more than 500 characters.",
    TESTNET_STAKING_ENABLEMENT_ADMIN_REQUIRED:
      "Only an active Testnet Super Admin may enable or disable project staking.",
    TESTNET_STAKING_ENABLEMENT_PROJECT_NOT_FOUND:
      "The Testnet project could not be found.",
    TESTNET_STAKING_ENABLEMENT_PROJECT_NOT_APPROVED:
      "The project is not currently approved in Testnet.",
    TESTNET_STAKING_ENABLEMENT_MAINNET_APPROVAL_REQUIRED:
      "The project does not have a verified Mainnet-approved mirror record.",
    TESTNET_STAKING_ENABLEMENT_RISK_CONTROLS_NOT_APPROVED:
      "ALBUKHR risk controls must be approved before project staking can be enabled.",
    TESTNET_STAKING_ENABLEMENT_POLICY_NOT_CONFIGURED:
      "The global Testnet staking policy is incomplete or invalid.",
    TESTNET_STAKING_ENABLEMENT_LIMITS_INVALID:
      "The approved project risk limits are incomplete or do not match the current global policy.",
    TESTNET_STAKING_ENABLEMENT_TREASURY_NOT_READY:
      "The project treasury must be active, use the approved global Testnet wallet, and meet its verified liquidity target.",
    TESTNET_STAKING_ENABLEMENT_OFFERS_NOT_READY:
      "At least one active owner offer is required, and every active offer must comply with approved durations and reward caps.",
    TESTNET_STAKING_ENABLEMENT_COVERAGE_NOT_READY:
      "The project's tracked assets, liquidity buffer, reserve coverage, or outstanding principal do not meet the staking safety checks.",
    TESTNET_STAKING_ENABLEMENT_PENDING_INTENTS:
      "This project has unresolved stake-payment intents. Reconcile or cancel them before disabling staking.",
    TESTNET_STAKING_ENABLEMENT_GUARD_REJECTED:
      "The database rejected an unexpected change outside the project staking enablement flag.",
    TESTNET_STAKING_MAX_DEPLOYMENT_EXCEEDED:
  "This stake would exceed the approved Universal Risk maximum-deployment limit.",
    TESTNET_STAKING_ENABLEMENT_FAILED:
      "Project staking could not be enabled or disabled. Review the current Testnet policy and try again."
  };

  return messages[code] || "An unexpected error occurred. Please try again or contact ALBUKHR support.";
      }

  async function getTestnetSession(req) {
    const token = sessionToken(req);
    if (!token) throw new Error("TESTNET_SESSION_REQUIRED");

    const { data, error } = await supabase
      .from("testnet_sessions")
      .select(
  "id,pi_uid,testnet_pi_uid,username,wallet_address,network,expires_at,revoked_at"
)
      .eq("session_hash", hashToken(token))
      .eq("network", NETWORK)
      .maybeSingle();

    if (error) throw new Error("TESTNET_SESSION_INVALID");
    if (!data) throw new Error("TESTNET_SESSION_INVALID");
    if (data.revoked_at) throw new Error("TESTNET_SESSION_REVOKED");
    if (!data.expires_at || new Date(data.expires_at).getTime() <= Date.now()) {
      throw new Error("TESTNET_SESSION_EXPIRED");
    }
    return data;
  }

  async function getTestnetAdminSession(req) {
  const token = adminSessionToken(req);

  if (!token) {
    throw new Error("TESTNET_ADMIN_SESSION_REQUIRED");
  }

  const { data, error } = await supabase
    .from("testnet_admin_sessions")
    .select(
      "id,admin_user_id,email,roles,scoped_projects," +
      "network,expires_at,revoked_at"
    )
    .eq("session_hash", hashToken(token))
    .eq("network", NETWORK)
    .maybeSingle();

  if (error) {
    throw new Error("TESTNET_ADMIN_SESSION_LOOKUP_FAILED");
  }

  if (!data) {
    throw new Error("TESTNET_ADMIN_SESSION_INVALID");
  }

  if (data.revoked_at) {
    throw new Error("TESTNET_ADMIN_SESSION_REVOKED");
  }

  if (
    !data.expires_at ||
    new Date(data.expires_at).getTime() <= Date.now()
  ) {
    throw new Error("TESTNET_ADMIN_SESSION_EXPIRED");
  }

  const roles = Array.isArray(data.roles)
    ? data.roles.map(clean)
    : [];

  if (
    !roles.includes("super_admin") &&
    !roles.includes("finance_admin")
  ) {
    throw new Error("TESTNET_ADMIN_ROLE_REQUIRED");
  }

  return { ...data, roles };
}

function assertAdminProjectScope(adminSession, project) {
  if ((adminSession.roles || []).includes("super_admin")) {
    return;
  }

  const scope = adminSession.scoped_projects;

  if (!Array.isArray(scope) || scope.length === 0) {
    throw new Error("STAKING_POLICY_PROJECT_SCOPE_REQUIRED");
  }

  const projectId = clean(project && project.id);
  const projectCode = clean(project && project.project_code);

  const allowed = scope.some((entry) => {
    if (typeof entry === "string") {
      return entry === projectId || entry === projectCode;
    }

    if (entry && typeof entry === "object") {
      return (
        clean(entry.project_id) === projectId ||
        clean(entry.project_code) === projectCode
      );
    }

    return false;
  });

  if (!allowed) {
    throw new Error("STAKING_POLICY_PROJECT_SCOPE_REQUIRED");
  }
}

  async function getPiUser(accessToken) {
    const token = clean(accessToken);
    if (!token) throw new Error("PI_ACCESS_TOKEN_REQUIRED");

    try {
      const response = await axios.get(`${piApiBase}/me`, {
        headers: { Authorization: `Bearer ${token}` },
        timeout: 15000,
      });
      if (!response.data || !clean(response.data.uid)) {
        throw new Error("PI_ACCESS_TOKEN_INVALID");
      }
      return response.data;
    } catch (error) {
      if (error && error.message === "PI_ACCESS_TOKEN_INVALID") throw error;
      const status = Number(error && error.response && error.response.status) || 0;
      if (status === 401 || status === 403) throw new Error("PI_ACCESS_TOKEN_INVALID");
      throw new Error("PI_ACCESS_TOKEN_VERIFY_FAILED");
    }
  }

  async function validateSessionAndPiIdentity(req) {
    const session = await getTestnetSession(req);
    const piUser = await getPiUser(bearer(req));

    const canonicalPiUid = clean(session && session.pi_uid);
    const sandboxPiUid = clean(piUser && piUser.uid);

    if (!canonicalPiUid || !sandboxPiUid) {
      throw new Error("PI_USER_SESSION_MISMATCH");
    }

    // Optional additional binding for newer sessions.
    // Legacy sessions are verified through users mapping below.
    const sessionSandboxPiUid =
      clean(session && session.testnet_pi_uid);

    if (
      sessionSandboxPiUid &&
      sessionSandboxPiUid !== sandboxPiUid
    ) {
      throw new Error("OWNER_SANDBOX_IDENTITY_NOT_LINKED");
    }

    const { data: ownerIdentity, error: identityError } =
      await supabase
        .from("users")
        .select("id,pi_uid,testnet_pi_uid,network")
        .eq("pi_uid", canonicalPiUid)
        .eq("network", NETWORK)
        .maybeSingle();

    if (identityError) {
      console.error(
        "[TESTNET STAKE IDENTITY LOOKUP]",
        clean(identityError.message)
      );

      throw new Error("OWNER_IDENTITY_LOOKUP_FAILED");
    }

    if (
      !ownerIdentity ||
      clean(ownerIdentity.network) !== NETWORK ||
      clean(ownerIdentity.pi_uid) !== canonicalPiUid ||
      clean(ownerIdentity.testnet_pi_uid) !== sandboxPiUid
    ) {
      throw new Error("OWNER_SANDBOX_IDENTITY_NOT_LINKED");
    }

    return { session, piUser };
  }

  function piKeyHeaders(extra = {}) {
    return { Authorization: `Key ${piApiKey}`, ...extra };
  }

  async function getPayment(paymentId) {
    const id = clean(paymentId);
    if (!id) throw new Error("PI_PAYMENT_NOT_FOUND");
    try {
      const response = await axios.get(`${piApiBase}/payments/${encodeURIComponent(id)}`, {
        headers: piKeyHeaders(), timeout: 15000,
      });
      if (!response.data) throw new Error("PI_PAYMENT_NOT_FOUND");
      return response.data;
    } catch (error) {
      if (error && error.message === "PI_PAYMENT_NOT_FOUND") throw error;
      if (Number(error && error.response && error.response.status) === 404) {
        throw new Error("PI_PAYMENT_NOT_FOUND");
      }
      throw new Error("STAKE_PAYMENT_READ_FAILED");
    }
  }

  function paymentId(payment) {
    return clean(payment && (payment.identifier || payment.id));
  }

  function paymentAmount(payment) {
    return numeric(payment && payment.amount);
  }

  function paymentMetadata(payment) {
    return payment && payment.metadata && typeof payment.metadata === "object"
      ? payment.metadata : {};
  }

  function developerApproved(payment) {
    return Boolean(payment && payment.status && (
      payment.status.developer_approved === true ||
      payment.status.developerApproved === true
    ));
  }

  function developerCompleted(payment) {
    return Boolean(payment && payment.status && (
      payment.status.developer_completed === true ||
      payment.status.developerCompleted === true
    ));
  }

  function transactionVerified(payment) {
    return Boolean(payment && payment.status && (
      payment.status.transaction_verified === true ||
      payment.status.transactionVerified === true ||
      (payment.transaction && payment.transaction.verified === true)
    ));
  }

  function paymentTxid(payment) {
    return clean(payment && (
      (payment.transaction && (payment.transaction.txid || payment.transaction.tx_hash)) ||
      payment.txid
    ));
  }

  function validatePaymentBasics(payment, options = {}) {
    if (!payment) throw new Error("PI_PAYMENT_NOT_FOUND");
    const network = clean(payment.network).toLowerCase();
    if (network !== "pi testnet" && network !== "testnet") {
      throw new Error("PI_PAYMENT_NETWORK_INVALID");
    }
    if (clean(payment.direction) !== "user_to_app") {
      throw new Error("PI_PAYMENT_DIRECTION_INVALID");
    }
    if (!options.allowCancelled && payment.status && (payment.status.cancelled === true || payment.status.user_cancelled === true)) {
      throw new Error("PI_PAYMENT_CANCELLED");
    }
    const amount = paymentAmount(payment);
    if (amount === null || amount <= 0) throw new Error("PI_PAYMENT_AMOUNT_INVALID");
  }

  function validatePaymentUser(payment, piUser) {
    if (!clean(payment && payment.user_uid) || clean(payment.user_uid) !== clean(piUser && piUser.uid)) {
      throw new Error("PI_PAYMENT_USER_MISMATCH");
    }
  }

  async function getApprovedProject(projectId, projectCode) {
    const id = clean(projectId);
    const code = clean(projectCode);
    if (!id || !code) throw new Error("PROJECT_ID_AND_CODE_REQUIRED");
    const { data, error } = await supabase
      .from("projects")
      .select("id,project_code,name,network,status,owner_user_id")
      .eq("id", id).eq("project_code", code)
      .eq("network", NETWORK).eq("status", "approved")
      .maybeSingle();
    if (error) throw new Error("PROJECT_NOT_FOUND");
    if (!data) throw new Error("PROJECT_NOT_APPROVED");
    return data;
  }

  async function getTreasury(projectId) {
    const { data, error } = await supabase
      .from("project_treasury")
      .select("project_id,network,treasury_wallet,required_liquidity,verified_liquidity,status")
      .eq("project_id", projectId).eq("network", NETWORK)
      .maybeSingle();
    if (error || !data) throw new Error("PROJECT_TREASURY_NOT_CONFIGURED");
    if (clean(data.status).toLowerCase() !== "active") throw new Error("PROJECT_TREASURY_NOT_ACTIVE");
    if (!clean(data.treasury_wallet) || !clean(piTestnetAppWallet)) {
      throw new Error("PI_PAYMENT_DESTINATION_MISMATCH");
    }
    if (clean(data.treasury_wallet) !== clean(piTestnetAppWallet)) {
      throw new Error("PROJECT_TREASURY_APP_WALLET_MISMATCH");
    }
    return data;
  }

  async function getOwnedProject(projectId, projectCode, session) {
    const id = clean(projectId);
    const code = clean(projectCode);
    if (!id || !code) throw new Error("PROJECT_ID_AND_CODE_REQUIRED");
    const { data: project, error: projectError } = await supabase
      .from("projects")
      .select("id,project_code,name,network,status,owner_user_id")
      .eq("id", id).eq("project_code", code)
      .eq("network", NETWORK).eq("status", "approved")
      .maybeSingle();
    if (projectError) throw new Error("PROJECT_NOT_FOUND");
    if (!project) throw new Error("PROJECT_NOT_APPROVED");
    const { data: owner, error: ownerError } = await supabase
      .from("users")
      .select("id,pi_uid,network")
      .eq("pi_uid", clean(session.pi_uid)).eq("network", NETWORK)
      .maybeSingle();
    if (ownerError || !owner || !project.owner_user_id || owner.id !== project.owner_user_id) {
      throw new Error("PROJECT_OWNER_ACCESS_DENIED");
    }
    return { project, owner };
  }

  async function getIntent(intentId) {
    const id = clean(intentId);
    if (!id) throw new Error("STAKE_INTENT_ID_REQUIRED");
    const { data, error } = await supabase
      .from("testnet_stake_intents")
      .select("*")
      .eq("id", id).eq("network", NETWORK)
      .maybeSingle();
    if (error) throw new Error("STAKE_INTENT_NOT_FOUND");
    if (!data) throw new Error("STAKE_INTENT_NOT_FOUND");
    return data;
  }

  async function validatePaymentContext(payment, session, piUser, expectedIntentId) {
    validatePaymentBasics(payment);
    validatePaymentUser(payment, piUser);
    
    const metadata = paymentMetadata(payment);
    if (clean(metadata.network).toLowerCase() !== NETWORK || clean(metadata.action) !== "stake") {
      throw new Error("PI_PAYMENT_DIRECTION_INVALID");
    }
    const metadataIntentId = clean(metadata.stake_intent_id);
    if (!metadataIntentId || (expectedIntentId && metadataIntentId !== clean(expectedIntentId))) {
      throw new Error("STAKE_INTENT_MISMATCH");
    }

    const intent = await getIntent(metadataIntentId);
        // A payment must never be processed against an unarmed or stale intent.
    // The /arm endpoint is the only route that moves a created intent into
    // pending_payment and records payment_started on the server.
    if (intent.status === "created") {
      throw new Error("STAKE_INTENT_PAYMENT_NOT_ARMED");
    }
    if (intent.status !== "pending_payment") {
      throw new Error("STAKE_INTENT_NOT_PENDING");
    }

    const intentMetadata =
      intent.metadata && typeof intent.metadata === "object"
        ? intent.metadata
        : {};

    if (intentMetadata.payment_started !== true) {
      throw new Error("STAKE_INTENT_PAYMENT_NOT_ARMED");
    }

    const id = paymentId(payment);
    const amount = paymentAmount(payment);
    const duration = Number(metadata.duration_days);

    if (
      clean(intent.pi_uid) !== clean(session && session.pi_uid) ||
      clean(intent.project_id) !== clean(metadata.project_id) ||
      clean(intent.project_code) !== clean(metadata.project_code) ||
      Number(intent.duration_days) !== duration ||
      Math.abs(Number(intent.amount) - amount) > 0.0000001
    ) {
      throw new Error("STAKE_INTENT_MISMATCH");
    }
    if (!id) throw new Error("PI_PAYMENT_NOT_FOUND");
    if (intent.payment_id && clean(intent.payment_id) !== id) {
      throw new Error("STAKE_INTENT_ALREADY_BOUND_TO_PAYMENT");
    }
    if (intent.status !== "pending_payment" && intent.status !== "created") {
      throw new Error("STAKE_INTENT_NOT_PENDING");
    }

    const project = await getApprovedProject(intent.project_id, intent.project_code);
    const treasury = await getTreasury(project.id);
    if (clean(payment.to_address) !== clean(piTestnetAppWallet) ||
        clean(payment.to_address) !== clean(treasury.treasury_wallet)) {
      throw new Error("PI_PAYMENT_DESTINATION_MISMATCH");
    }
    return { intent, project, treasury };
  }

  async function approvePiPayment(id) {
    try {
      await axios.post(`${piApiBase}/payments/${encodeURIComponent(id)}/approve`, {}, {
        headers: piKeyHeaders({ "Content-Type": "application/json" }), timeout: 15000,
      });
    } catch (error) {
      const latest = await getPayment(id).catch(() => null);
      if (!developerApproved(latest)) {
        const wrapped = new Error("PI_APPROVE_FAILED");
        wrapped.status = 502;
        throw wrapped;
      }
    }
    const latest = await getPayment(id);
    if (!developerApproved(latest)) throw new Error("PI_APPROVE_FAILED");
    return latest;
  }

  async function completeAndVerifyPiPayment(id, txid, paymentBefore) {
    if (!developerApproved(paymentBefore)) throw new Error("PI_PAYMENT_NOT_APPROVED");
    if (!clean(txid)) throw new Error("PI_PAYMENT_TXID_MISMATCH");

    const existingTxid = paymentTxid(paymentBefore);
    if (developerCompleted(paymentBefore) && existingTxid && existingTxid !== clean(txid)) {
      throw new Error("PI_PAYMENT_TXID_MISMATCH");
    }

    if (!developerCompleted(paymentBefore)) {
      try {
        await axios.post(`${piApiBase}/payments/${encodeURIComponent(id)}/complete`, { txid }, {
          headers: piKeyHeaders({ "Content-Type": "application/json" }), timeout: 15000,
        });
      } catch (error) {
        const latest = await getPayment(id).catch(() => null);
        if (!(developerCompleted(latest) && transactionVerified(latest) && paymentTxid(latest) === clean(txid))) {
          const wrapped = new Error("PI_COMPLETE_FAILED");
          wrapped.status = 502;
          throw wrapped;
        }
      }
    }

    const latest = await getPayment(id);
    if (!developerCompleted(latest)) throw new Error("PI_PAYMENT_NOT_COMPLETED");
    if (!transactionVerified(latest)) throw new Error("PI_PAYMENT_NOT_VERIFIED");
    if (!paymentTxid(latest) || paymentTxid(latest) !== clean(txid)) {
      throw new Error("PI_PAYMENT_TXID_MISMATCH");
    }
    return latest;
  }

    async function writeVerifiedPayment(payment, context, piUser, txid) {
    const intent = context && context.intent;
    const treasury = context && context.treasury;

    const id = paymentId(payment);
    const verifiedTxid = clean(txid);
    const recipientWallet = clean(treasury && treasury.treasury_wallet);
    const testnetPiUid = clean(piUser && piUser.uid);
    const payerPiUid = clean(intent && intent.pi_uid);
    const amount = Number(intent && intent.amount);

    if (
      !intent ||
      !id ||
      !verifiedTxid ||
      !recipientWallet ||
      !testnetPiUid ||
      !payerPiUid ||
      !Number.isFinite(amount) ||
      amount <= 0 ||
      !clean(intent.project_id) ||
      !clean(intent.project_code) ||
      !clean(intent.id) ||
      !clean(intent.duration_days)
    ) {
      throw new Error("STAKE_PAYMENT_EVIDENCE_CONFLICT");
    }

    const expectedMetadata = {
      network: NETWORK,
      action: "stake",
      project_id: clean(intent.project_id),
      project_code: clean(intent.project_code),
      duration_days: clean(intent.duration_days),
      stake_intent_id: clean(intent.id),
      testnet_pi_uid: testnetPiUid,
      txid: verifiedTxid,
    };

    const now = new Date().toISOString();

    const payload = {
      payment_id: id,
      project_id: intent.project_id,
      project_code: intent.project_code,
      payer_pi_uid: payerPiUid,
      amount,
      recipient_wallet: recipientWallet,
      network: NETWORK,
      action: "stake",
      pi_status: "completed",
      verification_status: "verified",
      txid: verifiedTxid,
      verified_at: now,
      verification_reference: verifiedTxid,
      metadata: {
        ...expectedMetadata,
        username: clean(piUser && piUser.username) || null,
      },
      updated_at: now,
    };

    const metadataOf = (row) => {
      return row &&
        row.metadata &&
        typeof row.metadata === "object" &&
        !Array.isArray(row.metadata)
        ? row.metadata
        : {};
    };

    const validatePaymentRecordIdentity = (row) => {
      const storedAmount = Number(row && row.amount);

      if (
        !row ||
        clean(row.payment_id) !== id ||
        clean(row.project_id) !== clean(intent.project_id) ||
        clean(row.project_code) !== clean(intent.project_code) ||
        clean(row.payer_pi_uid) !== payerPiUid ||
        !Number.isFinite(storedAmount) ||
        Math.abs(storedAmount - amount) > 0.0000001 ||
        clean(row.action) !== "stake" ||
        clean(row.network) !== NETWORK
      ) {
        throw new Error("STAKE_PAYMENT_RECORD_MISMATCH");
      }
    };

    const validateCompatiblePaymentEvidence = (row) => {
      const existingMetadata = metadataOf(row);

      const evidenceFields = [
        [row.txid, verifiedTxid],
        [row.recipient_wallet, recipientWallet],
        [row.verification_reference, verifiedTxid],
      ];

      for (const [storedValue, expectedValue] of evidenceFields) {
        if (
          storedValue !== null &&
          typeof storedValue !== "undefined" &&
          clean(storedValue) !== "" &&
          clean(storedValue) !== expectedValue
        ) {
          throw new Error("STAKE_PAYMENT_EVIDENCE_CONFLICT");
        }
      }

      for (const [key, expectedValue] of Object.entries(expectedMetadata)) {
        const storedValue = clean(existingMetadata[key]);

        if (
          storedValue &&
          storedValue !== clean(expectedValue)
        ) {
          throw new Error("STAKE_PAYMENT_EVIDENCE_CONFLICT");
        }
      }
    };

    const validateVerifiedPaymentRecord = (row) => {
      validatePaymentRecordIdentity(row);
      validateCompatiblePaymentEvidence(row);

      const storedMetadata = metadataOf(row);

      const metadataComplete = Object.entries(expectedMetadata).every(
        ([key, expectedValue]) =>
          clean(storedMetadata[key]) === clean(expectedValue)
      );

      if (
        clean(row.verification_status) !== "verified" ||
        clean(row.pi_status) !== "completed" ||
        clean(row.txid) !== verifiedTxid ||
        !row.verified_at ||
        clean(row.verification_reference) !== verifiedTxid ||
        clean(row.recipient_wallet) !== recipientWallet ||
        !metadataComplete
      ) {
        throw new Error("STAKE_PAYMENT_EVIDENCE_CONFLICT");
      }

      return row;
    };

    const readExistingPayment = async () => {
      return await supabase
        .from("testnet_stake_payments")
        .select("*")
        .eq("payment_id", id)
        .eq("network", NETWORK)
        .maybeSingle();
    };

    const existingResult = await readExistingPayment();

    if (existingResult.error) {
      throw new Error("STAKE_PAYMENT_READ_FAILED");
    }

    const existing = existingResult.data;

    if (existing) {
      validatePaymentRecordIdentity(existing);
      validateCompatiblePaymentEvidence(existing);

      // An already-verified record is immutable in this recovery path.
      // Validate it and return it without overwriting its historical evidence.
      if (existing.verification_status === "verified") {
        validateVerifiedPaymentRecord(existing);
        return existing;
      }

      // Preserve additional metadata already attached to the incomplete row.
      const updatePayload = {
        ...payload,
        metadata: {
          ...metadataOf(existing),
          ...payload.metadata,
        },
      };

      // Prevent a stale recovery request from overwriting evidence written
      // by another concurrent request.
      let updateQuery = supabase
        .from("testnet_stake_payments")
        .update(updatePayload)
        .eq("id", existing.id)
        .eq("network", NETWORK)
        .or("verification_status.is.null,verification_status.neq.verified");

      if (
        existing.txid === null ||
        typeof existing.txid === "undefined"
      ) {
        updateQuery = updateQuery.is("txid", null);
      } else {
        updateQuery = updateQuery.eq("txid", existing.txid);
      }

      if (
        existing.recipient_wallet === null ||
        typeof existing.recipient_wallet === "undefined"
      ) {
        updateQuery = updateQuery.is("recipient_wallet", null);
      } else {
        updateQuery = updateQuery.eq(
          "recipient_wallet",
          existing.recipient_wallet
        );
      }

      if (
        existing.verification_reference === null ||
        typeof existing.verification_reference === "undefined"
      ) {
        updateQuery = updateQuery.is("verification_reference", null);
      } else {
        updateQuery = updateQuery.eq(
          "verification_reference",
          existing.verification_reference
        );
      }

      const updateResult = await updateQuery
        .select("*")
        .maybeSingle();

      if (!updateResult.error && updateResult.data) {
        validateVerifiedPaymentRecord(updateResult.data);
        return updateResult.data;
      }

      // The update may have lost a race to another verified callback.
      // Re-read before deciding whether the recovery failed.
      const latestResult = await readExistingPayment();

      if (latestResult.error) {
        throw new Error("STAKE_PAYMENT_READ_FAILED");
      }

      const latest = latestResult.data;

      if (latest) {
        validatePaymentRecordIdentity(latest);
        validateCompatiblePaymentEvidence(latest);

        if (latest.verification_status === "verified") {
          validateVerifiedPaymentRecord(latest);
          return latest;
        }
      }

      throw new Error("STAKE_PAYMENT_RECORD_WRITE_FAILED");
    }

    // No record exists yet: create the verified evidence record.
    const insertResult = await supabase
      .from("testnet_stake_payments")
      .insert(payload)
      .select("*")
      .maybeSingle();

    if (!insertResult.error && insertResult.data) {
      validateVerifiedPaymentRecord(insertResult.data);
      return insertResult.data;
    }

    // Handle a duplicate callback that raced the first insert.
    const reread = await readExistingPayment();

    if (reread.error || !reread.data) {
      throw new Error("STAKE_PAYMENT_RECORD_WRITE_FAILED");
    }

    validatePaymentRecordIdentity(reread.data);
    validateCompatiblePaymentEvidence(reread.data);

    if (reread.data.verification_status === "verified") {
      validateVerifiedPaymentRecord(reread.data);
      return reread.data;
    }

    throw new Error("STAKE_PAYMENT_RECORD_WRITE_FAILED");
          }
  
  // ============================================================
  // TESTNET ADMIN — GLOBAL STAKING PROJECT STAGES
  // ============================================================
  //
  // GET:
  //   POST /staking/admin/project-stages
  //
  // SET:
  //   POST /staking/admin/project-stages/set
  //
  // Security:
  //   - Testnet only
  //   - Super Admin only
  //   - Server-side admin session validation
  //   - Supabase service-role RPC only
  //   - No direct browser database writes
  //   - Does not activate staking
  // ============================================================

  const TESTNET_STAKING_STAGES = [
    "setup_pre_operation",
    "construction_fit_out",
    "operating_expansion"
  ];

  function requireTestnetStakingSuperAdmin(adminSession) {
    const roles = Array.isArray(adminSession && adminSession.roles)
      ? adminSession.roles
      : [];

    if (!roles.includes("super_admin")) {
      throw new Error("TESTNET_STAKING_STAGE_SUPER_ADMIN_REQUIRED");
    }
  }

  // ------------------------------------------------------------
  // LIST APPROVED TESTNET PROJECTS AND THEIR TREASURY STATUS
  // ------------------------------------------------------------

  router.post("/admin/project-stages", async (req, res) => {
    try {
      const adminSession = await getTestnetAdminSession(req);

      requireTestnetStakingSuperAdmin(adminSession);

      const { data: projectRows, error: projectError } =
        await supabase
          .from("projects")
          .select("id,project_code,name,staking_stage")
          .eq("network", NETWORK)
          .eq("status", "approved")
          .order("project_code", { ascending: true })
          .limit(100);

      if (projectError) {
        console.error(
          "[TESTNET STAGE PROJECT READ]",
          clean(projectError.message)
        );

        throw new Error("STAKING_STAGE_PROJECTS_READ_FAILED");
      }

      const projects = Array.isArray(projectRows)
        ? projectRows
        : [];

      if (projects.length === 0) {
        return res.json({
          success: true,
          network: NETWORK,
          projects: []
        });
      }

      const projectIds = projects
        .map((project) => clean(project.id))
        .filter(Boolean);

      if (projectIds.length === 0) {
        throw new Error("STAKING_STAGE_PROJECTS_READ_FAILED");
      }

      const { data: treasuryRows, error: treasuryError } =
        await supabase
          .from("project_treasury")
          .select(
            "project_id,network,required_liquidity," +
            "verified_liquidity,status"
          )
          .eq("network", NETWORK)
          .in("project_id", projectIds);

      if (treasuryError) {
        console.error(
          "[TESTNET STAGE TREASURY READ]",
          clean(treasuryError.message)
        );

        throw new Error("STAKING_STAGE_TREASURY_READ_FAILED");
      }

      const treasuryByProject = new Map();

      (Array.isArray(treasuryRows) ? treasuryRows : [])
        .forEach((treasury) => {
          treasuryByProject.set(
            clean(treasury.project_id),
            treasury
          );
        });

      const result = projects.map((project) => {
        const treasury = treasuryByProject.get(
          clean(project.id)
        ) || null;

        return {
          id: project.id,
          project_code: project.project_code,
          name: project.name,
          staking_stage: project.staking_stage || null,

          verified_liquidity: treasury
            ? Number(treasury.verified_liquidity || 0)
            : 0,

          required_liquidity: treasury
            ? Number(treasury.required_liquidity || 0)
            : null,

          treasury_status: treasury
            ? clean(treasury.status) || "unknown"
            : "Not configured"
        };
      });

      return res.json({
        success: true,
        network: NETWORK,
        projects: result
      });

    } catch (error) {
      console.error(
        "[TESTNET ADMIN PROJECT STAGES READ]",
        clean(error && error.message)
      );

      return apiError(res, error);
    }
  });


  // ------------------------------------------------------------
  // ASSIGN OR CHANGE A TESTNET PROJECT STAKING STAGE
  // ------------------------------------------------------------

  router.post("/admin/project-stages/set", async (req, res) => {
    try {
      const adminSession = await getTestnetAdminSession(req);

      requireTestnetStakingSuperAdmin(adminSession);

      const projectId = clean(
        req.body && req.body.projectId
      );

      const projectCode = clean(
        req.body && req.body.projectCode
      );

      const stakingStage = clean(
        req.body && req.body.stakingStage
      );

      if (!projectId || !projectCode || !stakingStage) {
        throw new Error(
          "TESTNET_PROJECT_STAGE_FIELDS_REQUIRED"
        );
      }

      if (!TESTNET_STAKING_STAGES.includes(stakingStage)) {
        throw new Error(
          "TESTNET_PROJECT_STAKING_STAGE_INVALID"
        );
      }

      // Revalidate the project from Testnet database.
      // Client-provided project identity is never trusted alone.
      const project = await getApprovedProject(
        projectId,
        projectCode
      );

      // This ID comes from the authenticated server-side
      // Testnet admin session, not from the browser request.
      const adminActorId = clean(
        adminSession.admin_user_id
      );

      if (!adminActorId) {
        throw new Error(
          "TESTNET_ADMIN_ACTOR_ID_REQUIRED"
        );
      }

      // The RPC is SECURITY DEFINER and executable only by
      // service_role. This API uses the server-side service
      // role client. Never expose the service key to the UI.
      const { data: rpcData, error: rpcError } =
        await supabase.rpc(
          "set_testnet_project_staking_stage",
          {
            p_project_id: project.id,
            p_staking_stage: stakingStage,
            p_admin_actor_id: adminActorId
          }
        );

      if (rpcError) {
        const dbMessage = clean(rpcError.message);

        console.error(
          "[TESTNET PROJECT STAGE RPC]",
          dbMessage
        );

        const knownErrors = [
          "TESTNET_PROJECT_STAGE_FIELDS_REQUIRED",
          "TESTNET_PROJECT_STAKING_STAGE_INVALID",
          "TESTNET_APPROVED_PROJECT_REQUIRED",
          "TESTNET_PROJECT_STAGE_CHANGE_BLOCKED_PENDING_STAKE_INTENTS",
          "TESTNET_PROJECT_STAGE_CAP_BELOW_OUTSTANDING_PRINCIPAL",
          "GLOBAL_TESTNET_POLICY_NOT_CONFIGURED",
          "GLOBAL_STAKING_STAGE_POLICY_NOT_CONFIGURED",
          "GLOBAL_STAKING_STAGE_POLICY_INVALID",
          "TESTNET_STAKING_COVERAGE_UNAVAILABLE"
        ];

        const matchedError = knownErrors.find((code) =>
          dbMessage.includes(code)
        );

        throw new Error(
          matchedError || "STAKING_STAGE_UPDATE_FAILED"
        );
      }

      const result = Array.isArray(rpcData)
        ? rpcData[0]
        : rpcData;

      if (!result || result.success !== true) {
        throw new Error("STAKING_STAGE_UPDATE_FAILED");
      }

      return res.json({
        success: true,
        network: NETWORK,

        changed: result.changed === true,

        project: {
          id: project.id,
          project_code: project.project_code,
          name: project.name
        },

        staking_stage: result.staking_stage || stakingStage
      });

    } catch (error) {
      console.error(
        "[TESTNET ADMIN PROJECT STAGE UPDATE]",
        clean(error && error.message)
      );

      return apiError(res, error);
    }
  });

  /*
 * TESTNET ADMIN STAKING POLICY
 *
 * Provisioning creates a pending policy only.
 * It never enables staking or approves risk limits.
 */

// List approved Testnet projects for Universal Risk Controls.
// This endpoint deliberately does not read projects.staking_stage.
router.post("/admin/risk-projects", async (req, res) => {
  try {
    const adminSession = await getTestnetAdminSession(req);

    const roles = Array.isArray(adminSession && adminSession.roles)
      ? adminSession.roles
      : [];

    if (!roles.includes("super_admin")) {
      throw new Error("STAKING_POLICY_SUPER_ADMIN_REQUIRED");
    }

    const { data: projectRows, error: projectError } =
      await supabase
        .from("projects")
        .select("id,project_code,name")
        .eq("network", NETWORK)
        .eq("status", "approved")
        .order("project_code", { ascending: true })
        .limit(100);

    if (projectError) {
      console.error(
        "[TESTNET RISK PROJECTS READ]",
        clean(projectError.message)
      );

      throw new Error("TESTNET_RISK_PROJECTS_READ_FAILED");
    }

    const projects = Array.isArray(projectRows)
      ? projectRows
      : [];

    if (projects.length === 0) {
      return res.json({
        success: true,
        network: NETWORK,
        projects: []
      });
    }

    const projectIds = projects
      .map((project) => clean(project.id))
      .filter(Boolean);

    if (projectIds.length === 0) {
      throw new Error("TESTNET_RISK_PROJECTS_READ_FAILED");
    }

    const { data: treasuryRows, error: treasuryError } =
      await supabase
        .from("project_treasury")
        .select(
          "project_id,network,required_liquidity," +
          "verified_liquidity,status"
        )
        .eq("network", NETWORK)
        .in("project_id", projectIds);

    if (treasuryError) {
      console.error(
        "[TESTNET RISK TREASURY READ]",
        clean(treasuryError.message)
      );

      throw new Error("TESTNET_RISK_TREASURY_READ_FAILED");
    }

    const treasuryByProject = new Map();

    (Array.isArray(treasuryRows) ? treasuryRows : [])
      .forEach((treasury) => {
        treasuryByProject.set(
          clean(treasury.project_id),
          treasury
        );
      });

    const result = projects.map((project) => {
      const treasury = treasuryByProject.get(
        clean(project.id)
      ) || null;

      return {
        id: project.id,
        project_code: project.project_code,
        name: project.name,

        verified_liquidity: treasury
          ? Number(treasury.verified_liquidity || 0)
          : 0,

        required_liquidity: treasury
          ? Number(treasury.required_liquidity || 0)
          : null,

        treasury_status: treasury
          ? clean(treasury.status) || "unknown"
          : "Not configured"
      };
    });

    return res.json({
      success: true,
      network: NETWORK,
      projects: result
    });

  } catch (error) {
    console.error(
      "[TESTNET ADMIN RISK PROJECTS READ]",
      clean(error && error.message)
    );

    return apiError(res, error);
  }
});

// Read the current Testnet policy.
router.post("/admin/policy", async (req, res) => {
  try {
    const adminSession = await getTestnetAdminSession(req);

    const project = await getApprovedProject(
      req.body && req.body.projectId,
      req.body && req.body.projectCode
    );

    assertAdminProjectScope(adminSession, project);

    const { data, error } = await supabase
      .from("project_staking_risk_controls")
      .select(
        "id,project_id,project_code,network,staking_enabled," +
        "approval_status,minimum_liquidity,capital_reserve_percent," +
        "maximum_deployment_percent,max_reward_rate," +
        "max_active_principal,reward_reserve_coverage_percent," +
        "created_at,updated_at"
      )
      .eq("project_id", project.id)
      .eq("network", NETWORK)
      .maybeSingle();

        if (error) {
      throw new Error("STAKING_POLICY_READ_FAILED");
    }

    const { data: globalPolicy, error: globalPolicyError } = await supabase
      .from("testnet_global_treasury_policy")
      .select("staking_policy_active")
      .eq("singleton_id", 1)
      .eq("network", NETWORK)
      .maybeSingle();

    if (globalPolicyError || !globalPolicy) {
      throw new Error("STAKING_POLICY_READ_FAILED");
    }

    return res.json({
      success: true,
      network: NETWORK,
      project: {
        id: project.id,
        project_code: project.project_code,
        name: project.name
      },
            policy: data || null,
      global_staking_policy_active: globalPolicy.staking_policy_active === true,
      provisioning_required: !data,
      can_provision:
        (adminSession.roles || []).includes("super_admin") &&
        !data
    });
  } catch (error) {
    console.error(
      "[TESTNET STAKING ADMIN POLICY READ]",
      clean(error && error.message)
    );

    return apiError(res, error);
  }
});

// Create a disabled, pending Testnet policy.

router.post("/admin/policy/provision", async (req, res) => {
  try {
    const adminSession = await getTestnetAdminSession(req);

    if (!(adminSession.roles || []).includes("super_admin")) {
      throw new Error("STAKING_POLICY_SUPER_ADMIN_REQUIRED");
    }

    const project = await getApprovedProject(
      req.body && req.body.projectId,
      req.body && req.body.projectCode
    );

    const { data, error } = await supabase.rpc(
      "provision_testnet_project_staking_risk_control",
      {
        p_project_id: project.id,
        p_admin_session_id: adminSession.id
      }
    );

    if (error || !data || !data.id) {
      const message = clean(error && error.message);

      console.error("[TESTNET STAKING POLICY PROVISION RPC]", message);

      if (message.includes("STAKING_POLICY_ALREADY_EXISTS"))
        throw new Error("STAKING_POLICY_ALREADY_EXISTS");

            if (message.includes("GLOBAL_UNIVERSAL_RISK_POLICY_NOT_CONFIGURED"))
        throw new Error("GLOBAL_UNIVERSAL_RISK_POLICY_NOT_CONFIGURED");
      if (message.includes("GLOBAL_UNIVERSAL_RISK_POLICY_INVALID"))
        throw new Error("GLOBAL_UNIVERSAL_RISK_POLICY_INVALID");
      if (message.includes("GLOBAL_UNIVERSAL_RISK_POLICY_MUST_MATCH_APPROVED_LIMITS"))
        throw new Error("GLOBAL_UNIVERSAL_RISK_POLICY_MUST_MATCH_APPROVED_LIMITS");

      if (message.includes("TESTNET_STAKING_SUPER_ADMIN_REQUIRED"))
        throw new Error("STAKING_POLICY_SUPER_ADMIN_REQUIRED");

      if (message.includes("PROJECT_TREASURY_OR_TARGET_NOT_CONFIGURED"))
        throw new Error("PROJECT_TREASURY_NOT_CONFIGURED");

      throw new Error("STAKING_POLICY_PROVISION_FAILED");
    }

    return res.status(201).json({
      success: true,
      network: NETWORK,
      project: {
        id: project.id,
        project_code: project.project_code,
        name: project.name
      },
      policy: data,
      requires_manual_review: true,
      staking_enabled: false
    });

  } catch (error) {
    console.error(
      "[TESTNET STAKING POLICY PROVISION]",
      clean(error && error.message)
    );

    return apiError(res, error);
  }
});

// Super Admin review is separate from provisioning.
// Approval never enables staking.
router.post("/admin/policy/review", async (req, res) => {
  try {
    const adminSession = await getTestnetAdminSession(req);

    if (!(adminSession.roles || []).includes("super_admin")) {
      throw new Error("STAKING_POLICY_SUPER_ADMIN_REQUIRED");
    }

    const project = await getApprovedProject(
      req.body && req.body.projectId,
      req.body && req.body.projectCode
    );

    const decision = clean(
      req.body && req.body.decision
    ).toLowerCase();

    if (!["approved", "rejected", "suspended"].includes(decision)) {
      throw new Error("STAKING_POLICY_REVIEW_DECISION_INVALID");
    }

    const { data, error } = await supabase.rpc(
      "review_testnet_project_staking_risk_control",
      {
        p_project_id: project.id,
        p_admin_session_id: adminSession.id,
        p_decision: decision
      }
    );

    if (error || !data || !data.id) {
      const message = clean(error && error.message);

      console.error("[TESTNET STAKING POLICY REVIEW RPC]", message);

      if (message.includes("STAKING_POLICY_NOT_PROVISIONED"))
        throw new Error("STAKING_POLICY_NOT_PROVISIONED");

      if (message.includes("STAKING_POLICY_NOT_PENDING_REVIEW"))
        throw new Error("STAKING_POLICY_NOT_PENDING_REVIEW");

      if (message.includes("TESTNET_RISK_CONTROLS_STALE_OR_POLICY_MISMATCH"))
        throw new Error("STAKING_POLICY_REVIEW_STALE");

      if (message.includes("TESTNET_STAKING_SUPER_ADMIN_REQUIRED"))
        throw new Error("STAKING_POLICY_SUPER_ADMIN_REQUIRED");

      throw new Error("STAKING_POLICY_REVIEW_FAILED");
    }

    return res.json({
      success: true,
      network: NETWORK,
      project: {
        id: project.id,
        project_code: project.project_code,
        name: project.name
      },
      policy: data,
      staking_enabled: false,
      requires_separate_staking_enablement: decision === "approved"
    });

  } catch (error) {
    console.error(
      "[TESTNET STAKING POLICY REVIEW]",
      clean(error && error.message)
    );

    return apiError(res, error);
  }
});

    // Project-level enablement is separate from global activation.
  // This endpoint never changes the global staking policy.
  router.post("/admin/policy/enablement", async (req, res) => {
    try {
      const adminSession = await getTestnetAdminSession(req);

      if (!(adminSession.roles || []).includes("super_admin")) {
        throw new Error("TESTNET_STAKING_ENABLEMENT_ADMIN_REQUIRED");
      }

      const projectId = clean(req.body && req.body.projectId);
      const projectCode = clean(req.body && req.body.projectCode);
      const enabled = req.body && req.body.enabled;
      const reason = clean(req.body && req.body.reason);

      if (!projectId || !projectCode || typeof enabled !== "boolean") {
        throw new Error("TESTNET_STAKING_ENABLEMENT_FIELDS_REQUIRED");
      }

      if (reason.length < 10 || reason.length > 500) {
        throw new Error("TESTNET_STAKING_ENABLEMENT_REASON_REQUIRED");
      }

      const { data: project, error: projectError } = await supabase
        .from("projects")
        .select("id,project_code,name,network,status")
        .eq("id", projectId)
        .eq("project_code", projectCode)
        .eq("network", NETWORK)
        .maybeSingle();

      if (projectError || !project) {
        throw new Error("TESTNET_STAKING_ENABLEMENT_PROJECT_NOT_FOUND");
      }

      const { data: globalPolicy, error: globalPolicyError } = await supabase
        .from("testnet_global_treasury_policy")
        .select("active,staking_policy_active")
        .eq("singleton_id", 1)
        .eq("network", NETWORK)
        .maybeSingle();

      if (globalPolicyError || !globalPolicy) {
        throw new Error("STAKING_POLICY_READ_FAILED");
      }

      const { data, error } = await supabase.rpc(
        "set_testnet_project_staking_enabled",
        {
          p_project_id: project.id,
          p_admin_session_id: adminSession.id,
          p_enabled: enabled,
          p_reason: reason
        }
      );

      if (error || !data) {
        const message = clean(error && error.message);

        const known = [
          "TESTNET_STAKING_ENABLEMENT_FIELDS_REQUIRED",
          "TESTNET_STAKING_ENABLEMENT_REASON_REQUIRED",
          "TESTNET_STAKING_ENABLEMENT_ADMIN_REQUIRED",
          "TESTNET_STAKING_ENABLEMENT_PROJECT_NOT_FOUND",
          "TESTNET_STAKING_ENABLEMENT_PROJECT_NOT_APPROVED",
          "TESTNET_STAKING_ENABLEMENT_MAINNET_APPROVAL_REQUIRED",
          "TESTNET_STAKING_ENABLEMENT_RISK_CONTROLS_NOT_APPROVED",
          "TESTNET_STAKING_ENABLEMENT_POLICY_NOT_CONFIGURED",
          "TESTNET_STAKING_ENABLEMENT_LIMITS_INVALID",
          "TESTNET_STAKING_ENABLEMENT_TREASURY_NOT_READY",
          "TESTNET_STAKING_ENABLEMENT_OFFERS_NOT_READY",
          "TESTNET_STAKING_ENABLEMENT_COVERAGE_NOT_READY",
          "TESTNET_STAKING_ENABLEMENT_PENDING_INTENTS",
          "TESTNET_STAKING_ENABLEMENT_GUARD_REJECTED"
        ];

        const mapped = known.find((code) => message.includes(code));

        console.error("[TESTNET PROJECT STAKING ENABLEMENT RPC]", message);

        throw new Error(
          mapped || "TESTNET_STAKING_ENABLEMENT_FAILED"
        );
      }

      return res.json({
        success: true,
        network: NETWORK,

        project: {
          id: project.id,
          project_code: project.project_code,
          name: project.name
        },

        staking_enabled: data.staking_enabled === true,
        approval_status: data.approval_status,

        global_treasury_active: globalPolicy.active === true,
        global_staking_policy_active:
          globalPolicy.staking_policy_active === true,

        global_activation_still_required:
          globalPolicy.staking_policy_active !== true
      });

    } catch (error) {
      console.error(
        "[TESTNET PROJECT STAKING ENABLEMENT]",
        clean(error && error.message)
      );

      return apiError(res, error);
    }
  });
  
  // Read-only project offer check. Client-provided identity is only a lookup;
  // all authorization and policy reads are revalidated by the database RPC.
  router.post("/offers", async (req, res) => {
    try {
      await getTestnetSession(req);

      const project = await getApprovedProject(
        req.body && req.body.projectId,
        req.body && req.body.projectCode
      );

      const treasury = await getTreasury(project.id);

      const [
        termsResult,
        coverageResult,
        globalPolicyResult
      ] = await Promise.all([
        supabase
          .from("project_staking_terms")
          .select("duration_days,min_stake,reward_rate,active")
          .eq("project_code", project.project_code)
          .eq("network", NETWORK)
          .eq("active", true)
          .order("duration_days", { ascending: true }),

        supabase.rpc("get_testnet_staking_coverage", {
          p_project_id: project.id
        }),

        supabase
          .from("testnet_global_treasury_policy")
          .select(
            "active,staking_policy_active,minimum_project_liquidity,treasury_wallet," +
            "staking_minimum_stake_amount,staking_reward_reserve_coverage_percent," +
            "staking_universal_risk_policy,allowed_duration_days," +
            "staking_reward_rates_by_duration"
          )
          .eq("singleton_id", 1)
          .eq("network", NETWORK)
          .maybeSingle()
      ]);

      if (
        termsResult.error ||
        coverageResult.error ||
        globalPolicyResult.error
      ) {
        throw new Error("STAKING_OFFERS_READ_FAILED");
      }

      const globalPolicy = globalPolicyResult.data;
      const coverage = Array.isArray(coverageResult.data)
        ? coverageResult.data[0] || null
        : coverageResult.data || null;

      if (!globalPolicy) {
        throw new Error("STAKING_OFFERS_READ_FAILED");
      }

      const numberOrNull = (value) => {
        if (value === null || value === undefined || value === "") {
          return null;
        }
        const parsed = Number(value);
        return Number.isFinite(parsed) ? parsed : null;
      };

      const riskPolicy =
        globalPolicy.staking_universal_risk_policy &&
        typeof globalPolicy.staking_universal_risk_policy === "object" &&
        !Array.isArray(globalPolicy.staking_universal_risk_policy)
          ? globalPolicy.staking_universal_risk_policy
          : null;

      const capitalReservePercent = numberOrNull(
        riskPolicy && riskPolicy.capital_reserve_percent
      );
      const maximumDeploymentPercent = numberOrNull(
        riskPolicy && riskPolicy.maximum_deployment_percent
      );
      const maxActivePrincipal = numberOrNull(
        riskPolicy && riskPolicy.max_active_principal
      );

      const minimumProjectLiquidity = numberOrNull(
        globalPolicy.minimum_project_liquidity
      );
      const minimumStake = numberOrNull(
        globalPolicy.staking_minimum_stake_amount
      );
      const rewardCoveragePercent = numberOrNull(
        globalPolicy.staking_reward_reserve_coverage_percent
      );

      const rewardCaps =
        globalPolicy.staking_reward_rates_by_duration &&
        typeof globalPolicy.staking_reward_rates_by_duration === "object" &&
        !Array.isArray(globalPolicy.staking_reward_rates_by_duration)
          ? globalPolicy.staking_reward_rates_by_duration
          : {};

      const allowedDurations = Array.isArray(globalPolicy.allowed_duration_days)
        ? globalPolicy.allowed_duration_days
            .map(Number)
            .filter((days) => Number.isInteger(days) && days > 0)
        : [];

      const universalRiskReady =
        capitalReservePercent !== null &&
        capitalReservePercent >= 0 &&
        capitalReservePercent <= 100 &&
        maximumDeploymentPercent !== null &&
        maximumDeploymentPercent >= 0 &&
        maximumDeploymentPercent <= 100 &&
        capitalReservePercent + maximumDeploymentPercent <= 100 &&
        minimumProjectLiquidity !== null &&
        minimumProjectLiquidity > 0 &&
        minimumStake !== null &&
        minimumStake > 0 &&
        rewardCoveragePercent !== null &&
        rewardCoveragePercent >= 100;

      const rewardCapsReady =
        allowedDurations.length > 0 &&
        allowedDurations.every((days) => {
          const cap = numberOrNull(rewardCaps[String(days)]);
          return cap !== null && cap > 0 && cap <= 1;
        });

      const treasuryReady =
        clean(treasury.status).toLowerCase() === "active" &&
        numberOrNull(treasury.verified_liquidity) !== null &&
        numberOrNull(treasury.required_liquidity) !== null &&
        clean(treasury.treasury_wallet) === clean(globalPolicy.treasury_wallet) &&
        clean(globalPolicy.treasury_wallet) === clean(piTestnetAppWallet) &&
        numberOrNull(treasury.required_liquidity) >= minimumProjectLiquidity &&
        numberOrNull(treasury.verified_liquidity) >=
          numberOrNull(treasury.required_liquidity);

      const coverageReady =
        !!coverage &&
        coverage.staking_eligible === true;

      const terms = (termsResult.data || []).map((term) => {
        const durationDays = Number(term.duration_days);
        const minStake = numberOrNull(term.min_stake);
        const rewardRate = numberOrNull(term.reward_rate);
        const durationAllowed = allowedDurations.includes(durationDays);
        const durationRewardCap = numberOrNull(
          rewardCaps[String(durationDays)]
        );

        const termValid =
          durationAllowed &&
          minStake !== null &&
          minStake >= minimumStake &&
          rewardRate !== null &&
          rewardRate > 0 &&
          durationRewardCap !== null &&
          durationRewardCap > 0 &&
          durationRewardCap <= 1 &&
          rewardRate <= durationRewardCap;

        return {
          duration_days: durationDays,
          min_stake: minStake,
          reward_rate: rewardRate,
          reward_percent:
            rewardRate === null ? null : rewardRate * 100,
          available: termValid
        };
      });

      const hasEligibleOffer = terms.some((term) => term.available === true);

      /*
       * Keep this read model aligned with the live database functions:
       * active offer + global Testnet policy + verified Treasury target +
       * get_testnet_staking_coverage() are the investor admission gates.
       *
       * max_active_principal and maximum_deployment_percent are not an
       * additional total-principal admission ceiling here. The DB intent
       * guard calculates each proposed obligation and checks that all
       * existing and new liabilities remain fully asset-backed.
       */
      const globalStakingEnabled =
        globalPolicy.active === true &&
        globalPolicy.staking_policy_active === true;

      const canStake =
        globalStakingEnabled &&
        universalRiskReady &&
        rewardCapsReady &&
        treasuryReady &&
        coverageReady &&
        hasEligibleOffer;

      const reason = canStake
        ? null
        : !globalPolicy.active
          ? "GLOBAL_TREASURY_POLICY_INACTIVE"
          : !globalPolicy.staking_policy_active
            ? "GLOBAL_STAKING_POLICY_INACTIVE"
            : !universalRiskReady
              ? "GLOBAL_UNIVERSAL_RISK_POLICY_NOT_CONFIGURED"
              : !rewardCapsReady
                ? "GLOBAL_STAKING_REWARD_LIMIT_INVALID"
                : !treasuryReady
                  ? "PROJECT_LIQUIDITY_REQUIREMENT_NOT_MET"
                  : !coverageReady
                    ? "STAKING_LIQUIDITY_COVERAGE_NOT_ELIGIBLE"
                    : "STAKING_OFFER_NOT_CONFIGURED";

      return res.json({
        success: true,
        network: NETWORK,
        project: {
          id: project.id,
          project_code: project.project_code,
          name: project.name
        },
        can_stake: canStake,
        reason,
        terms: terms.map((term) => ({
          ...term,
          available: canStake && term.available
        })),
        coverage: coverage
          ? {
              verified_liquidity_contributed:
                Number(coverage.verified_liquidity_contributed || 0),
              liquidity_buffer:
                Number(coverage.liquidity_buffer || 0),
              capital_reserve_balance:
                Number(coverage.capital_reserve_balance || 0),
              project_operating_balance:
                Number(coverage.project_operating_balance || 0),
              reward_reserve_balance:
                Number(coverage.reward_reserve_balance || 0),
              total_tracked_assets:
                Number(coverage.total_tracked_assets || 0),
              outstanding_principal:
                Number(coverage.outstanding_principal || 0),
              outstanding_rewards:
                Number(coverage.outstanding_rewards || 0),
              total_liability:
                Number(coverage.total_liability || 0),
              coverage_ratio:
                coverage.coverage_ratio == null
                  ? null
                  : Number(coverage.coverage_ratio),
              staking_eligible:
                coverage.staking_eligible === true
            }
          : null
      });

    } catch (error) {
      console.error(
        "[TESTNET STAKING OFFERS]",
        clean(error && error.message)
      );

      return apiError(res, error);
    }
  });

  router.post("/owner/offers", async (req, res) => {
    try {
      const session = await getTestnetSession(req);
      const owned = await getOwnedProject(
        req.body && req.body.projectId,
        req.body && req.body.projectCode,
        session
      );
      const project = owned.project;

      const [
        termsResult,
        treasuryResult,
        globalPolicyResult,
        coverageResult
      ] = await Promise.all([
        supabase
          .from("project_staking_terms")
          .select("duration_days,min_stake,reward_rate,active")
          .eq("project_code", project.project_code)
          .eq("network", NETWORK)
          .order("duration_days", { ascending: true }),

        supabase
          .from("project_treasury")
          .select(
            "project_id,network,treasury_wallet,required_liquidity," +
            "verified_liquidity,status"
          )
          .eq("project_id", project.id)
          .eq("network", NETWORK)
          .maybeSingle(),

        supabase
          .from("testnet_global_treasury_policy")
          .select(
            "active,minimum_project_liquidity,treasury_wallet,allowed_duration_days," +
            "staking_policy_active,staking_minimum_stake_amount," +
            "staking_reward_rates_by_duration,staking_universal_risk_policy," +
            "staking_reward_reserve_coverage_percent"
          )
          .eq("singleton_id", 1)
          .eq("network", NETWORK)
          .maybeSingle(),

        supabase.rpc("get_testnet_staking_coverage", {
          p_project_id: project.id
        })
      ]);

      if (
        termsResult.error ||
        treasuryResult.error ||
        globalPolicyResult.error ||
        coverageResult.error
      ) {
        throw new Error("STAKING_OFFERS_READ_FAILED");
      }

      const treasury = treasuryResult.data || null;
      const globalPolicy = globalPolicyResult.data;
      const coverage = Array.isArray(coverageResult.data)
        ? coverageResult.data[0] || null
        : coverageResult.data || null;

      if (!globalPolicy) {
        throw new Error("STAKING_OFFERS_READ_FAILED");
      }

      const numberOrNull = (value) => {
        if (value === null || value === undefined || value === "") {
          return null;
        }
        const parsed = Number(value);
        return Number.isFinite(parsed) ? parsed : null;
      };

      const minimumProjectLiquidity = numberOrNull(
        globalPolicy.minimum_project_liquidity
      );
      const minimumStake = numberOrNull(
        globalPolicy.staking_minimum_stake_amount
      );
      const rewardCoveragePercent = numberOrNull(
        globalPolicy.staking_reward_reserve_coverage_percent
      );

      const requiredLiquidity = numberOrNull(
        treasury && treasury.required_liquidity
      );
      const verifiedLiquidity = numberOrNull(
        treasury && treasury.verified_liquidity
      );

      const rewardCaps =
        globalPolicy.staking_reward_rates_by_duration &&
        typeof globalPolicy.staking_reward_rates_by_duration === "object" &&
        !Array.isArray(globalPolicy.staking_reward_rates_by_duration)
          ? globalPolicy.staking_reward_rates_by_duration
          : {};

      const universalRiskPolicy =
        globalPolicy.staking_universal_risk_policy &&
        typeof globalPolicy.staking_universal_risk_policy === "object" &&
        !Array.isArray(globalPolicy.staking_universal_risk_policy)
          ? globalPolicy.staking_universal_risk_policy
          : null;

      const capitalReservePercent = numberOrNull(
        universalRiskPolicy && universalRiskPolicy.capital_reserve_percent
      );
      const maximumDeploymentPercent = numberOrNull(
        universalRiskPolicy && universalRiskPolicy.maximum_deployment_percent
      );
      const maxActivePrincipal = numberOrNull(
        universalRiskPolicy && universalRiskPolicy.max_active_principal
      );

      const allowedDurations = Array.isArray(
        globalPolicy.allowed_duration_days
      )
        ? Array.from(new Set(
            globalPolicy.allowed_duration_days
              .map(Number)
              .filter((days) => Number.isInteger(days) && days > 0)
          )).sort((a, b) => a - b)
        : [];

      const rewardCapsReady =
        allowedDurations.length > 0 &&
        allowedDurations.every((days) => {
          const cap = numberOrNull(rewardCaps[String(days)]);
          return cap !== null && cap > 0 && cap <= 1;
        });

      const globalPolicyReady =
        minimumProjectLiquidity !== null &&
        minimumProjectLiquidity > 0 &&
        minimumStake !== null &&
        minimumStake > 0 &&
        rewardCoveragePercent !== null &&
        rewardCoveragePercent >= 100 &&
        capitalReservePercent !== null &&
        capitalReservePercent >= 0 &&
        capitalReservePercent <= 100 &&
        maximumDeploymentPercent !== null &&
        maximumDeploymentPercent >= 0 &&
        maximumDeploymentPercent <= 100 &&
        capitalReservePercent + maximumDeploymentPercent <= 100;

      const treasuryReady =
        !!treasury &&
        clean(treasury.network) === NETWORK &&
        clean(treasury.status).toLowerCase() === "active" &&
        !!clean(treasury.treasury_wallet) &&
        clean(treasury.treasury_wallet) === clean(piTestnetAppWallet) &&
        clean(globalPolicy.treasury_wallet) === clean(treasury.treasury_wallet) &&
        requiredLiquidity !== null &&
        requiredLiquidity >= minimumProjectLiquidity;

      const targetMinimum =
        treasuryReady
          ? Math.max(requiredLiquidity, minimumProjectLiquidity)
          : null;

      const targetMet =
        treasuryReady &&
        verifiedLiquidity !== null &&
        targetMinimum !== null &&
        verifiedLiquidity >= targetMinimum;

      /*
       * The live update_testnet_project_staking_offer() RPC authorizes the
       * actual bound Testnet project owner and validates only the global
       * duration/reward policy and active Treasury configuration.
       *
       * A local project_staking_risk_controls row or its approval_status
       * is intentionally not used as a second owner-offer admission gate.
       * Offers can be configured during the global pause; investors remain
       * blocked until global policy, liquidity and coverage checks pass.
       */
      // The owner-offer RPC requires the global minimums, an allowed
      // duration/reward cap and a configured active Treasury. It does not
      // require a reviewed local risk-control row or the global staking
      // switch to be ON; owners can prepare offers during a global pause.
      const canConfigure =
        minimumProjectLiquidity !== null &&
        minimumProjectLiquidity > 0 &&
        minimumStake !== null &&
        minimumStake > 0 &&
        rewardCapsReady &&
        treasuryReady;

      const existingTerms = new Map(
        (termsResult.data || []).map((term) => [
          Number(term.duration_days),
          term
        ])
      );

      const terms = allowedDurations.map((durationDays) => {
        const saved = existingTerms.get(durationDays) || null;
        const globalDurationCap = numberOrNull(
          rewardCaps[String(durationDays)]
        );
        const savedRewardRate = saved
          ? numberOrNull(saved.reward_rate)
          : null;

        const savedActive =
          !!saved &&
          saved.active === true &&
          savedRewardRate !== null &&
          savedRewardRate > 0 &&
          savedRewardRate <= globalDurationCap;

        return {
          duration_days: durationDays,
          min_stake: minimumStake,
          reward_rate: savedActive ? savedRewardRate : 0,
          reward_percent: savedActive ? savedRewardRate * 100 : 0,
          max_reward_rate: globalDurationCap,
          max_reward_percent:
            globalDurationCap === null ? 0 : globalDurationCap * 100,
          active: savedActive
        };
      });

      const globalStakingEnabled =
        globalPolicy.active === true &&
        globalPolicy.staking_policy_active === true;

      const coverageReady =
        !!coverage &&
        coverage.staking_eligible === true;

      const hasEligibleOffer =
        terms.some((term) => term.active === true);

      const canStake =
        globalPolicyReady &&
        canConfigure &&
        globalStakingEnabled &&
        targetMet &&
        coverageReady &&
        hasEligibleOffer;

      let lockedReason = null;

      if (!globalPolicyReady) {
        lockedReason = "GLOBAL_UNIVERSAL_RISK_POLICY_NOT_CONFIGURED";
      } else if (!treasuryReady) {
        lockedReason = "PROJECT_TREASURY_OR_TARGET_NOT_CONFIGURED";
      } else if (!rewardCapsReady) {
        lockedReason = "GLOBAL_STAKING_REWARD_LIMIT_INVALID";
      } else if (globalPolicy.active !== true) {
        lockedReason = "GLOBAL_TREASURY_POLICY_INACTIVE";
      } else if (globalPolicy.staking_policy_active !== true) {
        lockedReason = "GLOBAL_STAKING_POLICY_INACTIVE";
      } else if (!targetMet) {
        lockedReason = "PROJECT_LIQUIDITY_REQUIREMENT_NOT_MET";
      } else if (!coverageReady) {
        lockedReason = "LIQUIDITY_COVERAGE_NOT_READY";
      } else if (!hasEligibleOffer) {
        lockedReason = "STAKING_OFFER_NOT_CONFIGURED";
      }

      const totalTrackedAssets = numberOrNull(
        coverage && coverage.total_tracked_assets
      ) || 0;
      const totalLiability = numberOrNull(
        coverage && coverage.total_liability
      ) || 0;
      const outstandingPrincipal = numberOrNull(
        coverage && coverage.outstanding_principal
      ) || 0;

      return res.json({
        success: true,
        network: NETWORK,

        project: {
          id: project.id,
          project_code: project.project_code,
          name: project.name
        },

        can_configure: canConfigure,
        can_stake: canStake,

        policy: {
          staking_policy_active:
            globalPolicy.staking_policy_active === true,

          // Kept for the existing UI response contract. Local project
          // risk-control approval is no longer an offer admission gate.
          staking_enabled: globalStakingEnabled,
          approval_status: "not_required",

          minimum_liquidity: targetMinimum,
          max_reward_rate: rewardCapsReady
            ? Math.max.apply(
                null,
                allowedDurations.map((days) =>
                  numberOrNull(rewardCaps[String(days)])
                )
              )
            : null,

          max_reward_percent: rewardCapsReady
            ? Math.max.apply(
                null,
                allowedDurations.map((days) =>
                  numberOrNull(rewardCaps[String(days)]) * 100
                )
              )
            : null,

          capital_reserve_percent: capitalReservePercent,
          maximum_deployment_percent: maximumDeploymentPercent,
          max_active_principal: maxActivePrincipal,
          reward_reserve_coverage_percent: rewardCoveragePercent
        },

        terms,

        preview: {
          minimum_stake: minimumStake,
          required_liquidity: requiredLiquidity,
          verified_liquidity: verifiedLiquidity,
          target_met: targetMet,

          available_reward_liquidity:
            numberOrNull(
              coverage && coverage.owner_liquidity_available
            ) || 0,

          outstanding_principal: outstandingPrincipal,
          max_active_principal: maxActivePrincipal,
          capital_reserve_percent: capitalReservePercent,
          maximum_deployment_percent: maximumDeploymentPercent,

          total_tracked_assets: totalTrackedAssets,
          total_liability: totalLiability,
          remaining_asset_capacity: Math.max(
            0,
            totalTrackedAssets - totalLiability
          )
        },

        coverage: coverage
          ? {
              verified_liquidity_contributed:
                Number(coverage.verified_liquidity_contributed || 0),
              owner_liquidity_available:
                Number(coverage.owner_liquidity_available || 0),
              capital_reserve_balance:
                Number(coverage.capital_reserve_balance || 0),
              project_operating_balance:
                Number(coverage.project_operating_balance || 0),
              reward_reserve_balance:
                Number(coverage.reward_reserve_balance || 0),
              total_tracked_assets: totalTrackedAssets,
              outstanding_principal: outstandingPrincipal,
              outstanding_rewards:
                Number(coverage.outstanding_rewards || 0),
              total_liability: totalLiability,
              surplus: Number(coverage.surplus || 0),
              coverage_ratio:
                coverage.coverage_ratio == null
                  ? null
                  : Number(coverage.coverage_ratio),
              staking_eligible:
                coverage.staking_eligible === true
            }
          : null,

        locked_reason: lockedReason
      });

    } catch (error) {
      console.error(
        "[TESTNET STAKING OWNER OFFERS]",
        clean(error && error.message)
      );

      return apiError(res, error);
    }
  });

  router.post("/owner/offer-settings", async (req, res) => {
    try {
      const session = await getTestnetSession(req);
      const owned = await getOwnedProject(req.body && req.body.projectId, req.body && req.body.projectCode, session);
      const durationDays = Number(req.body && req.body.durationDays);
      const rewardRate = numeric(req.body && req.body.rewardRate);
      if (!Number.isInteger(durationDays) || durationDays <= 0 || rewardRate === null) {
        throw new Error("STAKING_OFFER_FIELDS_REQUIRED");
      }
      const { data, error } = await supabase.rpc("update_testnet_project_staking_offer", {
        p_project_id: owned.project.id,
        p_pi_uid: clean(session.pi_uid),
        p_duration_days: durationDays,
        p_reward_rate: rewardRate
      });
      if (error || !data) {
        const message = clean(error && error.message);
        console.error("[TESTNET STAKING OWNER OFFER UPDATE]", message);
                if (message.includes("PROJECT_OWNER_ACCESS_DENIED")) throw new Error("PROJECT_OWNER_ACCESS_DENIED");
        if (message.includes("STAKING_REWARD_RATE_EXCEEDS_ALBUKHR_LIMIT")) throw new Error("STAKING_REWARD_RATE_EXCEEDS_ALBUKHR_LIMIT");
        if (message.includes("STAKING_DURATION_NOT_ALLOWED")) throw new Error("STAKING_DURATION_NOT_ALLOWED");
        if (message.includes("STAKING_POLICY_NOT_APPROVED")) throw new Error("STAKING_POLICY_NOT_APPROVED");
        if (message.includes("STAKING_POLICY_REVIEW_STALE")) throw new Error("STAKING_POLICY_REVIEW_STALE");
                if (message.includes("GLOBAL_UNIVERSAL_RISK_POLICY_NOT_CONFIGURED")) throw new Error("GLOBAL_UNIVERSAL_RISK_POLICY_NOT_CONFIGURED");
        if (message.includes("GLOBAL_UNIVERSAL_RISK_POLICY_INVALID")) throw new Error("GLOBAL_UNIVERSAL_RISK_POLICY_INVALID");
        if (message.includes("GLOBAL_UNIVERSAL_RISK_POLICY_MUST_MATCH_APPROVED_LIMITS")) throw new Error("GLOBAL_UNIVERSAL_RISK_POLICY_MUST_MATCH_APPROVED_LIMITS");
        if (message.includes("PROJECT_TREASURY_NOT_CONFIGURED")) throw new Error("PROJECT_TREASURY_NOT_CONFIGURED");
        if (message.includes("GLOBAL_TESTNET_POLICY_NOT_CONFIGURED")) throw new Error("GLOBAL_TESTNET_POLICY_NOT_CONFIGURED");
        if (message.includes("COVERAGE")) throw new Error("STAKING_INTENT_CREATE_FAILED");
        throw new Error("STAKING_OFFERS_READ_FAILED");
      }
      return res.json({ success: true, network: NETWORK, offer: {
        duration_days: Number(data.duration_days),
        min_stake: Number(data.min_stake),
        reward_rate: Number(data.reward_rate),
        reward_percent: Number(data.reward_rate) * 100,
        active: data.active
      } });
    } catch (error) {
      console.error("[TESTNET STAKING OWNER OFFER UPDATE]", clean(error && error.message));
      return apiError(res, error);
    }
  });

    router.post("/pending", async (req, res) => {
    try {
      // Read-only lookup bound to the validated Testnet session.
      const session = await getTestnetSession(req);

      const projectId = clean(
        req.body && req.body.projectId
      );

      const projectCode = clean(
        req.body && req.body.projectCode
      );

      const piUid = clean(
        session && session.pi_uid
      );

      if (!projectId || !projectCode) {
        throw new Error("PROJECT_ID_AND_CODE_REQUIRED");
      }

      if (!piUid) {
        throw new Error("PI_USER_SESSION_MISMATCH");
      }

      const { data, error } = await supabase
        .from("testnet_stake_intents")
        .select(
          "id,project_id,project_code,pi_uid,network,amount,duration_days," +
          "reward_rate,reward_amount,payment_id,status,expires_at," +
          "created_at,metadata"
        )
        .eq("network", NETWORK)
        .eq("pi_uid", piUid)
        .eq("project_id", projectId)
        .eq("project_code", projectCode)
        .eq("status", "pending_payment")
        .order("created_at", {
          ascending: false
        })
        .limit(2);

      if (error) {
        console.error(
          "[TESTNET STAKE PENDING READ]",
          clean(error.message)
        );

        throw new Error(
          "STAKE_INTENT_RECOVERY_READ_FAILED"
        );
      }

      const rows = Array.isArray(data)
        ? data
        : [];

      // Fail closed if the database contains ambiguous pending intents.
      if (rows.length > 1) {
        throw new Error(
          "STAKE_INTENT_RECOVERY_CONFLICT"
        );
      }

      const row = rows[0] || null;

      const metadata =
        row &&
        row.metadata &&
        typeof row.metadata === "object"
          ? row.metadata
          : {};

      return res.json({
        success: true,
        network: NETWORK,

        intent: row
          ? {
              id: row.id,
              project_id: row.project_id,
              project_code: row.project_code,

              amount: Number(row.amount),
              duration_days: Number(row.duration_days),

              reward_rate: Number(row.reward_rate),
              reward_amount: Number(row.reward_amount),

              payment_id: row.payment_id || null,

              status: row.status,
              expires_at: row.expires_at,
              created_at: row.created_at,

              payment_armed:
                metadata.payment_started === true,

              payment_started_at:
                metadata.payment_started_at || null
            }
          : null
      });

    } catch (error) {
      console.error(
        "[TESTNET STAKE PENDING RECOVERY]",
        clean(error && error.message)
      );

      return apiError(res, error);
    }
  });

  router.post("/intent", async (req, res) => {
    try {
      const { session } = await validateSessionAndPiIdentity(req);
      const projectId = clean(req.body && req.body.projectId);
      const projectCode = clean(req.body && req.body.projectCode);
      const amount = numeric(req.body && req.body.amount);
      const durationDays = Number(req.body && req.body.durationDays);
      if (!projectId || !projectCode) throw new Error("PROJECT_ID_AND_CODE_REQUIRED");
      if (amount === null || amount <= 0 || !Number.isInteger(durationDays) || durationDays <= 0) {
        throw new Error("STAKE_INTENT_MISMATCH");
      }

      const { data, error } = await supabase.rpc("create_testnet_stake_intent", {
        p_project_id: projectId,
        p_project_code: projectCode,
        p_pi_uid: clean(session.pi_uid),
        p_amount: amount,
        p_duration_days: durationDays,
      });
      if (error || !data || !data.id) {
  console.error(
    "[TESTNET STAKE INTENT RPC]",
    clean(error && error.message)
  );

  const message = clean(error && error.message);

  const mapped = new Error(
    message.includes("TESTNET_STAKING_MAX_DEPLOYMENT_EXCEEDED")
      ? "TESTNET_STAKING_MAX_DEPLOYMENT_EXCEEDED"
      : message.includes("STAKE_INTENT_ALREADY_PENDING")
        ? "STAKE_INTENT_ALREADY_PENDING"
        : message.includes("STAKING_NOT_ENABLED")
          ? "STAKING_NOT_ENABLED_OR_NOT_APPROVED"
          : message.includes("STAKING_TERM_NOT_ACTIVE")
            ? "STAKING_TERM_NOT_ACTIVE"
            : message.includes("LIQUIDITY") ||
              message.includes("COVERAGE") ||
              message.includes("RESERVE")
              ? "STAKING_INTENT_CREATE_FAILED"
              : "STAKING_INTENT_CREATE_FAILED"
  );

  throw mapped;
      }
      return res.json({
        success: true,
        network: NETWORK,
        intent: {
          id: data.id,
          project_id: data.project_id,
          project_code: data.project_code,
          amount: Number(data.amount),
          duration_days: Number(data.duration_days),
          reward_rate: Number(data.reward_rate),
          reward_amount: Number(data.reward_amount),
          expires_at: data.expires_at,
          status: data.status,
        },
      });
    } catch (error) {
      console.error("[TESTNET STAKE INTENT]", clean(error && error.message));
      return apiError(res, error);
    }
  });

  router.post("/arm", async (req, res) => {
    try {
      const { session } = await validateSessionAndPiIdentity(req);
      const intentId = clean(req.body && req.body.intentId);
      if (!intentId) throw new Error("STAKE_INTENT_ID_REQUIRED");
      const { data, error } = await supabase.rpc("arm_testnet_stake_intent_payment", {
        p_intent_id: intentId,
        p_pi_uid: clean(session.pi_uid),
      });
      if (error || !data || !data.id) {
        const message = clean(error && error.message);
        if (message.includes("STAKE_INTENT_NOT_FOUND")) throw new Error("STAKE_INTENT_NOT_FOUND");
        if (message.includes("STAKE_INTENT_USER_MISMATCH")) throw new Error("STAKE_INTENT_MISMATCH");
        if (message.includes("STAKE_INTENT_NOT_PENDING")) throw new Error("STAKE_INTENT_NOT_PENDING");
        throw new Error("STAKE_INTENT_BIND_FAILED");
      }
      return res.json({
        success: true, network: NETWORK, intent_id: data.id,
        status: data.status, payment_armed: true
      });
    } catch (error) {
      console.error("[TESTNET STAKE ARM]", clean(error && error.message));
      return apiError(res, error);
    }
  });

  router.post("/approve", async (req, res) => {
    try {
      const { session, piUser } = await validateSessionAndPiIdentity(req);
      const id = clean(req.body && req.body.paymentId);
      if (!id) throw new Error("PI_PAYMENT_NOT_FOUND");
      const payment = await getPayment(id);
      const context = await validatePaymentContext(payment, session, piUser, req.body && req.body.intentId);

      if (context.intent.status !== "created") {
        const { error: bindError } = await supabase.rpc("bind_testnet_stake_intent_payment", {
          p_intent_id: context.intent.id,
          p_pi_uid: clean(session.pi_uid),
          p_payment_id: id,
        });
        if (bindError) {
          console.error("[TESTNET STAKE INTENT BIND]", clean(bindError.message));
          throw new Error("STAKE_INTENT_BIND_FAILED");
        }
      }

      const approved = developerApproved(payment) ? payment : await approvePiPayment(id);
      return res.json({
        success: true,
        network: NETWORK,
        payment_id: id,
        intent_id: context.intent.id,
        approved: developerApproved(approved),
      });
    } catch (error) {
      console.error("[TESTNET STAKE APPROVE]", clean(error && error.message));
      return apiError(res, error);
    }
  });

  router.post("/complete", async (req, res) => {
    try {
      const { session, piUser } = await validateSessionAndPiIdentity(req);
      const id = clean(req.body && req.body.paymentId);
      const txid = clean(req.body && req.body.txid);
      if (!id || !txid) throw new Error("PI_PAYMENT_TXID_MISMATCH");
      const payment = await getPayment(id);
      const context = await validatePaymentContext(payment, session, piUser, req.body && req.body.intentId);
      if (!developerApproved(payment)) throw new Error("PI_PAYMENT_NOT_APPROVED");

      const completedPayment = await completeAndVerifyPiPayment(id, txid, payment);
      if (context.intent.status !== "created") {
        const { data: bound, error: bindError } = await supabase.rpc("bind_testnet_stake_intent_payment", {
          p_intent_id: context.intent.id,
          p_pi_uid: clean(session.pi_uid),
          p_payment_id: id,
        });
        if (bindError || !bound) throw new Error("STAKE_INTENT_BIND_FAILED");
      } else if (clean(context.intent.payment_id) !== id) {
        throw new Error("STAKE_INTENT_ALREADY_BOUND_TO_PAYMENT");
      }

      const paymentRecord = await writeVerifiedPayment(completedPayment, context, piUser, txid);
      const { data: stakeData, error: finalizeError } = await supabase.rpc("finalize_testnet_stake_intent", {
        p_intent_id: context.intent.id,
        p_pi_uid: clean(session.pi_uid),
        p_payment_id: id,
      });
      if (finalizeError || !stakeData || !stakeData.id) {
        console.error("[TESTNET STAKE FINALIZE]", clean(finalizeError && finalizeError.message));
        throw new Error("STAKE_INTENT_FINALIZATION_FAILED");
      }

      return res.json({
        success: true,
        network: NETWORK,
        payment_id: id,
        txid: paymentTxid(completedPayment),
        verification_status: paymentRecord.verification_status,
        stake: {
          id: stakeData.id,
          project_id: stakeData.project_id,
          project_code: stakeData.project_code,
          amount: Number(stakeData.amount),
          duration_days: Number(stakeData.duration_days),
          reward_rate: Number(stakeData.reward_rate),
          reward_amount: Number(stakeData.reward_amount),
          status: stakeData.status,
          start_at: stakeData.start_at,
          unlock_at: stakeData.unlock_at,
        },
      });
    } catch (error) {
      console.error("[TESTNET STAKE COMPLETE]", clean(error && error.message));
      return apiError(res, error);
    }
  });

  router.post("/reconcile", async (req, res) => {
    try {
      const { session, piUser } = await validateSessionAndPiIdentity(req);
      const id = clean(req.body && req.body.paymentId);
      if (!id) throw new Error("PI_PAYMENT_NOT_FOUND");
      let payment = await getPayment(id);
      validatePaymentUser(payment, piUser);
      validatePaymentBasics(payment, { allowCancelled: true });

      const metadata = paymentMetadata(payment);
      if (clean(metadata.network).toLowerCase() !== NETWORK || clean(metadata.action) !== "stake") {
        throw new Error("PI_PAYMENT_DIRECTION_INVALID");
      }
      const intentId = clean(metadata.stake_intent_id || (req.body && req.body.intentId));
      if (!intentId) throw new Error("STAKE_INTENT_MISMATCH");
      const intent = await getIntent(intentId);
      if (
        clean(intent.pi_uid) !== clean(session.pi_uid) ||
        clean(intent.project_id) !== clean(metadata.project_id) ||
        clean(intent.project_code) !== clean(metadata.project_code)
      ) {
        throw new Error("STAKE_INTENT_MISMATCH");
      }

      
      // Validate the Pi payment is bound to this exact Testnet intent.
      const validateReconcileAssociation = (candidate) => {
        validatePaymentBasics(candidate, { allowCancelled: true });
        validatePaymentUser(candidate, piUser);

        const candidateMetadata = paymentMetadata(candidate);

        if (
          paymentId(candidate) !== id ||
          clean(candidateMetadata.network).toLowerCase() !== NETWORK ||
          clean(candidateMetadata.action) !== "stake" ||
          clean(candidateMetadata.stake_intent_id) !== intent.id ||
          clean(candidateMetadata.project_id) !== clean(intent.project_id) ||
          clean(candidateMetadata.project_code) !== clean(intent.project_code) ||
          Number(candidateMetadata.duration_days) !== Number(intent.duration_days) ||
          paymentAmount(candidate) === null ||
          Math.abs(paymentAmount(candidate) - Number(intent.amount)) > 0.0000001 ||
          (intent.payment_id && clean(intent.payment_id) !== id)
        ) {
          throw new Error("STAKE_INTENT_MISMATCH");
        }

        return candidate.status || {};
      };

      // Only an explicit Pi DTO with transaction:null and both verification
      // flags false is safe evidence that no blockchain transaction exists.
      const hasAuthoritativeNoTransaction = (candidate) => {
        const candidateStatus = candidate && candidate.status;

        return !!candidate &&
          candidate.transaction === null &&
          !paymentTxid(candidate) &&
          !!candidateStatus &&
          candidateStatus.transaction_verified === false &&
          candidateStatus.developer_completed === false;
      };

      const releaseCancelledIntent = async () => {
        const { data, error } = await supabase.rpc(
          "cancel_testnet_stake_intent",
          {
            p_intent_id: intent.id,
            p_pi_uid: clean(session.pi_uid),
            p_payment_id: id
          }
        );

        if (error || !data) {
          console.error(
            "[TESTNET STAKE RECONCILE CANCEL RPC]",
            clean(error && error.message)
          );

          throw new Error("STAKE_INTENT_CANCEL_FAILED");
        }

        return res.json({
          success: true,
          network: NETWORK,
          outcome: "cancelled",
          intent_id: intent.id,
          status: data.status
        });
      };

      let status = validateReconcileAssociation(payment);

      // Never release a reward reservation if blockchain evidence exists.
      if (status.cancelled === true || status.user_cancelled === true) {
        if (!hasAuthoritativeNoTransaction(payment)) {
          throw new Error(
            "PI_PAYMENT_CANCELLED_WITH_TRANSACTION_EVIDENCE"
          );
        }

        return await releaseCancelledIntent();
      }

      const intentExpiry = intent.expires_at
        ? new Date(intent.expires_at).getTime()
        : NaN;

      const intentExpired =
        Number.isFinite(intentExpiry) &&
        intentExpiry <= Date.now();

      // Automatically cancel only expired payments for which Pi
      // explicitly confirms that no blockchain transaction exists.
      if (intentExpired && hasAuthoritativeNoTransaction(payment)) {
        try {
          await axios.post(
            `${piApiBase}/payments/${encodeURIComponent(id)}/cancel`,
            {},
            {
              headers: piKeyHeaders({
                "Content-Type": "application/json"
              }),
              timeout: 15000
            }
          );
        
        } catch (cancelError) {
          // Safe diagnostics: never expose credentials or full payment data.
          const cancelResponseData =
            cancelError &&
            cancelError.response &&
            cancelError.response.data
              ? cancelError.response.data
              : null;

          const cancelResponseMessage = clean(
            cancelResponseData &&
            (cancelResponseData.error || cancelResponseData.message)
          );

          console.warn(
            "[TESTNET STAKE RECONCILE] Pi cancellation API request failed",
            JSON.stringify({
              payment_id_suffix: id.slice(-6),
              http_status:
                Number(cancelError && cancelError.response && cancelError.response.status) ||
                null,
              error_code: clean(cancelError && cancelError.code) || null,
              error_message: (
                cancelResponseMessage ||
                clean(cancelError && cancelError.message) ||
                "UNKNOWN_CANCEL_ERROR"
              ).slice(0, 180)
            })
          );
        }

        // Re-read Pi's authoritative payment state.
        payment = await getPayment(id);
        status = validateReconcileAssociation(payment);

        console.info(
          "[TESTNET STAKE RECONCILE] Pi payment state after cancellation recheck",
          JSON.stringify({
            payment_id_suffix: id.slice(-6),
            developer_approved: status.developer_approved === true,
            transaction_verified: status.transaction_verified === true,
            developer_completed: status.developer_completed === true,
            cancelled: status.cancelled === true,
            user_cancelled: status.user_cancelled === true,
            transaction_present: !!payment.transaction,
            transaction_id_present: !!paymentTxid(payment)
          })
        );

        if (status.cancelled === true || status.user_cancelled === true) {
          if (!hasAuthoritativeNoTransaction(payment)) {
            throw new Error(
              "PI_PAYMENT_CANCELLED_WITH_TRANSACTION_EVIDENCE"
            );
          }

          // The RPC releases the reserved reward exactly once.
          return await releaseCancelledIntent();
        }

        // If a transaction appeared during cancellation, do not release
        // anything. Continue through normal verified-payment reconciliation.
      }

      const context = await validatePaymentContext(
        payment,
        session,
        piUser,
        intent.id
      );

      if (context.intent.status !== "created") {
        const { error: bindError } = await supabase.rpc("bind_testnet_stake_intent_payment", {
          p_intent_id: context.intent.id,
          p_pi_uid: clean(session.pi_uid),
          p_payment_id: id,
        });
        if (bindError) throw new Error("STAKE_INTENT_BIND_FAILED");
      } else if (clean(context.intent.payment_id) !== id) {
        throw new Error("STAKE_INTENT_ALREADY_BOUND_TO_PAYMENT");
      }
      if (!developerApproved(payment)) {
        return res.json({ success: true, network: NETWORK, outcome: "pending_pi_approval", intent_id: intent.id });
      }

      const txid = paymentTxid(payment);
      if (!txid) {
        return res.json({ success: true, network: NETWORK, outcome: "awaiting_transaction", intent_id: intent.id });
      }
      const completedPayment = await completeAndVerifyPiPayment(id, txid, payment);
      const paymentRecord = await writeVerifiedPayment(completedPayment, context, piUser, txid);
      const { data: stake, error: finalizeError } = await supabase.rpc("finalize_testnet_stake_intent", {
        p_intent_id: context.intent.id,
        p_pi_uid: clean(session.pi_uid),
        p_payment_id: id,
      });
      if (finalizeError || !stake || !stake.id) throw new Error("STAKE_INTENT_FINALIZATION_FAILED");
      return res.json({ success: true, network: NETWORK, outcome: "finalized", intent_id: intent.id,
        payment_id: id, txid, verification_status: paymentRecord.verification_status,
        stake: { id: stake.id, amount: Number(stake.amount), reward_amount: Number(stake.reward_amount), unlock_at: stake.unlock_at } });
    } catch (error) {
      console.error("[TESTNET STAKE RECONCILE]", clean(error && error.message));
      return apiError(res, error);
    }
  });

  router.post("/cancel", async (req, res) => {
    try {
      
const { session, piUser } = await validateSessionAndPiIdentity(req);
      const intentId = clean(req.body && req.body.intentId);
      const id = clean(req.body && req.body.paymentId);
      if (!intentId) throw new Error("STAKE_INTENT_ID_REQUIRED");
      const intent = await getIntent(intentId);
      if (clean(intent.pi_uid) !== clean(session.pi_uid)) {
        throw new Error("STAKE_INTENT_MISMATCH");
      }

            if (intent.status !== "pending_payment") {
        throw new Error("STAKE_INTENT_NOT_PENDING");
      }

      if (!id || !intent.payment_id || clean(intent.payment_id) !== id) {
        throw new Error("STAKE_INTENT_PAYMENT_ID_REQUIRED");
      }

      let payment = await getPayment(id);

      // Verify that this is the exact payment bound to this intent.
      // Never release reserve when blockchain transaction evidence exists.
      const validateCancellationPayment = (candidate) => {
        validatePaymentBasics(candidate, { allowCancelled: true });
        validatePaymentUser(candidate, piUser);

        const metadata = paymentMetadata(candidate);

        if (paymentId(candidate) !== id) {
          throw new Error("PI_PAYMENT_ID_MISMATCH");
        }

        if (
          clean(metadata.network).toLowerCase() !== NETWORK ||
          clean(metadata.action) !== "stake" ||
          clean(metadata.stake_intent_id) !== intentId ||
          clean(metadata.project_id) !== clean(intent.project_id) ||
          clean(metadata.project_code) !== clean(intent.project_code) ||
          Number(metadata.duration_days) !== Number(intent.duration_days) ||
          paymentAmount(candidate) === null ||
          Math.abs(paymentAmount(candidate) - Number(intent.amount)) > 0.0000001
        ) {
          throw new Error("STAKE_INTENT_MISMATCH");
        }

        if (
          paymentTxid(candidate) ||
          candidate.transaction ||
          developerCompleted(candidate) ||
          transactionVerified(candidate)
        ) {
          throw new Error("PI_PAYMENT_ALREADY_SUBMITTED");
        }

        return candidate.status || {};
      };

      let status = validateCancellationPayment(payment);

      if (status.cancelled !== true && status.user_cancelled !== true) {
        try {
          await axios.post(
            `${piApiBase}/payments/${encodeURIComponent(id)}/cancel`,
            {},
            {
              headers: piKeyHeaders({ "Content-Type": "application/json" }),
              timeout: 15000,
            }
          );
        } catch (cancelError) {
          // The request may have succeeded despite a timeout or HTTP error.
          // Re-read Pi's authoritative payment state before deciding.
          console.warn(
            "[TESTNET STAKE CANCEL] Pi cancellation response uncertain; rechecking payment"
          );
        }

        payment = await getPayment(id);
        status = validateCancellationPayment(payment);
      }

      if (status.cancelled !== true && status.user_cancelled !== true) {
        throw new Error("PI_PAYMENT_NOT_CONFIRMED_CANCELLED");
        }

      const { data, error } = await supabase.rpc("cancel_testnet_stake_intent", {
        p_intent_id: intentId,
        p_pi_uid: clean(session.pi_uid),
        p_payment_id: id || null,
      });
      if (error || !data) throw new Error("STAKE_INTENT_CANCEL_FAILED");
      return res.json({ success: true, network: NETWORK, intent_id: intentId, status: data.status });
    } catch (error) {
      console.error("[TESTNET STAKE CANCEL]", clean(error && error.message));
      return apiError(res, error);
    }
  });

  return router;
}

module.exports = createTestnetStakingRouter;
