'use strict';

const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');

const routes = new Map();
const originalLoad = Module._load;
const expressStub = {
  Router() {
    return {
      post(routePath, handler) { routes.set(`POST ${routePath}`, handler); },
      get(routePath, handler) { routes.set(`GET ${routePath}`, handler); }
    };
  }
};
Module._load = function (request, parent, isMain) {
  if (request === 'express') return expressStub;
  return originalLoad.call(this, request, parent, isMain);
};
const createRouter = require(path.join(__dirname, '..', 'testnet-staking-router.js'));
Module._load = originalLoad;

const session = {
  id: 'testnet-session-id',
  pi_uid: 'canonical-owner-uid',
  testnet_pi_uid: 'sandbox-owner-uid',
  network: 'testnet',
  expires_at: new Date(Date.now() + 60_000).toISOString(),
  revoked_at: null
};
const project = {
  id: 'project-1',
  project_code: 'P1',
  name: 'Test Project',
  network: 'testnet',
  status: 'approved',
  owner_user_id: 'user-1'
};
const owner = {
  id: 'user-1',
  pi_uid: 'canonical-owner-uid',
  network: 'testnet'
};
const treasury = {
  project_id: 'project-1',
  network: 'testnet',
  treasury_wallet: 'G' + 'A'.repeat(55),
  required_liquidity: 100,
  verified_liquidity: 100,
  status: 'active'
};
const globalPolicy = {
  active: true,
  staking_policy_active: true,
  minimum_project_liquidity: 100,
  treasury_wallet: 'G' + 'A'.repeat(55),
  staking_minimum_stake_amount: 10,
  staking_reward_reserve_coverage_percent: 100,
  staking_universal_risk_policy: {
    capital_reserve_percent: 50,
    maximum_deployment_percent: 25,
    max_active_principal: 100
  },
  allowed_duration_days: [30],
  staking_reward_rates_by_duration: { '30': 0.01 }
};
const offerRows = [{
  duration_days: 30,
  min_stake: 10,
  reward_rate: 0.01,
  active: true
}];
const coverageEligible = {
  staking_eligible: true,
  total_tracked_assets: 125,
  total_liability: 25.25,
  outstanding_principal: 25,
  outstanding_rewards: 0.25,
  owner_liquidity_available: 99.75,
  capital_reserve_balance: 18.75,
  project_operating_balance: 6.25,
  reward_reserve_balance: 0.25,
  verified_liquidity_contributed: 100,
  liquidity_buffer: 100,
  coverage_ratio: 4.95
};
const calls = [];

function makeQuery(table) {
  const q = {
    select() { return q; },
    eq() { return q; },
    order() { return q; },
    maybeSingle: async () => {
      if (table === 'testnet_sessions') return { data: session, error: null };
      if (table === 'projects') return { data: project, error: null };
      if (table === 'users') return { data: owner, error: null };
      if (table === 'project_treasury') return { data: treasury, error: null };
      if (table === 'testnet_global_treasury_policy') {
        return { data: globalPolicy, error: null };
      }
      throw new Error('Unexpected maybeSingle table: ' + table);
    },
    then(resolve, reject) {
      if (table === 'project_staking_terms') {
        return Promise.resolve({ data: offerRows, error: null }).then(resolve, reject);
      }
      return Promise.resolve({ data: [], error: null }).then(resolve, reject);
    }
  };
  return q;
}

const supabase = {
  from(table) {
    calls.push({ kind: 'from', table });
    assert.notEqual(
      table,
      'project_staking_risk_controls',
      'staking admission routes must not query the obsolete local approval gate'
    );
    return makeQuery(table);
  },
  async rpc(name) {
    calls.push({ kind: 'rpc', name });
    if (name === 'get_testnet_staking_coverage') {
      return { data: coverageEligible, error: null };
    }
    throw new Error('Unexpected RPC: ' + name);
  }
};

const axios = {
  async get(url) {
    if (url.endsWith('/me')) {
      return { data: { uid: 'sandbox-owner-uid', username: 'owner' } };
    }
    throw new Error('Unexpected Pi API call in read-only route test: ' + url);
  }
};

createRouter({
  supabase,
  axios,
  piApiKey: 'test-api-key',
  piTestnetAppWallet: treasury.treasury_wallet
});

function makeReq(body) {
  return {
    body: body || {},
    get(name) {
      const headers = {
        'x-testnet-session': 'testnet-session-token',
        authorization: 'Bearer sandbox-access-token'
      };
      return headers[String(name).toLowerCase()] || '';
    }
  };
}
function makeRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; }
  };
}

(async () => {
  let res = makeRes();
  await routes.get('POST /offers')(
    makeReq({ projectId: 'project-1', projectCode: 'P1' }),
    res
  );
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.can_stake, true,
    'eligible project may show the active offer even without a local approval row');
  assert.equal(res.body.terms[0].available, true);
  assert.equal(res.body.coverage.staking_eligible, true);

  // Owners may prepare their offers while global staking is paused.
  globalPolicy.staking_policy_active = false;
  const pausedCoverage = { ...coverageEligible, staking_eligible: false };
  coverageEligible.staking_eligible = false;

  res = makeRes();
  await routes.get('POST /owner/offers')(
    makeReq({ projectId: 'project-1', projectCode: 'P1' }),
    res
  );
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.can_configure, true,
    'bound project owner may configure offers during a global pause');
  assert.equal(res.body.can_stake, false,
    'global pause and ineligible coverage must still block investor staking');
  assert.equal(res.body.policy.approval_status, 'not_required');
  assert.equal(res.body.locked_reason, 'GLOBAL_STAKING_POLICY_INACTIVE');

  const localRiskReads = calls.filter(
    (call) => call.kind === 'from' && call.table === 'project_staking_risk_controls'
  );
  assert.equal(localRiskReads.length, 0);
  console.log('TESTNET_STAKING_ADMISSION_RUNTIME_OK');
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
