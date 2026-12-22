import { flexReceiptInspection } from '../../direct-review/flexReceiptInspection';
import pg from 'pg';
import type { TestContext } from 'node:test';
import { createDatabaseUserScopePort } from './userScopeDatabase';
import { reviewApp } from '../../direct-review/service';
import { retainedDiagnostic, policyDigest } from '../strata/directRoundingReviewEvidence';
declare const __STRATA_OFFLINE_OWNER_CHAIN__: boolean;
const sufficient = process.env.STRATA_TEST_LIMITED_BUDGET === 'false';
const chain = typeof __STRATA_OFFLINE_OWNER_CHAIN__ !== 'undefined' && __STRATA_OFFLINE_OWNER_CHAIN__;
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
const stake = chain ? Number(process.env.STRATA_TEST_OWNER_CHAIN_CENTS) : 500,
  policy = 'unchanged-offline-predecessor',
  cash = hash('fixture ledger'),
  next = hash('candidate'),
  firstSaved = randomUUID();
let saved = firstSaved;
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
   4500,$6,$7,$8,$9,5000,5000,'test-fees','https://invalid.test/fees','test-v1',$5) RETURNING *`,
    [
      policy,
      account,
      V13_ENTRY_POLICY_VERSION,
      owner,
      hash('synthetic review'),
      chain ? 3000 : 500,
      chain ? 3100 : 550,
      chain && sufficient ? 3000 : 1000,
      chain && sufficient ? 4500 : 2000,
    ],
  );
  policyHash = computeV13LiveMoneyPolicyHash(decodePolicy(p.rows[0]));
  await pool.query('UPDATE public.v13_live_money_policy SET policy_hash=$1 WHERE id=$2', [policyHash, policy]);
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
    [account, chain ? 3000 : stake],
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
   VALUES($1,$2,$3,$4,$5,$6,$7,$15,1,$8,$9,$10,$11,clock_timestamp()) RETURNING *)
  INSERT INTO private.strata_champion_flex_transition_v3
    (nonce,account_id,owner_id,release_sha,owner_session_digest,cash_evidence_digest,decision_digest,
    prior_policy_id,next_policy_id,prior_stake_revision,control_epoch,stake_cents,prior_fee_model_id,next_fee_model_id,
    prior_policy_hash,next_policy_hash,confirmed_at,fee_digest)
  SELECT nonce,execution_account_id,owner_user_id,release_sha,owner_session_digest,$12,$13,previous_policy_id,
    'class-flex-v3-'||release_sha||'-'||$13,configured_stake_revision,1,stake_cents,gen_random_uuid(),gen_random_uuid(),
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
      chain ? 2 : 1,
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
  if (chain) throw Error('manual_seed_forbidden');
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

async function ownerServer(reviewer?: pg.Pool) {
  const keys = await generateKeyPair('ES256');
  const signer = (sid: string, o: string, aal = 'aal2') =>
    new SignJWT({ role: 'authenticated', session_id: sid, aal })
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
  if (reviewer) {
    const real = createDatabaseUserScopePort(pool);
    port.migrationReady = real.migrationReady;
    port.stake = real.stake;
  }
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
  // Never lend the inspection connection to a V2 path, even in this test.
  const v2Closed = new pg.Pool({ connectionString: db, max: 1 });
  v2Closed.on('connect', () => assert.fail('V2 connection requested by the restricted inspection path'));
  await v2Closed.end();
  let loseCommit = false,
    dropped = 0;
  const injected =
    reviewer &&
    new Proxy(reviewer, {
      get(target, key) {
        if (key !== 'connect') return Reflect.get(target, key);
        return async () => {
          const c = await target.connect();
          return new Proxy(c, {
            get(client, field) {
              if (field === 'query')
                return async (q: string, p?: unknown[]) => {
                  const r = await client.query(q, p);
                  if (loseCommit && q === 'COMMIT') {
                    loseCommit = false;
                    dropped++;
                    throw Error('commit_response_lost');
                  }
                  return r;
                };
              const v = Reflect.get(client, field);
              return typeof v === 'function' ? v.bind(client) : v;
            },
          });
        };
      },
    });
  const inspectionScope = {
    custodyId: custody,
    runMode: true,
    binding: {
      mode: 'OWNER_ONLY',
      projectId: randomUUID(),
      serviceId: randomUUID(),
      environmentId: randomUUID(),
      issuerRevision: sha,
      issuerSourceDigest: hash('synthetic offline service'),
      authIssuer: issuer,
      diagnostic: retainedDiagnostic,
      documentationPolicyDigest: policyDigest,
    },
  } as const;
  const inspectionApp = injected
    ? reviewApp(
        v2Closed,
        inspectionScope,
        async () => keys.publicKey,
        undefined,
        flexReceiptInspection(injected, inspectionScope),
      )
    : undefined;
  const privateServer = inspectionApp?.listen(0, '127.0.0.1');
  if (privateServer) await once(privateServer, 'listening');
  const privateAddress = privateServer?.address();
  const inspect = async (
    action: 'preview' | 'confirm',
    body: unknown,
    sid = session,
    who = owner,
    aal = 'aal2',
  ) => {
    if (!privateAddress || typeof privateAddress === 'string') throw Error('missing_review_socket');
    const r = await fetch(
      'http://127.0.0.1:' + privateAddress.port + '/rounding/direct/owner/inspection/' + action,
      {
        method: 'POST',
        redirect: 'error',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (await signer(sid, who, aal)) },
        body: JSON.stringify(body),
      },
    );
    assert.match(String(r.headers.get('cache-control')), /no-store/);
    const out = (await r.json()) as {
      ok: boolean;
      previewDigest?: string;
      reason?: string;
      reviewRecorded?: boolean | null;
      cents?: number;
      revision?: number;
      executionAuthority?: string;
    };
    if (out.ok) assert.equal(out.executionAuthority, 'NONE');
    return { status: r.status, ...out };
  };

  const lose = () => {
    loseCommit = true;
  };
  const drops = () => dropped;
  app.use(createUserExecutionRouter(requireUser, port));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  return {
    inspect,
    lose,
    drops,
    post: async (path: '/stake', body: unknown, sid: string, who: string, aal = 'aal2') => {
      const r = await fetch('http://127.0.0.1:' + addr.port + path, {
        method: 'POST',
        redirect: 'error',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (await signer(sid, who, aal)) },
        body: JSON.stringify(body),
      });
      const out = (await r.json()) as { reason?: string };
      return { status: r.status, reason: out.reason };
    },
    claims: () => claims,
    close: () => {
      privateServer?.close();
      server.close();
    },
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
        yesBids: [{ priceTicks: 5000, contractsHundredths: chain ? 10000 : 1000 }],
        noBids: [{ priceTicks: 5000, contractsHundredths: chain ? 10000 : 1000 }],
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
        asks: [{ priceDollars: '0.5000', availableContracts: chain ? '100' : '10' }],
        bestBidDollars: '0.4500',
        bids: [{ priceDollars: '0.4500', availableContracts: chain ? '100' : '10' }],
        fee: {
          policyVersion: 'test-fees',
          sourceUrl: 'https://invalid.test/fees',
          formulaVersion: 'test-v1',
          verifiedAtMs: now,
          fingerprint: 'test-fingerprint-0000001',
          contracts: chain ? Math.floor(stake / 50) : 10,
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
  if (chain) {
    assert.ok(stake === 2001 || stake === 2503);
    return runChain(t);
  }
  await prepareAttempt();
  const s = await ownerServer();
  try {
    await t.test('unapproved V3, missing grant and attempted execution authority refuse', async () => {
      assert.throws(() => rejectUnapprovedFlex('DIRECT_CHAMPION_FLEX_ALL_IN_V1'), /flex_execution_not_authorized/);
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
        const row = (await pool.query('SELECT state,decision FROM public.v13_production_intent WHERE id=$1', [id]))
          .rows[0];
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
        (await pool.query('SELECT reserved_micros FROM public.v13_production_account')).rows[0].reserved_micros,
        '0',
      );
    });
  } finally {
    s.close();
  }
});

// Disposable PG17 only. Existing private registries keep their forced RLS,
// immutable triggers and no-execution constraints. The test reviewer never
// gains access to them, the application's DB role or the worker.
async function chainSetup() {
  await pool.query(`BEGIN;
 DO $$BEGIN IF current_user<>'v13_test' OR session_user<>current_user OR current_database() !~ '^v13_disposable_[0-9]+$'
    OR inet_server_addr() IS DISTINCT FROM '127.0.0.1'::inet OR inet_client_addr() IS DISTINCT FROM '127.0.0.1'::inet
    THEN RAISE EXCEPTION 'disposable_only'; END IF; END$$;
 CREATE TABLE IF NOT EXISTS private.provider_connections(bot_eligible boolean);
 CREATE TABLE IF NOT EXISTS public.v13_shared_preset(id text);
 CREATE TABLE IF NOT EXISTS private.strata_owner_sha_approvals(approval_id uuid,execution_account_id text,owner_user_id uuid,revoked_at timestamptz);
 ALTER TABLE public.strata_configured_stake ADD COLUMN IF NOT EXISTS risk_preset_id text,
   ADD COLUMN IF NOT EXISTS risk_preset_revision integer, ADD COLUMN IF NOT EXISTS risk_capital_cents integer;
 CREATE ROLE owner_chain_reviewer LOGIN NOINHERIT NOBYPASSRLS NOSUPERUSER;
 CREATE ROLE owner_chain_writer NOLOGIN NOINHERIT NOBYPASSRLS NOSUPERUSER;
 CREATE SCHEMA owner_fixture;
 REVOKE ALL ON SCHEMA owner_fixture FROM PUBLIC;
 GRANT USAGE ON SCHEMA owner_fixture TO owner_chain_writer,owner_chain_reviewer;
 CREATE TABLE owner_fixture.custody(account text PRIMARY KEY,owner uuid NOT NULL,slot uuid UNIQUE NOT NULL,
   sha text NOT NULL,valid_before timestamptz NOT NULL,revoked boolean NOT NULL DEFAULT false,
   lock_only boolean NOT NULL DEFAULT false CHECK(NOT lock_only));
 CREATE TABLE owner_fixture.saved(account text NOT NULL,owner uuid NOT NULL,cents integer NOT NULL CHECK(cents>=500),
   revision bigint NOT NULL CHECK(revision>1),sid text NOT NULL,save_xid xid8 NOT NULL,epoch bigint NOT NULL,sha text NOT NULL,
   policy text NOT NULL,fee text NOT NULL,signer text NOT NULL,financial uuid NOT NULL,slot uuid NOT NULL,
   lease_token bigint NOT NULL,nonce uuid PRIMARY KEY, valid_before timestamptz NOT NULL,
   execution_authority boolean NOT NULL DEFAULT false CHECK(execution_authority IS FALSE),UNIQUE(account,revision));
 CREATE TABLE owner_fixture.review(request uuid PRIMARY KEY,nonce uuid UNIQUE NOT NULL REFERENCES owner_fixture.saved,
   receipt uuid UNIQUE NOT NULL,revision bigint NOT NULL,cents int NOT NULL,sid text NOT NULL,slot uuid NOT NULL,
   save_xid xid8 NOT NULL,issue_xid xid8 NOT NULL,start_before timestamptz NOT NULL,
   execution_authority boolean NOT NULL DEFAULT false CHECK(execution_authority IS FALSE));
 CREATE TRIGGER immutable BEFORE DELETE OR UPDATE ON owner_fixture.saved FOR EACH ROW
  EXECUTE FUNCTION private.strata_flex_closed_registry_immutable_v3();
 CREATE TRIGGER immutable BEFORE DELETE OR UPDATE ON owner_fixture.review FOR EACH ROW
  EXECUTE FUNCTION private.strata_flex_closed_registry_immutable_v3();
 REVOKE ALL ON ALL TABLES IN SCHEMA owner_fixture FROM PUBLIC;
 ALTER TABLE owner_fixture.review ENABLE ROW LEVEL SECURITY;
 ALTER TABLE owner_fixture.review FORCE ROW LEVEL SECURITY;
 CREATE POLICY inert ON owner_fixture.review FOR INSERT TO owner_chain_writer WITH CHECK(NOT execution_authority);
 GRANT INSERT ON owner_fixture.review TO owner_chain_writer;
 GRANT SELECT,UPDATE(lock_only) ON owner_fixture.custody TO owner_chain_writer;
 CREATE VIEW owner_fixture.ready WITH(security_barrier=true) AS
 SELECT x.*,r.request_id,r.expires_at,a.reconciled_at, a.evidence_digest AS cash, false AS lock_only,
   t.next_policy_id AS proposal_id,t.next_policy_hash AS proposal_hash,t.next_fee_model_id AS proposal_model,st.challenge_digest AS challenge
 FROM owner_fixture.saved x
 JOIN public.v13_production_account a ON a.id=x.account AND a.owner_user_id=x.owner
 JOIN public.v13_live_money_policy p ON p.id=a.policy_id AND p.execution_account_id=a.id AND p.policy_hash=x.policy
 JOIN public.strata_configured_stake s ON s.execution_account_id=x.account AND s.configured_stake_cents=x.cents
    AND s.revision=x.revision AND s.xmin=x.save_xid::xid
 JOIN private.strata_owner_arm_attempt r ON r.execution_account_id=x.account AND r.owner_user_id=x.owner
 JOIN private.strata_champion_flex_ready_v3 b ON b.request_id=r.request_id AND b.saved_receipt_id=x.nonce
 JOIN private.strata_champion_flex_transition_v3 t ON t.nonce=x.nonce
 JOIN private.strata_champion_flex_staged_receipt_v3 st ON st.nonce=t.nonce
 JOIN private.kalshi_account_worker_lease w ON w.execution_account_id=a.id AND w.owner_user_id=x.owner
 WHERE r.state='READY' AND r.control_epoch=a.owner_control_epoch AND r.control_epoch=x.epoch+1
   AND b.control_epoch=r.control_epoch AND b.owner_id=x.owner AND b.account_id=x.account
   AND st.execution_account_id=x.account AND st.owner_user_id=x.owner AND st.release_sha=x.sha AND st.custody_id=x.slot
   AND t.account_id=x.account AND t.owner_id=x.owner AND t.release_sha=x.sha AND t.control_epoch=x.epoch AND st.control_epoch=x.epoch
   AND st.owner_session_digest=x.sid AND t.owner_session_digest=x.sid AND st.stake_cents=x.cents AND t.stake_cents=x.cents
   AND st.configured_stake_revision=x.revision AND t.prior_stake_revision=x.revision
   AND st.previous_policy_hash=x.policy AND t.prior_policy_hash=x.policy AND t.prior_policy_id=p.id AND st.previous_policy_id=p.id
   AND st.transition_xid=t.transition_xid AND t.transition_xid<>pg_current_xact_id()
   AND st.fee_artifact_digest=x.fee AND t.fee_digest=x.fee AND t.next_fee_model_id=b.fee_model_id
   AND t.next_policy_hash=b.policy_hash AND t.cash_evidence_digest=a.evidence_digest
   AND st.accepted_at<=t.confirmed_at AND t.confirmed_at<=r.created_at
   AND NOT t.execution_authority AND NOT st.execution_authority
   AND a.commissioned AND a.cash_precision_verified AND a.subaccount=1 AND a.exchange_index=2
   AND b.owner_session_digest=x.sid AND b.stake_cents=x.cents AND b.stake_revision=x.revision+1
   AND r.release_commit_sha=x.sha AND b.release_sha=x.sha AND a.key_fingerprint=x.signer
   AND x.signer=r.final_key_fingerprint AND x.policy=r.final_policy_hash AND x.fee=r.final_fee_digest
   AND x.fee=a.fee_artifact_digest AND b.fee_digest=x.fee AND p.state='APPROVED' AND r.final_stake_cents=x.cents
   AND NOT x.execution_authority AND NOT b.execution_authority AND a.execution_enabled AND NOT a.kill_switch
   AND a.blocked_reason IS NULL AND a.reserved_micros=0 AND a.cash_micros>=x.cents::bigint*10000
   AND w.state='released' AND NOT w.arm_requested AND NOT w.account_kill AND w.fencing_token=x.lease_token
   AND w.financial_account_id=x.financial AND w.credential_fingerprint=x.signer;
 -- Restricted test-only writer can insert an inert projection in the same
 -- serializable transaction as its review. The login has no registry access.
 GRANT USAGE ON SCHEMA private TO owner_chain_writer;
 GRANT INSERT(receipt_id,request_id,account_id,owner_id,control_epoch,release_sha,policy_id,policy_hash,saved_receipt_id,
   stake_revision,stake_cents,fee_model_id,fee_digest,cash_digest,owner_session_digest,custody_id,issued_at,start_by)
   ON private.strata_champion_flex_active_run_v3 TO owner_chain_writer;
 CREATE POLICY insert_inert ON private.strata_champion_flex_active_run_v3 FOR INSERT TO owner_chain_writer
   WITH CHECK (execution_authority IS FALSE AND revoked_at IS NULL AND session_user='owner_chain_reviewer'
               AND current_database() ~ '^v13_disposable_[0-9]+$' AND inet_server_addr()='127.0.0.1'::inet);
 CREATE VIEW owner_fixture.account_lock WITH(security_barrier=true) AS
   SELECT id,owner_user_id,false AS lock_only FROM public.v13_production_account;
 CREATE VIEW owner_fixture.attempt WITH(security_barrier=true) AS SELECT execution_account_id,owner_user_id,request_id FROM private.strata_owner_arm_attempt;
 GRANT SELECT ON owner_fixture.attempt TO owner_chain_writer;
 GRANT SELECT,UPDATE(lock_only) ON owner_fixture.account_lock,owner_fixture.ready TO owner_chain_writer;
 -- Limit join planning for this single fixture function. No global GUC or
 -- timeout change. All original proof, lock and clock predicates still apply.
 CREATE FUNCTION owner_fixture.review_one(subject uuid,attempt uuid,sess text,expiry bigint,build text,bound_slot uuid,expected text)
 RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog SET row_security=on SET join_collapse_limit=1 AS $f$
 DECLARE v record; expires timestamptz; now_at timestamptz; ticket uuid:=gen_random_uuid(); preview text;
 BEGIN
   IF session_user<>'owner_chain_reviewer' OR current_user<>'owner_chain_writer' OR expiry IS NULL OR
     current_database() !~ '^v13_disposable_[0-9]+$' OR inet_server_addr() IS DISTINCT FROM '127.0.0.1'::inet OR
     inet_client_addr() IS DISTINCT FROM '127.0.0.1'::inet OR current_setting('transaction_isolation')<>'serializable' THEN RETURN NULL; END IF;
   PERFORM a.id FROM owner_fixture.account_lock a WHERE a.owner_user_id=subject AND
    EXISTS(SELECT FROM owner_fixture.attempt v0 WHERE v0.request_id=attempt AND v0.execution_account_id=a.id AND v0.owner_user_id=subject)
    FOR SHARE OF a;
   IF NOT FOUND THEN RETURN NULL; END IF;
   SELECT x.*,c.valid_before AS slot_expiry INTO STRICT v FROM owner_fixture.ready x JOIN owner_fixture.custody c
    ON c.account=x.account AND c.owner=x.owner AND c.sha=x.sha AND c.slot=x.slot
    WHERE x.request_id=attempt AND x.owner=subject AND x.sid=sess AND x.sha=build AND NOT c.revoked
      AND x.slot=bound_slot AND x.save_xid<>pg_current_xact_id() FOR SHARE OF x,c;
   now_at:=clock_timestamp();
   expires:=least(v.valid_before,v.expires_at,v.slot_expiry,to_timestamp(expiry/1000.0),v.reconciled_at+interval '5 seconds');
   IF v.reconciled_at IS NULL OR v.reconciled_at>now_at OR expires<=now_at THEN RETURN NULL; END IF;
   preview:=encode(sha256(convert_to(jsonb_build_array('FLEX_NON_EXECUTING_REVIEW_V1',v.account,v.owner,
    v.request_id,v.nonce,v.slot,v.sid,v.epoch,v.sha,v.lease_token,v.save_xid::text,v.policy,v.fee,v.signer,
    v.financial,v.cents,v.revision,v.proposal_id,v.proposal_hash,v.proposal_model,v.cash,v.challenge,
    extract(epoch FROM v.reconciled_at),extract(epoch FROM v.slot_expiry),extract(epoch FROM v.expires_at))::text,'UTF8')),'hex');
   IF expected IS NOT NULL THEN
    IF preview IS DISTINCT FROM expected THEN RETURN NULL; END IF;
    INSERT INTO owner_fixture.review(request,nonce,receipt,revision,cents,sid,slot,save_xid,issue_xid,start_before)
     VALUES(attempt,v.nonce,ticket,v.revision,v.cents,v.sid,v.slot,v.save_xid,pg_current_xact_id(),expires)
     ON CONFLICT DO NOTHING;
    IF NOT FOUND THEN RETURN NULL; END IF;
    INSERT INTO private.strata_champion_flex_active_run_v3
      (receipt_id,request_id,account_id,owner_id,control_epoch,release_sha,policy_id,policy_hash,saved_receipt_id,
       stake_revision,stake_cents,fee_model_id,fee_digest,cash_digest,owner_session_digest,custody_id,issued_at,start_by)
      VALUES(ticket,attempt,v.account,subject,v.epoch+1,v.sha,v.proposal_id,v.proposal_hash,v.nonce,
       v.revision+1,v.cents,v.proposal_model,v.fee,v.cash,sess,bound_slot,clock_timestamp(),expires);
    IF expires<=clock_timestamp() THEN RAISE EXCEPTION 'inert_review_expired'; END IF;
   END IF;
   RETURN jsonb_build_object('recorded',expected IS NOT NULL,'requestId',attempt,'executionAuthority',false,
     'cents',v.cents,'revision',v.revision,'previewDigest',preview);
 END $f$;
 ALTER FUNCTION owner_fixture.review_one(uuid,uuid,text,bigint,text,uuid,text) OWNER TO owner_chain_writer;
 REVOKE ALL ON FUNCTION owner_fixture.review_one(uuid,uuid,text,bigint,text,uuid,text) FROM PUBLIC;
 GRANT EXECUTE ON FUNCTION owner_fixture.review_one(uuid,uuid,text,bigint,text,uuid,text) TO owner_chain_reviewer;
 COMMIT`);
  await pool.query(
    "INSERT INTO owner_fixture.custody(account,owner,slot,sha,valid_before) VALUES($1,$2,$3,$4,clock_timestamp()+interval '90 seconds')",
    [account, owner, custody, sha],
  );
  const u = new URL(db!);
  u.username = 'owner_chain_reviewer';
  const issuerPool = new pg.Pool({ connectionString: u.toString(), max: 2 });
  after(() => issuerPool.end());
  const p = await issuerPool.query(`SELECT session_user=current_user AND current_user='owner_chain_reviewer'
   AND NOT has_schema_privilege('private','USAGE') AND NOT has_table_privilege('owner_fixture.review','INSERT,SELECT,UPDATE,DELETE')
   AND NOT has_table_privilege('owner_fixture.ready','SELECT') AS isolated`);
  assert.equal(p.rows[0].isolated, true);
  return issuerPool;
}

async function runChain(t: TestContext) {
  const reviewer = await chainSetup(),
    server = await ownerServer(reviewer);
  try {
    const save = (cents: number, revision: number, who: string = owner, aal = 'aal2') =>
      server.post('/stake', { configuredStakeCents: cents, revision }, session, who, aal);
    await t.test(
      'existing authenticated SAVE commits the amount, revision and AAL2 session together',
      async () => {
        assert.equal((await save(stake, 1, owner, 'aal1')).status, 401);
        assert.notEqual((await save(stake, 1, randomUUID())).status, 200);
        assert.notEqual((await save(stake, 0)).status, 200);
        assert.equal((await pool.query('SELECT 1 FROM owner_fixture.saved')).rowCount, 0);
        const result = await save(stake, 1);
        assert.equal(result.status, 200, 'save_' + result.reason);
        const r = await pool.query(
          `SELECT x.nonce,x.revision::int AS rev,x.cents,x.sid=sid_test.expected AS same,
      x.save_xid::xid=s.xmin AND x.save_xid::xid=v.xmin AS atomic, NOT x.execution_authority AS inert
      FROM owner_fixture.saved x JOIN public.strata_configured_stake s ON s.execution_account_id=x.account
      JOIN public.v13_production_observation v ON v.account_id=x.account AND v.kind='OWNER_STAKE_RELEASE_INVALIDATED'
      CROSS JOIN (SELECT $1::text AS expected) sid_test WHERE x.owner=$2 AND x.account=$3`,
          [sessionDigest, owner, account],
        );
        assert.equal(r.rowCount, 1);
        saved = r.rows[0].nonce;
        assert.deepEqual(r.rows[0], { nonce: saved, rev: 2, cents: stake, same: true, atomic: true, inert: true });
        assert.equal((await save(stake, 1)).status, 409);
      },
    );
    await prepareAttempt();
    const doPreview = () => server.inspect('preview', { requestId });
    const checkEmpty = async () => {
      assert.equal((await pool.query('SELECT 1 FROM owner_fixture.review')).rowCount, 0);
      assert.equal((await pool.query('SELECT 1 FROM private.strata_champion_flex_active_run_v3')).rowCount, 0);
      assert.equal(server.claims(), 0);
    };
    await t.test(
      'separate private service requires exact owner, AAL2, session and server-owned request scope',
      async () => {
        assert.equal((await server.inspect('preview', { requestId }, session, owner, 'aal1')).status, 401);
        assert.equal((await server.inspect('preview', { requestId }, session, randomUUID())).status, 403);
        assert.equal((await server.inspect('preview', { requestId }, randomUUID())).status, 403);
        assert.equal((await server.inspect('preview', { requestId, stakeCents: stake })).status, 403);
        assert.equal((await server.inspect('preview', { requestId: randomUUID() })).status, 403);
        await checkEmpty();
        assert.throws(
          () => rejectUnapprovedFlex('DIRECT_CHAMPION_FLEX_ALL_IN_V1'),
          /flex_execution_not_authorized/,
        );
      },
    );
    const checkAge = async (label: string) => {
      const q = await pool.query(
        'SELECT floor(1000*extract(epoch FROM (clock_timestamp()-reconciled_at)))::int age FROM public.v13_production_account',
      );
      console.log('RCLK', label, q.rows[0].age);
    };
    await checkAge('initial');
    const initial = await doPreview();
    assert.equal(initial.status, 200, 'initial_preview');
    assert.equal(initial.reviewRecorded, false);
    assert.equal(initial.cents, stake);
    assert.equal(initial.revision, 2);
    assert.match(initial.previewDigest ?? '', /^[a-f0-9]{64}$/);
    const confirmation = 'REVIEW_SAVED_STAKE_ONLY_NO_EXECUTION';
    const old = { requestId, previewDigest: initial.previewDigest, confirmation };
    await t.test(
      'preview cannot authorize another session, a different revocation window or a substituted amount',
      async () => {
        assert.equal((await server.inspect('confirm', old, randomUUID())).status, 403);
        assert.equal((await server.inspect('confirm', { ...old, confirmation: 'OTHER' })).status, 403);
        assert.equal((await server.inspect('confirm', { ...old, stakeCents: stake + 1 })).status, 403);
        assert.equal((await server.inspect('confirm', { ...old, previewDigest: hash('wrong') })).status, 403);
        await pool.query('UPDATE owner_fixture.custody SET revoked=true');
        assert.equal((await server.inspect('confirm', old)).status, 403);
        await pool.query(
          "UPDATE owner_fixture.custody SET revoked=false,valid_before=valid_before-interval '1 second'",
        );
        assert.equal((await server.inspect('confirm', old)).status, 403);
        await checkEmpty();
      },
    );
    await checkAge('replacement');
    const current = await doPreview();
    assert.equal(current.status, 200, 'updated_preview');
    assert.notEqual(current.previewDigest, initial.previewDigest);
    const cmd = { requestId, previewDigest: current.previewDigest, confirmation };
    await t.test('the second write failing rolls the independent review back atomically', async () => {
      await pool.query(`CREATE FUNCTION owner_fixture.reject_projection() RETURNS trigger LANGUAGE plpgsql AS $$
         BEGIN RAISE EXCEPTION 'injected_inert_failure'; END$$;
         REVOKE ALL ON FUNCTION owner_fixture.reject_projection() FROM PUBLIC;
         CREATE TRIGGER injected_failure BEFORE INSERT ON private.strata_champion_flex_active_run_v3 FOR EACH ROW
          EXECUTE FUNCTION owner_fixture.reject_projection()`);
      try {
        assert.equal((await server.inspect('confirm', cmd)).status, 403);
        await checkEmpty();
      } finally {
        await pool.query('DROP TRIGGER injected_failure ON private.strata_champion_flex_active_run_v3');
      }
    });
    await t.test(
      'the issuing login cannot read or write tables or grant authority; the scoped writer can only insert inert data',
      async () => {
        assert.equal(
          (
            await reviewer.query(`SELECT NOT has_schema_privilege('private','USAGE') AND NOT has_table_privilege('owner_fixture.review','SELECT,INSERT,UPDATE,DELETE')
       AND NOT has_table_privilege('owner_fixture.ready','SELECT') AND
       (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='owner_fixture'
         AND has_function_privilege(p.oid,'EXECUTE'))=1 AS isolated`)
          ).rows[0].isolated,
          true,
        );
        const x = await pool.query(`SELECT NOT rolcanlogin AND NOT rolsuper AND NOT rolbypassrls AND NOT rolinherit
       AND NOT has_column_privilege(rolname,'private.strata_champion_flex_active_run_v3','execution_authority','INSERT')
       AND NOT has_table_privilege(rolname,'private.strata_champion_flex_active_run_v3','SELECT,DELETE,UPDATE,TRUNCATE')
       AND EXISTS(SELECT FROM pg_constraint WHERE conname='flex_active_installed_inert' AND convalidated) AS limited
       FROM pg_roles WHERE rolname='owner_chain_writer'`);
        assert.equal(x.rows[0].limited, true);
      },
    );
    await checkAge('confirm');
    await t.test(
      'one scoped receipt survives concurrency or lost COMMIT response without a manual seed',
      async () => {
        assert.equal((await server.call()).ok, false);
        if (process.env.STRATA_TEST_LOST_CONFIRM === 'true') {
          server.lose();
          const ambiguous = await server.inspect('confirm', cmd);
          assert.equal(ambiguous.status, 503);
          assert.equal(ambiguous.reviewRecorded, null);
          assert.equal(ambiguous.reason, 'review_commit_unknown_no_retry');
          assert.equal(server.drops(), 1);
          // No automatic retry on UNKNOWN. Only the test checks the committed state.
        } else {
          const outcomes = await Promise.all([server.inspect('confirm', cmd), server.inspect('confirm', cmd)]);
          assert.deepEqual(outcomes.map((r) => r.status).sort(), [200, 403]);
          assert.equal(outcomes.filter((r) => r.reviewRecorded === true).length, 1);
          assert.equal((await server.inspect('confirm', cmd)).status, 403);
        }
        const proof = await pool.query(`SELECT u.revision::int committed,g.stake_revision::int proposal,
         u.receipt=g.receipt_id AND u.slot=g.custody_id AND u.issue_xid::xid=g.xmin AND u.sid=g.owner_session_digest
         AND u.start_before=g.start_by AND u.cents=g.stake_cents AND NOT g.execution_authority AND NOT u.execution_authority AS bound
         FROM owner_fixture.review u FULL JOIN private.strata_champion_flex_active_run_v3 g ON g.request_id=u.request`);
        assert.deepEqual(proof.rows, [{ committed: 2, proposal: 3, bound: true }]);
        assert.equal(server.claims(), 0);
      },
    );

    if (process.env.STRATA_TEST_EXPIRED_RECEIPT === 'true') {
      await t.test(
        'elapsed five-second proof cannot be reused even if custody and the prepared request still exist',
        async () => {
          await pool.query(`SELECT pg_sleep(greatest(0,extract(epoch FROM start_before-clock_timestamp()))::float8+0.025)
          FROM owner_fixture.review`);
          const prior =
            await pool.query(`SELECT u.start_before<=clock_timestamp() AND r.expires_at>clock_timestamp()
          AND r.state='READY' AND c.valid_before>clock_timestamp() AND NOT c.revoked
          AND u.start_before<=a.reconciled_at+interval '5 seconds' AS expired
          FROM owner_fixture.review u JOIN private.strata_owner_arm_attempt r ON r.request_id=u.request
          JOIN owner_fixture.custody c ON c.slot=u.slot JOIN public.v13_production_account a ON a.id=c.account`);
          assert.deepEqual(prior.rows, [{ expired: true }]);
          assert.equal((await server.call()).ok, false);
          assert.equal(server.claims(), 0);
          await checkAge('expired');
          assert.equal((await pool.query('SELECT 1 FROM public.v13_production_intent')).rowCount, 0);
          assert.equal(
            (
              await pool.query(
                "SELECT 1 FROM private.kalshi_account_worker_lease WHERE state<>'released' OR arm_requested",
              )
            ).rowCount,
            0,
          );
        },
      );
      console.log('OWNER_CHAIN_SYNTHETIC_ONLY orders=0 executionAuthority=NONE');
      return;
    }
    if (process.env.STRATA_TEST_LOST_CONFIRM === 'true') {
      assert.equal(server.claims(), 0);
      assert.equal((await pool.query('SELECT 1 FROM public.v13_production_intent')).rowCount, 0);
      console.log('OWNER_CHAIN_SYNTHETIC_ONLY orders=0 executionAuthority=NONE');
      return;
    }
    await t.test(
      'owner START and atomic lease claim cannot substitute session, revision, slot or stale STOP epoch',
      async () => {
        assert.equal((await server.call(randomUUID())).ok, false);
        assert.equal((await server.call(randomUUID(), randomUUID())).ok, false);
        for (const [breakIt, restore] of [
          ['UPDATE owner_fixture.custody SET revoked=true', 'UPDATE owner_fixture.custody SET revoked=false'],
          [
            "UPDATE owner_fixture.custody SET valid_before=clock_timestamp()-interval '1 second'",
            "UPDATE owner_fixture.custody SET valid_before=clock_timestamp()+interval '60 seconds'",
          ],
          [
            'UPDATE private.kalshi_account_worker_lease SET fencing_token=7',
            'UPDATE private.kalshi_account_worker_lease SET fencing_token=1',
          ],
          [
            'UPDATE public.v13_production_account SET owner_control_epoch=3',
            'UPDATE public.v13_production_account SET owner_control_epoch=2',
          ],
          [
            'UPDATE public.v13_production_account SET execution_enabled=false',
            'UPDATE public.v13_production_account SET execution_enabled=true',
          ],
        ]) {
          await pool.query(breakIt!);
          try {
            assert.equal((await server.call()).ok, false);
          } finally {
            await pool.query(restore!);
          }
        }
        assert.equal(server.claims(), 0);
        await checkAge('beforestart');
        const responses = await Promise.all([server.call(), server.call()]);
        await checkAge('afterstart');
        assert.equal(responses.filter((r) => r.ok).length, 1, 'start_' + responses.map((r) => r.reason).join('_'));
        assert.equal(server.claims(), 1);
        const w = await pool.query(
          `SELECT state,fencing_token::int token,arm_requested FROM private.kalshi_account_worker_lease`,
        );
        assert.deepEqual(w.rows, [{ state: 'owned', token: 2, arm_requested: true }]);
        assert.equal((await server.call()).ok, false);
        assert.equal(server.claims(), 1);
      },
    );
    if (!sufficient) {
      await t.test('original ten dollar daily loss limit still rejects a larger configured stake', async () => {
        const f = await simulate('LIMIT');
        await assert.rejects(f.prepare(), /live_money_entry_exceeds_remaining_loss_budget/);
        assert.equal(f.submits(), 0);
        assert.equal((await pool.query('SELECT 1 FROM public.v13_production_intent')).rowCount, 0);
      });
      console.log('OWNER_CHAIN_SYNTHETIC_ONLY orders=0 executionAuthority=NONE');
      return;
    }
    await t.test(
      'the same saved cents, revision and holder pin reach real simulation PREPARE and locked FINAL',
      async () => {
        const f = await simulate('BOUND'),
          id = await f.prepare();
        const r = await pool.query(
          `SELECT i.decision->>'flexShadow'=o.payload->>'pin' same,
      (i.decision->>'stakeRevision')::bigint=s.revision AND (i.decision->>'configuredStakeCents')::int=s.cents matched
      FROM public.v13_production_intent i JOIN owner_fixture.saved s ON i.account_id=s.account
      JOIN public.v13_production_observation o ON o.account_id=i.account_id AND o.kind='FLEX_SHADOW_CLAIM_V3'
      WHERE i.id=$1`,
          [id],
        );
        assert.deepEqual(r.rows, [{ same: true, matched: true }]);
        assert.equal(await f.prepare(), id);
        await assert.rejects(f.dispatch(id), /flex_shadow_locked_final_no_transport/);
        await f.dispatch(id);
        assert.equal(f.submits(), 0);
        const z = await pool.query(
          `SELECT i.state,i.terminal,a.reserved_micros::text AS reserved FROM public.v13_production_intent i JOIN public.v13_production_account a ON i.account_id=a.id WHERE i.id=$1`,
          [id],
        );
        assert.deepEqual(z.rows, [{ state: 'BLOCKED', terminal: true, reserved: '0' }]);
        const events = await pool.query(
          `SELECT kind FROM public.v13_production_observation WHERE payload->>'id'=$1 AND kind IN ('POST_ATTEMPT','POST_UNCERTAIN','PROVEN_NOT_POSTED')`,
          [id],
        );
        assert.deepEqual(events.rows, [{ kind: 'PROVEN_NOT_POSTED' }]);
      },
    );
    for (const [tag, mutation, restore] of [
      [
        'REVOKED',
        'UPDATE owner_fixture.custody SET revoked=true',
        'UPDATE owner_fixture.custody SET revoked=false',
      ],
      [
        'DISARM',
        'UPDATE private.kalshi_account_worker_lease SET arm_requested=false',
        'UPDATE private.kalshi_account_worker_lease SET arm_requested=true',
      ],
      [
        'FENCED',
        'UPDATE private.kalshi_account_worker_lease SET fencing_token=3',
        'UPDATE private.kalshi_account_worker_lease SET fencing_token=2',
      ],
      ['REVISED', 'UPDATE public.strata_configured_stake SET revision=revision+1', null],
    ] as const)
      await t.test('change before FINAL must refuse ' + tag, async () => {
        const f = await simulate(tag),
          id = await f.prepare();
        await pool.query(mutation);
        try {
          await assert.rejects(
            f.dispatch(id),
            /committed_save_or_lease_changed|flex_shadow_permission_changed|production_pinned_stake_changed_or_unproven/,
          );
          assert.equal(f.submits(), 0);
          assert.equal(
            (await pool.query('SELECT reserved_micros FROM public.v13_production_account')).rows[0]
              .reserved_micros,
            '0',
          );
        } finally {
          if (restore) await pool.query(restore);
        }
      });
    assert.equal(
      (
        await pool.query(
          "SELECT 1 FROM public.v13_production_observation WHERE kind IN ('POST_ATTEMPT','POST_UNCERTAIN')",
        )
      ).rowCount,
      0,
    );
    console.log('OWNER_CHAIN_SYNTHETIC_ONLY orders=0 executionAuthority=NONE');
  } finally {
    server.close();
  }
}
