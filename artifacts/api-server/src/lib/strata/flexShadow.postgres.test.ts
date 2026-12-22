import { verifiedFixtureRelease } from '../../direct-review/market-reader/fixtures/verifiedFixtureRelease';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID, createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test, { after } from 'node:test';
import express from 'express';
import { generateKeyPair, SignJWT } from 'jose';
import { pool } from '@workspace/db';
import { V13_ENTRY_POLICY_VERSION } from '@workspace/v13-strategy';
import { createUserExecutionRouter, closedUserScopePort } from '../../routes/userExecutionRouter';
import { beginOwnerArm, finishOwnerArm } from './ownerArmStore';
import { withOwnerArmFence } from './ownerArmContext';
import { claimWorkerLease } from './personalExecutionSupervisor';
import { createStrataAccess, verifySupabaseAccessToken } from './supabaseAuth';
import { readFlexShadowEntry, rejectUnapprovedFlex } from './flexShadow';
import { computeV13LiveMoneyPolicyHash } from '../v13LiveMoneyRisk';
import { decodePolicy, ProductionLedger } from '../v13-production/ledger';
import { ProductionExecutor } from '../v13-production/executor';
import { DirectEntrySource } from '../v13-production/directEntrySource';
import type { Exchange } from '../v13-production/types';

// Run only with scripts/run-v13-disposable-postgres.mjs under a loopback-only sandbox.
// No active V3 issuer, mutable Flex policy, release attestation or real auth material.
const db = process.env.V13_DISPOSABLE_DATABASE_URL;
assert.ok(
  db &&
    db === process.env.DATABASE_URL &&
    /^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/.test(db),
);
assert.equal(process.env.NODE_ENV, 'test');
const sha = verifiedFixtureRelease(),
  hash = (s: string) => createHash('sha256').update(s).digest('hex');
const origin = 'https://synthetic.invalid',
  issuer = origin + '/auth/v1',
  session = randomUUID(),
  owner = randomUUID();
const sessionDigest = hash(JSON.stringify([owner, issuer, session]));
const account = 'strata-account-' + hash(owner).slice(0, 24),
  requestId = randomUUID(),
  fee = hash('fee'),
  fingerprint = hash('test credential');
const stake = 500,
  policy = 'unchanged-offline-predecessor',
  cash = hash('fixture ledger'),
  next = hash('candidate'),
  saved = randomUUID();
const holder = 'fixture-worker',
  credential = randomUUID(),
  financial = randomUUID(),
  provider = randomUUID(),
  custody = randomUUID();
const file = (name: string) => readFileSync(resolve(process.cwd(), '../..', name), 'utf8');
let policyHash: string;
after(() => pool.end());

async function schema() {
  const actual = (
    await pool.query(`SELECT current_database() AS db,session_user AS login,
   host(inet_server_addr()) AS host,inet_server_port() AS port,current_setting('server_version_num')::int/10000 AS major`)
  ).rows[0];
  const url = new URL(db!);
  assert.deepEqual(actual, {
    db: url.pathname.slice(1),
    login: 'v13_test',
    host: '127.0.0.1',
    port: Number(url.port),
    major: 17,
  });
  await pool.query(`CREATE SCHEMA IF NOT EXISTS private; CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);
    CREATE ROLE anon; CREATE ROLE authenticated;
    CREATE TABLE private.kalshi_account_worker_lease(execution_account_id text PRIMARY KEY,owner_user_id uuid,
      financial_account_id uuid,provider_connection_id uuid,holder_id text,fencing_token bigint,state text,
      heartbeat_at timestamptz,released_at timestamptz,arm_requested boolean,account_kill boolean,
      credential_fingerprint text,vault_secret_id uuid);
    CREATE TABLE private.strata_durable_owner_fee_state(model_id uuid);
    CREATE TABLE private.strata_direct_review_custody_v1(id uuid);`);
  await pool.query(file('supabase/migrations/20261125205247_owner_arm_preparation.sql'));
  const v = file('docs/qualification/champion-v2-install.sql');
  const start = v.indexOf(
    'ALTER TABLE public.v13_live_money_policy DROP CONSTRAINT v13_live_money_policy_entry_mode_check',
  );
  const end = v.indexOf('CREATE FUNCTION private.strata_review_policy_guard()', start);
  assert.ok(start > 0 && end > start);
  await pool.query(v.slice(start, end));
  await pool.query(file('docs/operations/flex-issuer-candidate/01-default-off-schema.sql'));
  await pool.query('INSERT INTO auth.users VALUES($1)', [owner]);
  // Synthetic predecessor is subject to the original native master and worker checks.
  await pool.query(`INSERT INTO public.live_execution_config(id,mode,live_execution_enabled,manual_kill_switch)
    VALUES('singleton','V13_PRODUCTION',true,false)`);
  const p = await pool.query(
    `INSERT INTO public.v13_live_money_policy
   (id,execution_account_id,version,state,entry_policy_version,created_by,approved_by,approved_at,
   champion_selection_review_id,champion_selection_evidence_hash,champion_selected_by,champion_selected_at,
   capital_limit_cents,max_entry_stake_cents,max_entry_all_in_cents,max_daily_loss_cents,max_total_loss_cents,
   max_quote_age_ms,max_fee_evidence_age_ms,fee_policy_version,fee_source_url,fee_formula_version,policy_hash)
   VALUES ($1,$2,1,'APPROVED',$3,$4,$4,clock_timestamp(),'synthetic-review',$5,$4,clock_timestamp(),
   4500,500,550,1000,2000,5000,5000,'test-fees','https://invalid.test/fees','test-v1',$5) RETURNING *`,
    [policy, account, V13_ENTRY_POLICY_VERSION, owner, hash('synthetic review')],
  );
  policyHash = computeV13LiveMoneyPolicyHash(decodePolicy(p.rows[0]));
  await pool.query('UPDATE public.v13_live_money_policy SET policy_hash=$1 WHERE id=$2', [
    policyHash,
    policy,
  ]);
  await pool.query(
    `INSERT INTO public.v13_production_account(id,owner_user_id,kalshi_connection_id,subaccount,
    exchange_index,policy_id,key_fingerprint,commissioning_digest,minimum_exit_micros,fee_artifact_digest,
    cash_precision_verified,commissioned,kill_switch,execution_enabled,initial_cash_micros,cash_micros,
    owner_control_epoch,evidence_digest,reconciled_at)
    VALUES($1,$2,$3,1,2,$4,$5,$6,400000,$7,true,true,false,true,100000000,100000000,1,$8,clock_timestamp())`,
    [account, owner, financial, policy, fingerprint, hash('commission'), fee, cash],
  );
  await pool.query(
    `INSERT INTO public.strata_configured_stake(id,execution_account_id,configured_stake_cents,revision,updated_at)
   VALUES($1,$1,$2,1,clock_timestamp())`,
    [account, stake],
  );
  await pool.query(
    `INSERT INTO private.kalshi_account_worker_lease VALUES($1,$2,$3,$4,'released',1,'released',
    clock_timestamp(),clock_timestamp(),false,false,$5,$6)`,
    [account, owner, financial, provider, fingerprint, credential],
  );
}

async function prepareAttempt() {
  // All four registry rows are explicitly inert. Never install an issuer, or
  // represent this synthetic seed as a persisted owner execution approval.
  await pool.query(
    `WITH staged AS (INSERT INTO private.strata_champion_flex_staged_receipt_v3
  (nonce,owner_user_id,execution_account_id,release_sha,previous_policy_id,previous_policy_hash,stake_cents,
   configured_stake_revision,control_epoch,custody_id,owner_session_digest,challenge_digest,fee_artifact_digest,accepted_at)
   VALUES($1,$2,$3,$4,$5,$6,$7,1,1,$8,$9,$10,$11,clock_timestamp()) RETURNING *)
  INSERT INTO private.strata_champion_flex_transition_v3
    (nonce,account_id,owner_id,release_sha,owner_session_digest,cash_evidence_digest,decision_digest,
    prior_policy_id,next_policy_id,prior_stake_revision,control_epoch,stake_cents,prior_fee_model_id,next_fee_model_id,
    prior_policy_hash,next_policy_hash,confirmed_at,fee_digest)
  SELECT nonce,execution_account_id,owner_user_id,release_sha,owner_session_digest,$12,$13,previous_policy_id,
    'class-flex-v3-'||release_sha||'-'||$13,1,1,stake_cents,gen_random_uuid(),gen_random_uuid(),
    previous_policy_hash,$14,clock_timestamp(),fee_artifact_digest FROM staged`,
    [
      saved,
      owner,
      account,
      sha,
      policy,
      policyHash,
      stake,
      custody,
      sessionDigest,
      hash('challenge'),
      fee,
      cash,
      hash('decision'),
      next,
    ],
  );
  const f = await beginOwnerArm({
    owner,
    account,
    requestId,
    scopeDigest: hash('scope'),
    sha,
    expectedEpoch: '1',
  });
  assert.ok(f);
  await withOwnerArmFence(f, () =>
    finishOwnerArm(f, { policyHash, feeDigest: fee, fingerprint, stakeCents: stake }),
  );
  await pool.query(
    `INSERT INTO private.strata_champion_flex_ready_v3
    (request_id,saved_receipt_id,owner_id,account_id,control_epoch,release_sha,policy_hash,fee_digest,fee_model_id,
      stake_cents,stake_revision,owner_session_digest)
    SELECT $1,nonce,owner_id,account_id,2,release_sha,next_policy_hash,fee_digest,next_fee_model_id,stake_cents,
      prior_stake_revision+1,owner_session_digest FROM private.strata_champion_flex_transition_v3 WHERE nonce=$2`,
    [requestId, saved],
  );
}
async function seedShadow(kind: 'ok' | 'stale' | 'revoked' | 'wrong-stake' | 'wrong-release' | 'authority') {
  await pool.query(
    `INSERT INTO private.strata_champion_flex_active_run_v3
  (receipt_id,request_id,account_id,owner_id,control_epoch,release_sha,policy_id,policy_hash,saved_receipt_id,
   stake_revision,stake_cents,fee_model_id,fee_digest,cash_digest,owner_session_digest,custody_id,issued_at,start_by,
   revoked_at,execution_authority)
  SELECT gen_random_uuid(),b.request_id,b.account_id,b.owner_id,b.control_epoch,$1,t.next_policy_id,b.policy_hash,
    b.saved_receipt_id,b.stake_revision,$2,b.fee_model_id,b.fee_digest,$3,b.owner_session_digest,$4,
    clock_timestamp(),clock_timestamp()+$5::interval,
    CASE WHEN $6::boolean THEN clock_timestamp() END,$7
  FROM private.strata_champion_flex_ready_v3 b JOIN private.strata_champion_flex_transition_v3 t ON t.nonce=b.saved_receipt_id`,
    [
      kind === 'wrong-release' ? 'e'.repeat(40) : sha,
      kind === 'wrong-stake' ? stake + 1 : stake,
      cash,
      custody,
      kind === 'stale' ? '2 milliseconds' : '1 minute',
      kind === 'revoked',
      kind === 'authority',
    ],
  );
  if (kind === 'stale') await pool.query('SELECT pg_sleep(0.005)');
}

async function ownerServer() {
  const keys = await generateKeyPair('ES256');
  const signer = (sid: string, o: string) =>
    new SignJWT({ role: 'authenticated', session_id: sid, aal: 'aal2' })
      .setProtectedHeader({ alg: 'ES256' })
      .setIssuedAt()
      .setSubject(o)
      .setAudience('authenticated')
      .setIssuer(issuer)
      .setExpirationTime('3m')
      .sign(keys.privateKey);
  const { requireUser } = createStrataAccess({
    verifyToken: (token) =>
      verifySupabaseAccessToken(token, { supabaseUrl: origin, keys: async () => keys.publicKey }),
    roleOf: async () => null,
  });
  const port = closedUserScopePort();
  let claims = 0;
  port.reconcileCash = async () => ({ ok: true, reason: 'synthetic_cash', transferAttempted: false });
  port.control = async (o, action) => {
    assert.equal(o, owner);
    assert.equal(action, 'START');
    claims++;
    const result = await claimWorkerLease(pool, {
      ownerUserId: o,
      executionAccountId: account,
      holderId: holder,
      fingerprint,
      financialAccountId: financial,
      providerConnectionId: provider,
      vaultSecretId: credential,
      now: new Date().toISOString(),
      staleBefore: new Date(Date.now() - 10000).toISOString(),
    });
    return { ...result, view: await port.settings(o) };
  };
  const app = express();
  app.use(express.json());
  app.use(createUserExecutionRouter(requireUser, port));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  return {
    claims: () => claims,
    close: () => server.close(),
    call: async (sid = session, o = owner) => {
      const r = await fetch('http://127.0.0.1:' + addr.port + '/start-prepared', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (await signer(sid, o)) },
        body: JSON.stringify({ requestId, confirmation: 'START_MY_PREPARED_ACCOUNT_V1' }),
      });
      return (await r.json()) as { ok: boolean; reason?: string };
    },
  };
}

async function simulate(tag: string) {
  const open = Math.floor(Date.now() / 900000) * 900000;
  let now = open + 60000,
    btc = 99999;
  const ticker = 'KXBTC15M-' + tag + '-00';
  const source = DirectEntrySource.isolatedSimulation(
    { accountId: account, ownerId: owner },
    {
      btc: async () => ({ price: btc, providerAt: new Date(now - 10), receivedAt: new Date(now) }),
      market: async () => ({
        ticker,
        target: 100000,
        startsAt: new Date(open),
        endsAt: new Date(open + 900000),
        yesBid: 0.5,
        noBid: 0.5,
        yesAsk: 0.5,
        noAsk: 0.5,
        yesPrice: 0.5,
        noPrice: 0.5,
        result: null,
        status: 'active',
        fetchedAt: new Date(now),
      }),
      book: async () => ({
        ticker,
        requestStartedAtMs: now,
        receivedAtMs: now,
        bodyCompletedAtMs: now,
        rawResponseDigest: hash('book'),
        source: 'KALSHI_PUBLIC_REST' as const,
        timestampAuthority: 'LOCAL_RECEIPT_ONLY' as const,
        yesBids: [{ priceTicks: 5000, contractsHundredths: 1000 }],
        noBids: [{ priceTicks: 5000, contractsHundredths: 1000 }],
      }),
    },
    () => now,
  );
  let submits = 0;
  const exchange: Exchange = {
    mode: 'SIMULATION',
    async market() {
      return {
        observedAtMs: now,
        bestAskDollars: '0.5000',
        asks: [{ priceDollars: '0.5000', availableContracts: '10' }],
        bestBidDollars: '0.4500',
        bids: [{ priceDollars: '0.4500', availableContracts: '10' }],
        fee: {
          policyVersion: 'test-fees',
          sourceUrl: 'https://invalid.test/fees',
          formulaVersion: 'test-v1',
          verifiedAtMs: now,
          fingerprint: 'test-fingerprint-0000001',
          contracts: 10,
          limitPrice: 0.5,
          reservedEntryFeeCents: 2,
          reservedExitFeeCents: 3,
        },
      };
    },
    async snapshot() {
      return {
        identity: { subaccount: 1, exchangeIndex: 2, keyFingerprint: fingerprint },
        observedAtMs: now,
        authenticated: true,
        complete: true,
        historyFromMs: 0,
        cashMicros: '100000000',
        cashExact: true,
        orders: [],
        fills: [],
        settlements: [],
        positions: [],
        unexplainedCashActivity: false,
      };
    },
    async submit() {
      submits++;
      throw Error('unexpected_simulation_submit');
    },
    async cancel() {
      throw Error('unexpected_simulation_cancel');
    },
  };
  const e = new ProductionExecutor(new ProductionLedger(pool, account), exchange, () => now);
  e.accountOwnerUserId = owner;
  e.bindIndependentSimulationSource(source);
  assert.equal(await source.capture(pool), null);
  now += 1000;
  btc = 100010;
  await pool.query('UPDATE public.v13_production_account SET reconciled_at=$1 WHERE id=$2', [
    new Date(now),
    account,
  ]);
  const id = await source.capture(pool);
  assert.ok(id, 'fresh direct simulation crossing');
  return {
    prepare: () => e.prepareEntry(id),
    dispatch: (intent: string) => e.dispatch(intent),
    submits: () => submits,
  };
}
test('inert Flex shadow: authenticated START, lease witness, real PREPARE and locked FINAL cannot submit', async (t) => {
  Object.assign(process.env, {
    STRATA_TEST_FLEX_SHADOW_SHA: sha,
    RAILWAY_GIT_COMMIT_SHA: sha,
    STRATA_OFFLINE_ORDERS_DISABLED: 'true',
    LIVE_EXECUTION_ENABLED: 'false',
    V13_PRODUCTION_EXECUTION_ENABLED: 'false',
    FORWARD_TEST_PRODUCTION_WORKER_ENABLED: 'false',
  });
  await schema();
  await prepareAttempt();
  const s = await ownerServer();
  try {
    await t.test('unapproved V3, missing grant and attempted execution authority refuse', async () => {
      assert.throws(
        () => rejectUnapprovedFlex('DIRECT_CHAMPION_FLEX_ALL_IN_V1'),
        /flex_execution_not_authorized/,
      );
      rejectUnapprovedFlex('DIRECT_CHAMPION_IOC_V2:SCOUT=520000:CONFIRM=530000:NATIVE_ZERO=1');
      await assert.rejects(seedShadow('authority'), { code: '23514' });
      assert.equal((await s.call()).reason, 'flex_shadow_permission_changed');
      assert.equal(s.claims(), 0);
    });
    for (const kind of ['revoked', 'wrong-stake', 'wrong-release', 'stale'] as const) {
      await t.test(kind + ' synthetic grant cannot claim', async () => {
        await seedShadow(kind);
        assert.equal((await s.call()).reason, 'flex_shadow_permission_changed');
        assert.equal(s.claims(), 0);
        await pool.query('TRUNCATE private.strata_champion_flex_active_run_v3');
      });
    }
    await seedShadow('ok');
    await t.test('different session and owner fail before claim', async () => {
      assert.equal((await s.call(randomUUID())).reason, 'flex_shadow_permission_changed');
      assert.equal((await s.call(randomUUID(), randomUUID())).ok, false);
      assert.equal(s.claims(), 0);
    });
    const results = await Promise.all([s.call(), s.call()]);
    assert.equal(results.filter((x) => x.ok).length, 1, JSON.stringify(results.map((x) => x.reason)));
    assert.equal(s.claims(), 1);
    const witness = (
      await pool.query(`SELECT payload->>'pin' AS pin FROM public.v13_production_observation
      WHERE kind='FLEX_SHADOW_CLAIM_V3'`)
    ).rows;
    assert.equal(witness.length, 1);
    assert.match(witness[0].pin, /^[0-9a-f]{64}$/);
    assert.equal((await s.call()).ok, false);
    assert.equal(s.claims(), 1);
    await t.test('PREPARE refuses changed owner epoch or missing offline fence', async () => {
      const f = await simulate('WRONG');
      delete process.env.STRATA_TEST_FLEX_SHADOW_SHA;
      try {
        await assert.rejects(f.prepare(), /flex_shadow_pin_withdrawn/);
      } finally {
        process.env.STRATA_TEST_FLEX_SHADOW_SHA = sha;
      }
      await pool.query('UPDATE public.v13_production_account SET owner_control_epoch=3');
      await assert.rejects(f.prepare(), /flex_shadow_permission_changed/);
      await pool.query('UPDATE public.v13_production_account SET owner_control_epoch=2');
      await assert.rejects(
        readFlexShadowEntry(pool, 'PREPARE', account, owner, { cents: stake, revision: 2 }),
        /flex_shadow_permission_changed/,
      );
      delete process.env.STRATA_TEST_FLEX_SHADOW_SHA;
      try {
        await assert.rejects(
          readFlexShadowEntry(pool, 'PREPARE', account, owner, { cents: stake, revision: 1 }),
          /requires_offline_disposable/,
        );
      } finally {
        process.env.STRATA_TEST_FLEX_SHADOW_SHA = sha;
      }
      assert.equal(f.submits(), 0);
    });
    await t.test(
      'same inert receipt reaches locked FINAL once with no adapter and no remaining reserve',
      async () => {
        const f = await simulate('VALID'),
          id = await f.prepare();
        const row = (
          await pool.query('SELECT state,decision FROM public.v13_production_intent WHERE id=$1', [id])
        ).rows[0];
        assert.equal(row.state, 'PREPARED');
        assert.equal(row.decision.flexShadow, witness[0].pin);
        assert.equal(row.decision.configuredStakeCents, stake);
        assert.equal(await f.prepare(), id);
        await assert.rejects(f.dispatch(id), /flex_shadow_locked_final_no_transport/);
        await f.dispatch(id);
        assert.equal(f.submits(), 0);
        const proof = await pool.query(
          `SELECT a.reserved_micros,i.state,i.terminal,o.kind FROM public.v13_production_intent i
       JOIN public.v13_production_account a ON a.id=i.account_id
       JOIN public.v13_production_observation o ON o.account_id=i.account_id AND o.payload->>'id'=i.id
       WHERE i.id=$1 AND o.kind IN ('PROVEN_NOT_POSTED','POST_ATTEMPT','POST_UNCERTAIN')`,
          [id],
        );
        assert.deepEqual(proof.rows, [
          { reserved_micros: '0', state: 'BLOCKED', terminal: true, kind: 'PROVEN_NOT_POSTED' },
        ]);
      },
    );
    await t.test('withdrawn pin and rotated lease fail closed between PREPARE and FINAL', async () => {
      const f = await simulate('ROTATE'),
        id = await f.prepare();
      delete process.env.STRATA_TEST_FLEX_SHADOW_SHA;
      try {
        await assert.rejects(f.dispatch(id), /flex_shadow_dispatch_unavailable/);
      } finally {
        process.env.STRATA_TEST_FLEX_SHADOW_SHA = sha;
      }
      await pool.query('UPDATE private.kalshi_account_worker_lease SET fencing_token=fencing_token+1');
      await assert.rejects(f.dispatch(id), /flex_shadow_claim_changed/);
      assert.equal(f.submits(), 0);
      assert.equal(
        (await pool.query('SELECT reserved_micros FROM public.v13_production_account')).rows[0]
          .reserved_micros,
        '0',
      );
    });
  } finally {
    s.close();
  }
});
