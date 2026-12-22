// Executable only in the disposable test harness. This contract never exports or
// issues authority. Even a successful FINAL can produce only a shadow receipt.
import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { generateKeyPair, SignJWT, jwtVerify } from 'jose';
import { pool, type PoolClient } from '@workspace/db';
import { verifiedFixtureRelease } from '../../direct-review/market-reader/fixtures/verifiedFixtureRelease';
import { createStrataAccess, authenticatedArmSession, verifySupabaseAccessToken } from './supabaseAuth';
import { directAccountRoundingIdentity, DIRECT_ROUNDING_EVIDENCE_VERSION } from './directAccountRoundingEvidence';
import { ownedMarketEvidence } from './personalExchangeRead';
import {
  CLASS_HASH,
  CLASS_IOC_V2,
  CLASS_SET,
  matchesClassTerms,
  type ClassExecutionCeiling,
} from '../v13ClassIocTerms';
import { prepareVerifiedEntryFeeRepricing } from '../entryCashFeeRepricing';
import {
  planCashBoundEntry,
  pinnedEntryDepthAvailable,
  entryCashProof,
  samePinnedCashModel,
} from '../v13EntryCashRisk';
import { planV13IocEntry } from '../v13ExecutionPlanner';
import { openDecisionBrtiConnection, waitForDecisionBrti } from '../brtiDecisionPublisher';
import { parseKalshiFastBrtiTick } from '../cfBenchmarksFastReference';
import { digest, type Snapshot, type Request } from '../v13-production/types';
import { reconciliationObservation } from '../v13-production/reconciliationObservation';
import { NativeTerminalZero, nativeKey } from '../v13-production/nativeTerminalZero';
import type { DirectEvaluation } from '../v13-production/directEntrySource';

const db = process.env.V13_DISPOSABLE_DATABASE_URL;
assert.ok(
  db &&
    db === process.env.DATABASE_URL &&
    /^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/.test(db),
);
assert.equal(process.env.NODE_ENV, 'test');
assert.equal(process.env.STRATA_OFFLINE_ORDERS_DISABLED, 'true');
for (const key of [
  'LIVE_EXECUTION_ENABLED',
  'V13_PRODUCTION_EXECUTION_ENABLED',
  'FORWARD_TEST_PRODUCTION_WORKER_ENABLED',
])
  assert.equal(process.env[key], 'false');
const sha = verifiedFixtureRelease();
let now = Date.now();
const market = 'KXBTC15M-TEST',
  key = digest('synthetic execution'),
  fee = digest('synthetic fee');
const origin = 'https://synthetic.invalid';
const nonceIssuer = 'urn:fixture:committed-recross';
const variant = 'DIRECT_CHAMPION_FLEX_ALL_IN_V1';
after(() => pool.end());

function check(condition: unknown, label: string): asserts condition {
  if (!condition) throw Error(label);
}
async function atomic<T>(fn: (tx: PoolClient) => Promise<T>) {
  const tx = await pool.connect();
  try {
    await tx.query('BEGIN');
    const value = await fn(tx);
    await tx.query('COMMIT');
    return value;
  } catch (error) {
    await tx.query('ROLLBACK');
    throw error;
  } finally {
    tx.release();
  }
}

// No migrations or grants. Only the columns read by the real native check,
// and a separate inert projection for the proposed committed-state protocol.
async function setup() {
  const actual = (
    await pool.query(
      `SELECT current_user=session_user AND session_user='v13_test'
    AND current_database()=$1 AND inet_client_addr()='127.0.0.1'::inet AND inet_server_addr()='127.0.0.1'::inet
    AND inet_server_port()=$2 AND current_setting('server_version_num')::int/10000=17
    AND to_regclass('public.v13_production_account') IS NULL AND to_regnamespace('private') IS NULL AS ok`,
      [new URL(db!).pathname.slice(1), Number(new URL(db!).port)],
    )
  ).rows[0];
  assert.equal(actual.ok, true);
  await pool.query(`
    CREATE SCHEMA private;
    CREATE TABLE private.kalshi_account_worker_lease(
      execution_account_id text PRIMARY KEY, owner_user_id uuid, financial_account_id uuid, holder_id text,
      fencing_token bigint, state text, heartbeat_at timestamptz, arm_requested boolean,
      account_kill boolean, credential_fingerprint text);
    CREATE TABLE public.v13_production_position(account_id text,quantity_hundredths bigint,basis_micros bigint);
    CREATE FUNCTION private.strata_has_economic_exit_discharge(text,text)
      RETURNS boolean LANGUAGE sql IMMUTABLE AS 'SELECT false';
    CREATE TABLE public.strata_direct_entry_source(id text PRIMARY KEY,account_id text,market_ticker text,
      crossing_key text,entry_generation int,evidence_bytes text, UNIQUE(account_id,crossing_key));
    CREATE TABLE public.v13_production_observation(id text PRIMARY KEY,account_id text,
      observed_at timestamptz,kind text,digest text,payload jsonb);
    CREATE TABLE public.v13_production_intent(id text PRIMARY KEY,account_id text,kind text,
      market text,side text,policy_hash text,crossing_key text,direct_source_id text,
      state text,terminal boolean,cancel_attempted boolean,filled_hundredths bigint,reserved_micros bigint,
      exchange_order_id text,client_order_id text,evaluation_id text,created_at timestamptz,dispatch_at timestamptz,
      request jsonb,decision jsonb,fee_fingerprint text,capability_digest text);
    CREATE TABLE saved(nonce uuid PRIMARY KEY, scope jsonb NOT NULL, proof text NOT NULL,
      execution_authority boolean NOT NULL DEFAULT false CHECK(NOT execution_authority));
    CREATE FUNCTION reject_edit() RETURNS trigger LANGUAGE plpgsql AS
      'BEGIN RAISE EXCEPTION ''immutable_shadow_receipt''; END';
    CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON saved FOR EACH ROW EXECUTE FUNCTION reject_edit();
    CREATE TABLE configured(account_id text PRIMARY KEY, own uuid, revision bigint, cents int,
      policy_hash text, mode text, epoch bigint, release_sha text, credential text,
      stopped boolean, cash_micros bigint, reserved_micros bigint, evidence_digest text, observed_ms bigint,
      fee_active boolean DEFAULT true, custody_active boolean DEFAULT true);
    CREATE TABLE ready(id uuid PRIMARY KEY, nonce uuid UNIQUE REFERENCES saved, scope jsonb,
      deadline bigint, started boolean NOT NULL DEFAULT false);
    CREATE TABLE active(request_id uuid PRIMARY KEY REFERENCES ready, nonce uuid UNIQUE REFERENCES saved,
      scope jsonb, start_cash_digest text, revoked boolean NOT NULL DEFAULT false,
      execution_authority boolean NOT NULL DEFAULT false CHECK(NOT execution_authority));
    CREATE TABLE shadow_slot(account_id text, market text, original_id text UNIQUE, receipt uuid UNIQUE,
      pin text NOT NULL, reserved bigint NOT NULL CHECK(reserved>0), state text NOT NULL
      CHECK(state IN ('OBSERVED','CHECKED_WITHOUT_SUBMIT')), PRIMARY KEY(account_id,market));
  `);
}

type Mode = typeof variant | typeof CLASS_IOC_V2;
type Signal = 'SCOUT' | 'CONFIRM';
const sessionKeys = generateKeyPair('ES256'),
  proofKeys = generateKeyPair('ES256');

// Real owner/session verification with a disposable JWKS and no network.
async function asOwner<T>(owner: string, sid: string, fn: (sessionDigest: string) => Promise<T>, aal = 'aal2') {
  const pair = await sessionKeys;
  const token = await new SignJWT({ role: 'authenticated', aal, session_id: sid })
    .setProtectedHeader({ alg: 'ES256' })
    .setSubject(owner)
    .setAudience('authenticated')
    .setIssuer(origin + '/auth/v1')
    .setExpirationTime('2m')
    .sign(pair.privateKey);
  const { requireUser } = createStrataAccess({
    verifyToken: (s) => verifySupabaseAccessToken(s, { supabaseUrl: origin, keys: async () => pair.publicKey }),
    roleOf: async () => 'STANDARD',
  });
  const req = {
    socket: { destroyed: false },
    header: (k: string) => (k === 'authorization' ? 'Bearer ' + token : undefined),
  };
  const res = Object.assign(new EventEmitter(), {
    locals: {},
    status() {
      return this;
    },
    json() {
      throw Error('session_refused');
    },
  });
  let result: Promise<T> | undefined;
  await requireUser(req as never, res as never, () => {
    result = fn(authenticatedArmSession(owner).digest);
  });
  check(result, 'session_required');
  try {
    return await result;
  } finally {
    res.emit('close');
  }
}

function context(cents: number, mode: Mode, signal: Signal) {
  const account = randomUUID(),
    owner = randomUUID(),
    sid = randomUUID(),
    id = randomUUID(),
    nonce = randomUUID();
  const prior = 7,
    revision = mode === variant ? prior + 1 : prior;
  const policy = digest({ mode, account, cents, revision }),
    financial = randomUUID(),
    custody = randomUUID();
  const lease = { holderId: randomUUID(), fencingToken: '9', credentialFingerprint: key, releaseSha: sha };
  return {
    account,
    owner,
    sid,
    id,
    nonce,
    prior,
    revision,
    mode,
    signal,
    cents,
    policy,
    financial,
    custody,
    lease,
    originalId: randomUUID(),
    sourceId: randomUUID(),
    decisionId: randomUUID(),
  };
}
type Fixture = ReturnType<typeof context>;

function binding(x: Fixture, session: string) {
  return {
    ownerId: x.owner,
    accountId: x.account,
    requestId: x.id,
    nonce: x.nonce,
    custodyId: x.custody,
    controlEpoch: 10,
    releaseSha: sha,
    ownerSessionDigest: session,
    credentialFingerprint: key,
    variant: x.mode,
    priorStakeRevision: x.prior,
    stakeRevision: x.revision,
    stakeCents: x.cents,
    feeDigest: fee,
    policyHash: x.policy,
    parameterHash: CLASS_HASH,
    executionAuthority: false,
    tradePolicy: {
      requireFullDepth: true,
      maxOpenPositions: 1,
      limitCents: 4500,
      stakeCents: x.cents,
      allInCents: x.cents,
      holding: 'HOLD_TO_SETTLEMENT_V1',
      owner: x.owner,
      account: x.account,
      mode: x.mode,
      sourceEpoch: 9,
    },
    binding: { issuerRevision: sha, mode: 'OWNER_ONLY', custody: x.custody },
  };
}
type Binding = ReturnType<typeof binding>;
async function seed(x: Fixture, startingCash: string) {
  const scope = await asOwner(x.owner, x.sid, async (session) => binding(x, session));
  const proof = await new SignJWT({ commitment: digest(scope), executionAuthority: false })
    .setProtectedHeader({ alg: 'ES256' })
    .setSubject(x.owner)
    .setIssuer(nonceIssuer)
    .setAudience('shadow-only')
    .setJti(x.nonce)
    .setExpirationTime('2m')
    .sign((await proofKeys).privateKey);
  await atomic(async (tx) => {
    await tx.query('INSERT INTO saved(nonce,scope,proof) VALUES ($1,$2,$3)', [x.nonce, scope, proof]);
    await tx.query(`INSERT INTO configured VALUES($1,$2,$3,$4,$5,$6,10,$7,$8,false,45000000,0,$9,$10,true,true)`, [
      x.account,
      x.owner,
      x.revision,
      x.cents,
      x.policy,
      x.mode,
      sha,
      key,
      startingCash,
      Date.now() - 50,
    ]);
    await tx.query('INSERT INTO ready(id,nonce,scope,deadline) VALUES ($1,$2,$3,$4)', [
      x.id,
      x.nonce,
      scope,
      Date.now() + 30000,
    ]);
    await tx.query(
      `INSERT INTO private.kalshi_account_worker_lease VALUES
      ($1,$2,$3,null,8,'released',clock_timestamp(),false,false,$4)`,
      [x.account, x.owner, x.financial, key],
    );
  });
  return scope;
}

// Consume READY once, under the verified live request's synthetic session.
// Never use a mutable configured amount as an authorization or a missing-mode default.
async function start(x: Fixture, session: string) {
  return atomic(async (tx) => {
    const scope = binding(x, session);
    await tx.query('SELECT 1 FROM configured WHERE account_id=$1 FOR UPDATE', [x.account]);
    const started = await tx.query(
      `UPDATE ready SET started=true WHERE id=$1 AND nonce=$2 AND scope=$3
      AND NOT started AND deadline>$4 AND xmin IS DISTINCT FROM pg_current_xact_id_if_assigned()::xid
      RETURNING id`,
      [x.id, x.nonce, scope, Date.now()],
    );
    check(started.rowCount === 1, 'ready_changed');
    const inserted = await tx.query(
      `INSERT INTO active(request_id,nonce,scope,start_cash_digest)
      SELECT $1,$2,$3,evidence_digest FROM configured WHERE account_id=$4 RETURNING request_id`,
      [x.id, x.nonce, scope, x.account],
    );
    check(inserted.rowCount === 1, 'start_unbound');
    const candidate = await locked(tx, x, scope, undefined, 'START');
    const changed = await tx.query(
      `UPDATE private.kalshi_account_worker_lease
      SET holder_id=$2,fencing_token=fencing_token+1,state='owned',arm_requested=true,heartbeat_at=clock_timestamp()
      WHERE execution_account_id=$1 AND state='released' AND holder_id IS NULL AND NOT arm_requested
        AND NOT account_kill AND fencing_token+1=$3 RETURNING holder_id`,
      [x.account, x.lease.holderId, x.lease.fencingToken],
    );
    check(changed.rowCount === 1, 'lease_changed');
    return candidate.pin;
  });
}

async function locked(
  tx: PoolClient,
  x: Fixture,
  scope: Binding,
  priorPin: string | undefined,
  phase: 'START' | 'PREPARE' | 'FINAL',
) {
  await tx.query('SELECT 1 FROM configured WHERE account_id=$1 FOR UPDATE', [x.account]);
  const { rows } = await tx.query(
    `SELECT a.cash_micros,a.evidence_digest,t.proof,t.scope,
     g.start_cash_digest, g.request_id FROM configured a
    JOIN ready b ON b.id=$2 AND b.started
    JOIN saved t ON t.nonce=b.nonce AND t.scope=b.scope
    JOIN active g ON g.request_id=b.id AND g.nonce=b.nonce AND g.scope=b.scope
    JOIN private.kalshi_account_worker_lease w ON w.execution_account_id=a.account_id
    WHERE a.account_id=$1 AND a.own=$3 AND b.scope=$4 AND t.nonce=$5
      AND NOT t.execution_authority AND NOT g.execution_authority AND NOT g.revoked
      AND t.xmin IS DISTINCT FROM pg_current_xact_id_if_assigned()::xid
      AND ($6='START' OR g.xmin IS DISTINCT FROM pg_current_xact_id_if_assigned()::xid)
      AND a.revision=$7 AND a.cents=$8 AND a.policy_hash=$9 AND a.mode=$10
      AND a.epoch=10 AND a.release_sha=$11 AND a.credential=$12 AND NOT a.stopped
      AND a.fee_active AND a.custody_active
      AND a.observed_ms<=$16 AND a.observed_ms>$16::bigint-5000
      AND a.reserved_micros=0 AND a.cash_micros>=a.cents::bigint*10000
      AND w.owner_user_id=a.own AND w.financial_account_id=$13 AND w.credential_fingerprint=a.credential
      AND NOT w.account_kill
      AND (($6='START' AND w.holder_id IS NULL AND w.state='released' AND NOT w.arm_requested AND b.deadline>$16)
        OR ($6<>'START' AND w.holder_id=$14 AND w.fencing_token=$15 AND w.arm_requested
          AND w.state='owned' AND w.heartbeat_at BETWEEN clock_timestamp()-interval '5 seconds' AND clock_timestamp()))
    FOR UPDATE OF a,b,t,g,w`,
    [
      x.account,
      x.id,
      x.owner,
      scope,
      x.nonce,
      phase,
      scope.stakeRevision,
      scope.stakeCents,
      scope.policyHash,
      scope.variant,
      scope.releaseSha,
      scope.credentialFingerprint,
      x.financial,
      x.lease.holderId,
      x.lease.fencingToken,
      Date.now(),
    ],
  );
  const row = rows[0];
  check(
    rows.length === 1 && row && digest(scope) === digest(binding(x, scope.ownerSessionDigest)),
    'scope_changed',
  );
  const verified = await jwtVerify(row.proof, (await proofKeys).publicKey, {
    algorithms: ['ES256'],
    issuer: nonceIssuer,
    audience: 'shadow-only',
    subject: x.owner,
    requiredClaims: ['exp', 'jti'],
  });
  check(
    verified.payload.jti === x.nonce &&
      verified.payload.commitment === digest(row.scope) &&
      verified.payload.executionAuthority === false,
    'commitment_changed',
  );
  const {
    variant: mode,
    stakeCents: cents,
    stakeRevision: revision,
    priorStakeRevision: previous,
  } = row.scope as Binding;
  check(
    Number.isSafeInteger(cents) &&
      Number.isSafeInteger(previous) &&
      previous >= 1 &&
      ((mode === variant && cents >= 500 && cents <= 4500 && revision === previous + 1) ||
        (mode === CLASS_IOC_V2 && cents === 1500 && revision === previous)),
    'terms_changed',
  );
  // Commit the START observation in the identity. Later observations must be
  // independently current; requiring their digests to stay equal breaks recross.
  const pin = digest({ scope: row.scope, lease: x.lease, start: row.start_cash_digest });
  check(phase === 'START' ? row.start_cash_digest === row.evidence_digest : priorPin === pin, 'pin_changed');
  return { cents, pin, cash: row.cash_micros, evidence: row.evidence_digest };
}

function book(x: Fixture, cents: number, at: number, ask: number, depth: string, artifact = fee) {
  const evidence = {
    version: DIRECT_ROUNDING_EVIDENCE_VERSION,
    accountId: x.account,
    subaccount: 1,
    exchangeIndex: 2,
    executionCredentialFingerprint: key,
    verificationCredentialFingerprint: digest('synthetic verification'),
    documentationPolicyDigest: digest('terms'),
    scopeGeneration: 1,
    authorityIssuedAtMs: now - 10000,
    authorityExpiresAtMs: null,
    runId: x.id,
    controlEpoch: '10',
    releaseSha: sha,
    routingRulesDigest: digest('durable'),
    ownerDecisionDigest: digest(x.nonce),
    observedAtMs: at,
    expiresAtMs: at + 5000,
    balanceResponseDigest: digest(at),
    keyMetadataDigest: digest(key),
  };
  return ownedMarketEvidence({
    market,
    side: 'YES',
    bookPayload: {
      orderbook_fp: { yes_dollars: [['0.4400', '100']], no_dollars: [[(1 - ask).toFixed(4), depth]] },
    },
    seriesPayload: {
      series: { ticker: 'KXBTC15M', exchange_index: 2, fee_type: 'quadratic', fee_multiplier: '1' },
    },
    marketPayload: {
      market: {
        ticker: market,
        event_ticker: market + '-EVENT',
        exchange_index: 2,
        status: 'active',
        price_level_structure: 'deci_cent',
        price_ranges: [{ start: '0.0000', end: '1.0000', step: '0.0010' }],
        close_time: new Date(now + 300000).toISOString(),
        expiration_time: new Date(now + 360000).toISOString(),
        latest_expiration_time: new Date(now + 360000).toISOString(),
        expected_expiration_time: new Date(now + 360000).toISOString(),
      },
    },
    eventPayload: {
      event: {
        event_ticker: market + '-EVENT',
        series_ticker: 'KXBTC15M',
        exchange_index: 2,
        fee_type_override: null,
        fee_multiplier_override: null,
      },
    },
    seriesChangesPayload: { series_fee_change_arr: [], cursor: '' },
    eventChangesPayload: { event_fee_changes: [], cursor: '' },
    observedAtMs: at,
    nowMs: Date.now(),
    configuredStakeCents: cents,
    policyVersion: 'standing',
    sourceUrl: 'https://kalshi.com/fees',
    formulaVersion: 'quadratic',
    artifactDigest: artifact,
    policyHash: x.policy,
    verifiedAtMs: at,
    directRounding: { evidence, currentScope: directAccountRoundingIdentity(evidence)! },
  });
}

// Pricing projection only. The existing V2 class shape is used exclusively
// to validate market, fee and price invariants. It cannot authorize Flex.
function project(x: Fixture, cents: number, b: ReturnType<typeof book>, observedOffer: number) {
  const { fee: terms, asks, bestAskDollars } = b;
  check(
    [b.observedAtMs, terms.verifiedAtMs].every((at) => at <= Date.now() && Date.now() - at <= 5000),
    'book_age',
  );
  const risk = terms.cashRisk;
  check(
    risk?.version === 'DIRECT_CENTICENT_FRAGMENTS_V1' &&
      risk.gridEvidence &&
      risk.policyHash === x.policy &&
      risk.artifactDigest === fee &&
      risk.roundingEvidence &&
      risk.roundingEvidence.expiresAtMs > Date.now(),
    'terms_changed',
  );
  const cap = x.signal === 'SCOUT' ? 520000 : 530000;
  const ceiling: ClassExecutionCeiling = {
    version: CLASS_IOC_V2,
    signal: x.signal,
    observedOffer,
    executionCeilingMicros: cap,
    scoutMicros: 520000,
    confirmMicros: 530000,
    parameterSetId: CLASS_SET,
    parameterHash: CLASS_HASH,
    ownerId: x.owner,
    accountId: x.account,
    policyId: 'synthetic',
    policyHash: x.policy,
    releaseSha: sha,
    runId: x.id,
    controlEpoch: '10',
    generation: 1,
    rulesDigest: digest('durable'),
    ownerDecisionDigest: digest(x.nonce),
    cashModel: risk.modelFingerprint,
  };
  check(matchesClassTerms(ceiling, x.signal, observedOffer), 'class_changed');
  const input = {
    signal: x.signal,
    direction: 'UP' as const,
    referenceOffer: observedOffer,
    maxStakeCents: cents,
    bestAskDollars,
    askLevels: asks,
    executionCeiling: ceiling,
    fee: terms,
    budgetCents: cents,
    retainQualifiedReference: true,
    holdPolicyHash: x.policy,
    sealQualifiedCeiling: true,
  };
  const incumbent = planCashBoundEntry(input);
  if (x.mode === CLASS_IOC_V2) {
    check(cents === 1500 && incumbent.ok, 'legacy_scope');
    return { ceiling, proof: incumbent.cashRisk, selected: incumbent.feeEvidence };
  }
  // Preserve the negative control: the shipped planner STILL denies a larger Flex stake.
  if (cents !== 1500)
    check(!incumbent.ok && incumbent.reason === 'direct_ceiling_scope_unproven', 'legacy_guard_changed');
  const price = cap / 1e6;
  const reprice = prepareVerifiedEntryFeeRepricing(terms, risk.gridEvidence);
  const per = reprice?.(1, price)?.cashRisk?.entryCashDebitPerContractMicros;
  check(reprice && per && per > 0, 'fee_grid');
  const count = Number((BigInt(cents) * 10000n) / BigInt(per));
  check(
    pinnedEntryDepthAvailable(bestAskDollars, asks, count, cap) &&
      asks.every((l) => Number(l.priceDollars) > price || reprice(1, Number(l.priceDollars))),
    'depth_or_cap',
  );
  const walk = planV13IocEntry({ ...input, maxContracts: count });
  check(walk.ok && walk.plan.maximumPrice === price && walk.plan.contracts === count, 'depth_walk');
  const selected = reprice(count, price);
  check(selected && samePinnedCashModel(selected, terms), 'model_changed');
  const proof = entryCashProof(selected, count, cents, x.policy);
  check(
    proof &&
      proof.limitMicros === cap &&
      proof.plannedAllInCents <= cents &&
      proof.reservedExitFeeCents === 0 &&
      Math.ceil((count * cap) / 10000) <= cents,
    'budget_changed',
  );
  return { ceiling, proof, selected };
}

test('isolated settled-zero recross, committed revision and fee-inclusive stake, no transport', async (t) => {
  await setup();
  let attempted = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    attempted++;
    throw Error('transport_forbidden');
  });
  t.mock.timers.enable({ apis: ['Date'], now });
  // Same synthetic ticker/feed mode as nativeRecrossAudit. Execution flags stay off.
  const env = {
    NODE_ENV: 'production',
    RAILWAY_GIT_COMMIT_SHA: sha,
    STRATA_LIVE_BRTI_SHA: sha,
    STRATA_LIVE_BRTI_ENABLED: 'true',
    STRATA_NATIVE_ZERO_RECROSS_ENABLED: 'true',
    STRATA_NATIVE_ZERO_RECROSS_SHA: sha,
    STRATA_CF_BRTI_SHADOW_ENABLED: 'true',
    STRATA_CF_BRTI_5HZ_SHADOW_ENABLED: 'true',
  };
  const prior = Object.entries(env).map(([k]) => [k, process.env[k]] as const);
  Object.assign(process.env, env);
  const feed = openDecisionBrtiConnection();
  t.after(() => {
    feed.close();
    for (const [k, v] of prior)
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
  });
  feed.observe({ type: 'subscribed', id: 3, msg: { sid: 9, channel: 'cfbenchmarks_value_5hz' } }, now);
  feed.observe({ type: 'cfbenchmarks_value_5hz_indexlist', id: 4, sid: 9, msg: { index_ids: ['BRTI'] } }, now);
  function frame(seq: number, dt: number, value: string) {
    t.mock.timers.tick(dt);
    const at = Date.now(),
      f = {
        type: 'cfbenchmarks_value_5hz',
        seq,
        sid: 9,
        msg: {
          source_ts_ms: at,
          received_at: at,
          index_id: 'BRTI',
          value_usd: value,
          data: JSON.stringify({ type: 'value', id: 'BRTI', time: at, value }),
        },
      };
    feed.observe(f, at, parseKalshiFastBrtiTick(f, at));
  }
  let seq = 0;
  const identity = { subaccount: 1, exchangeIndex: 2, keyFingerprint: key };
  async function scenario(cents: number, mode: Mode = variant, signal: Signal = 'SCOUT') {
    now = Date.now() + 4500;
    const x = context(cents, mode, signal);
    const scope = await seed(x, digest('start ' + x.account));
    const pin = await asOwner(x.owner, x.sid, (s) => start(x, s));
    frame(++seq, 200, '59999');
    const firstEvent = waitForDecisionBrti(Date.now());
    frame(++seq, 300, '60013');
    const firstBrti = await firstEvent;
    const first = project(x, cents, book(x, cents, now - 4000, 0.51, '100'), 0.51);
    frame(++seq, 2000, '60004');
    frame(++seq, 2350, '59999');
    const a = waitForDecisionBrti(Date.now());
    frame(++seq, 750, '59998');
    const previous = await a;
    const b = waitForDecisionBrti(Date.now());
    frame(++seq, 1050, '60011');
    const current = await b;
    t.mock.timers.tick(150);
    assert.equal(Date.now(), now + 2300);
    const common = {
      owner_user_id: x.owner,
      account_id: x.account,
      worker_pin: x.lease,
      market_ticker: market,
      target: 60000,
      market_close_ms: now + 300000,
      signal,
    };
    const original = { ...common, id: x.sourceId, entry_offer: 0.51, brti: firstBrti };
    const decision = { source: original, executionCeiling: first.ceiling };
    const request: Request = {
      market,
      side: 'YES',
      action: 'BUY',
      contracts: first.proof.contracts,
      limitMicros: first.proof.limitMicros,
      timeInForce: 'IOC',
      reduceOnly: false,
      clientOrderId: 'v13p-' + x.originalId,
    };
    const order = { request, filledHundredths: '0', orderId: randomUUID(), terminal: true };
    const snapshot = (dt: number): Snapshot => ({
      identity,
      authenticated: true,
      complete: true,
      cashExact: true,
      orders: [order],
      positions: [],
      fills: [],
      settlements: [],
      unexplainedCashActivity: false,
      observedAtMs: now + dt,
      historyFromMs: now - 10000,
      cashMicros: '45000000',
    });
    const older = snapshot(0),
      newer = snapshot(1500),
      final = snapshot(2250);
    const gate = new NativeTerminalZero(sha, x.policy, () => true);
    const q = randomUUID(),
      r = randomUUID();
    gate.observe({ observationId: q } as never, older, now + 100);
    gate.observe({ observationId: r } as never, newer, now + 1600);
    const source = {
      ...common,
      id: x.decisionId,
      execution_environment: 'LIVE_OBSERVATION',
      brti: current,
      original_oldest_ms: now + 2000,
      entry_offer: 0.5,
      crossing_key: nativeKey(market),
      fresh_cross: true,
      qualifying_trigger: true,
    } as DirectEvaluation;
    const origin = gate.identify(source, previous);
    check(origin, 'missing_terminal_zero');
    source.native_zero = origin;
    const account = {
      id: x.account,
      owner_user_id: x.owner,
      owner_held_policy: {},
      commissioned: true,
      kill_switch: false,
      execution_enabled: true,
      blocked_reason: null,
      subaccount: 1,
      exchange_index: 2,
      kalshi_connection_id: x.financial,
      key_fingerprint: key,
      reserved_micros: '0',
      cash_micros: newer.cashMicros,
      evidence_digest: digest(newer),
      reconciled_at: new Date(newer.observedAtMs),
    };
    await atomic(async (tx) => {
      await tx.query(`INSERT INTO public.strata_direct_entry_source VALUES($1,$2,$3,$4,1,$5)`, [
        x.sourceId,
        x.account,
        market,
        market + ':first',
        JSON.stringify({ source: original }),
      ]);
      await tx.query(
        `INSERT INTO public.v13_production_intent VALUES($1,$2,'ENTRY',$3,'YES',$4,$5,$6,
        'TERMINAL',true,false,0,0,$7,$8,null,$9,$10,$11,$12,$13,$14)`,
        [
          x.originalId,
          x.account,
          market,
          x.policy,
          market + ':first',
          x.sourceId,
          order.orderId,
          request.clientOrderId,
          new Date(now - 3000),
          new Date(now - 2000),
          request,
          decision,
          fee,
          digest({ id: x.originalId, request, decision, policyHash: x.policy, fee }),
        ],
      );
      for (const [id, s] of [
        [q, older],
        [r, newer],
      ] as const) {
        const body = reconciliationObservation(s);
        await tx.query(`INSERT INTO public.v13_production_observation VALUES ($1,$2,$3,'RECONCILIATION',$4,$5)`, [
          id,
          x.account,
          new Date(s.observedAtMs + 100),
          digest(body),
          body,
        ]);
      }
      await tx.query('UPDATE configured SET evidence_digest=$2,observed_ms=$3 WHERE account_id=$1', [
        x.account,
        digest(newer),
        newer.observedAtMs,
      ]);
    });

    const inspect = (
      phase: 'PREPARE' | 'FINAL',
      ask = 0.52,
      depth = '100',
      fresh = final,
      artifact = fee,
      quoteAt = now + 2200,
    ) =>
      atomic(async (tx) => {
        const result = await locked(tx, x, scope, pin, phase);
        check(result.evidence === digest(newer) && result.cash === newer.cashMicros, 'evidence_changed');
        const p = project(
          x,
          result.cents,
          book(x, result.cents, quoteAt, ask, depth, artifact),
          source.entry_offer,
        );
        await gate.assertLocked(tx, account as never, source, x.policy, Date.now(), undefined, p.ceiling);
        const reserve = String(p.proof.reservedEntryCashCents * 10000);
        const sealed = digest({ pin, source, origin, proof: p.proof });
        const args = [x.account, market, x.originalId, x.nonce, sealed, reserve];
        if (phase === 'PREPARE') {
          const row = await tx.query(
            `INSERT INTO shadow_slot VALUES($1,$2,$3,$4,$5,$6,'OBSERVED')
            ON CONFLICT DO NOTHING RETURNING pin`,
            args,
          );
          check(row.rowCount === 1, 'duplicate_recross');
        } else {
          const slot = await tx.query(
            `SELECT pin FROM shadow_slot WHERE account_id=$1 AND market=$2 AND
            original_id=$3 AND receipt=$4 AND pin=$5 AND reserved=$6 AND state='OBSERVED' FOR UPDATE`,
            args,
          );
          check(slot.rowCount === 1, 'slot_changed');
          check(
            fresh.observedAtMs >= source.original_oldest_ms &&
              fresh.observedAtMs >= newer.observedAtMs &&
              fresh.observedAtMs <= Date.now() &&
              Date.now() - fresh.observedAtMs <= 5000 &&
              digest({ ...fresh, observedAtMs: newer.observedAtMs }) === digest(newer),
            'final_history_changed',
          );
          gate.assertClock(source, Date.now());
          // No exchange client or call to the executable claim/dispatch path.
          const completed = await tx.query(
            `UPDATE shadow_slot SET state='CHECKED_WITHOUT_SUBMIT'
            WHERE account_id=$1 AND market=$2 AND state='OBSERVED' RETURNING pin`,
            [x.account, market],
          );
          check(completed.rowCount === 1, 'already_checked');
        }
        return p.proof;
      });
    // A control against the actual unmodified SQL-backed claim predicate.
    // Roll back the synthetic PREPARED record even on successful legacy checks.
    const legacyClaimControl = () =>
      atomic(async (tx) => {
        const result = await locked(tx, x, scope, pin, 'FINAL');
        const p = project(x, result.cents, book(x, result.cents, now + 2200, 0.52, '100'), source.entry_offer);
        const reserved = String(p.proof.reservedEntryCashCents * 10000);
        const claimId = randomUUID();
        await tx.query('SAVEPOINT control');
        try {
          const inserted = await tx.query(
            `INSERT INTO public.v13_production_intent
          (id,account_id,kind,market,side,policy_hash,crossing_key,direct_source_id,
          state,terminal,cancel_attempted,filled_hundredths,reserved_micros)
          VALUES($1,$2,'ENTRY',$3,'YES',$4,$5,$6,'PREPARED',false,false,0,$7) RETURNING id`,
            [claimId, x.account, market, x.policy, source.crossing_key, source.id, reserved],
          );
          assert.equal(inserted.rowCount, 1);
          await gate.assertLocked(
            tx,
            { ...account, reserved_micros: reserved } as never,
            source,
            x.policy,
            Date.now(),
            { id: claimId, reserved, state: 'PREPARED', snapshot: final },
            p.ceiling,
          );
        } finally {
          await tx.query('ROLLBACK TO SAVEPOINT control');
        }
      });
    return { x, scope, inspect, final, source, gate, previous, current, legacyClaimControl };
  }

  for (const [cents, mode, contracts, total] of [
    [1500, CLASS_IOC_V2, 27, 1458],
    [2001, variant, 37, 1998],
    [2503, variant, 46, 2484],
  ] as const) {
    await t.test('same committed amount ' + cents + ' through PREPARE and FINAL', async () => {
      const { inspect, x, legacyClaimControl } = await scenario(cents, mode);
      const p = await inspect('PREPARE', 0.5);
      assert.deepEqual(
        [p.contracts, p.plannedAllInCents, p.budgetCents, p.limitMicros],
        [contracts, total, cents, 520000],
      );
      if (mode === CLASS_IOC_V2) await legacyClaimControl();
      else await assert.rejects(legacyClaimControl(), /native_recross_claim_changed/);
      const f = await inspect('FINAL');
      assert.deepEqual(p, f);
      assert.equal(
        (await pool.query('SELECT reserved_micros FROM configured WHERE account_id=$1', [x.account])).rows[0]
          .reserved_micros,
        '0',
      );
      await assert.rejects(inspect('FINAL'), /slot_changed/);
      await assert.rejects(inspect('PREPARE'), /duplicate_recross/);
    });
  }
  await t.test('AAL1, other owner or session, invalid expiry, missing READY and duplicate START', async () => {
    const x = context(2001, variant, 'SCOUT');
    await seed(x, digest('start'));
    const begin = (owner = x.owner, sid = x.sid, aal = 'aal2') => asOwner(owner, sid, (s) => start(x, s), aal);
    await assert.rejects(begin(x.owner, x.sid, 'aal1'), /session_refused/);
    await assert.rejects(begin(randomUUID()), /ready_changed/);
    await assert.rejects(begin(x.owner, randomUUID()), /ready_changed/);
    const outcomes = await Promise.allSettled([begin(), begin()]);
    assert.deepEqual(outcomes.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
    await assert.rejects(begin(), /ready_changed/);
    const y = context(2001, variant, 'SCOUT');
    const attempt = () => asOwner(y.owner, y.sid, (s) => start(y, s));
    await assert.rejects(attempt(), /ready_changed/);
    await seed(y, digest('start'));
    await pool.query('UPDATE ready SET deadline=$2 WHERE id=$1', [y.id, Date.now()]);
    await assert.rejects(attempt(), /ready_changed/);
  });
  await t.test('legacy cannot be resized and missing or unknown Flex discriminator cannot fallback', async () => {
    for (const mode of [CLASS_IOC_V2, undefined, 'OTHER'] as const) {
      const x = context(2001, mode as Mode, 'SCOUT');
      await seed(x, digest('start'));
      await assert.rejects(
        asOwner(x.owner, x.sid, (s) => start(x, s)),
        /terms_changed|scope_changed/,
      );
      assert.equal((await pool.query('SELECT started FROM ready WHERE id=$1', [x.id])).rows[0].started, false);
    }
  });
  await t.test('two claims and two final checks have exactly one winner each', async () => {
    const { inspect } = await scenario(2503);
    for (const phase of ['PREPARE', 'FINAL'] as const) {
      const results = await Promise.allSettled([inspect(phase), inspect(phase)]);
      assert.deepEqual(results.map((v) => v.status).sort(), ['fulfilled', 'rejected']);
      const denied = results.find((v) => v.status === 'rejected');
      assert.ok(denied && denied.reason.message === (phase === 'PREPARE' ? 'duplicate_recross' : 'slot_changed'));
    }
  });
  for (const [label, sql] of [
    ['previous revision', 'UPDATE configured SET revision=revision-1 WHERE account_id=$1'],
    ['same cents new revision', 'UPDATE configured SET revision=revision+1 WHERE account_id=$1'],
    ['changed stake', 'UPDATE configured SET cents=1500 WHERE account_id=$1'],
    ['changed variant', 'UPDATE configured SET mode=NULL WHERE account_id=$1'],
    ['fee revocation', 'UPDATE configured SET fee_active=false WHERE account_id=$1'],
    ['issuer withdrawal', 'UPDATE configured SET custody_active=false WHERE account_id=$1'],
    ['revocation', "UPDATE active SET revoked=true WHERE request_id=$2 AND scope->>'accountId'=$1"],
    ['release change', 'UPDATE configured SET release_sha=NULL WHERE account_id=$1'],
    ['credential change', 'UPDATE configured SET credential=NULL WHERE account_id=$1'],
    ['control epoch', 'UPDATE configured SET epoch=epoch+1 WHERE account_id=$1'],
    ['STOP', 'UPDATE configured SET stopped=true WHERE account_id=$1'],
    ['reserve', 'UPDATE configured SET reserved_micros=1 WHERE account_id=$1'],
    ['cash cents insufficient', 'UPDATE configured SET cash_micros=20000000 WHERE account_id=$1'],
    [
      'fenced lease',
      'UPDATE private.kalshi_account_worker_lease SET fencing_token=10 WHERE execution_account_id=$1',
    ],
    [
      'lease expiry',
      "UPDATE private.kalshi_account_worker_lease SET heartbeat_at=clock_timestamp()-interval '6 seconds' WHERE execution_account_id=$1",
    ],
    [
      'worker rotation',
      'UPDATE private.kalshi_account_worker_lease SET holder_id=NULL WHERE execution_account_id=$1',
    ],
    ['partial fill', 'UPDATE public.v13_production_intent SET filled_hundredths=1 WHERE account_id=$1'],
    ['UNKNOWN', "UPDATE public.v13_production_intent SET terminal=false,state='UNKNOWN' WHERE account_id=$1"],
    [
      'no-submit',
      "UPDATE public.v13_production_intent SET state='PROVEN_NOT_POSTED',exchange_order_id=NULL WHERE account_id=$1",
    ],
    ['open position', 'INSERT INTO public.v13_production_position VALUES($1,1,1)'],
  ] as const)
    await t.test('locked FINAL refuses ' + label, async () => {
      const { x, inspect } = await scenario(2001);
      await inspect('PREPARE');
      await pool.query(sql, sql.includes('$2') ? [x.account, x.id] : [x.account]);
      await assert.rejects(inspect('FINAL'), /scope_changed|native_recross_original_or_slot_invalid/);
      assert.equal(
        (await pool.query('SELECT state FROM shadow_slot WHERE account_id=$1', [x.account])).rows[0].state,
        'OBSERVED',
      );
    });
  await t.test('same amount raced by a committed new revision under the lock', async () => {
    const { inspect, x } = await scenario(2001);
    await inspect('PREPARE');
    const tx = await pool.connect();
    try {
      await tx.query('BEGIN');
      await tx.query('UPDATE configured SET revision=revision+1 WHERE account_id=$1', [x.account]);
      const late = assert.rejects(inspect('FINAL'), /scope_changed/);
      let blocked = false;
      for (let i = 0; i < 100 && !blocked; i++) {
        const wait = await tx.query(`SELECT EXISTS(SELECT FROM pg_stat_activity
          WHERE datname=current_database() AND pg_backend_pid()=ANY(pg_blocking_pids(pid))) AS blocked`);
        blocked = wait.rows[0].blocked;
        if (!blocked) await new Promise((r) => setTimeout(r, 3));
      }
      await tx.query('COMMIT');
      await late;
      assert.equal(blocked, true);
    } finally {
      await tx.query('ROLLBACK');
      tx.release();
    }
  });
  await t.test('saved proof immutable, stale cash rolls back the start and claim', async () => {
    const x = context(2503, variant, 'SCOUT');
    await seed(x, digest('start'));
    await assert.rejects(
      pool.query('UPDATE saved SET scope=NULL WHERE nonce=$1', [x.nonce]),
      /immutable_shadow_receipt/,
    );
    await pool.query('UPDATE configured SET observed_ms=$2 WHERE account_id=$1', [x.account, Date.now() - 5000]);
    await assert.rejects(
      asOwner(x.owner, x.sid, (s) => start(x, s)),
      /scope_changed/,
    );
    assert.equal((await pool.query('SELECT started FROM ready WHERE id=$1', [x.id])).rows[0].started, false);
    assert.equal(
      (
        await pool.query('SELECT state FROM private.kalshi_account_worker_lease WHERE execution_account_id=$1', [
          x.account,
        ])
      ).rows[0].state,
      'released',
    );
  });
  await t.test('absent active receipt, no shadow fallback on stale approval', async () => {
    const { x, inspect } = await scenario(2503);
    await pool.query('DELETE FROM active WHERE request_id=$1', [x.id]);
    await assert.rejects(inspect('PREPARE'), /scope_changed/);
  });
  for (const signal of ['SCOUT', 'CONFIRM'] as const)
    await t.test(signal + ' cap, depth, fee and fresh final history', async () => {
      const cap = signal === 'SCOUT' ? 0.52 : 0.53;
      async function prepared() {
        const s = await scenario(2503, variant, signal);
        await s.inspect('PREPARE', 0.5);
        return s;
      }
      // Each refusal has a separate owner, request and source. No late retries.
      await assert.rejects((await prepared()).inspect('FINAL', cap + 0.01), /depth_or_cap/);
      await assert.rejects((await prepared()).inspect('FINAL', cap, '1'), /depth_or_cap/);
      await assert.rejects(
        (await prepared()).inspect('FINAL', cap, '100', undefined, digest('changed')),
        /terms_changed/,
      );
      // The reader refuses an expired rounding observation before returning a book.
      const stale = await prepared();
      await assert.rejects(
        stale.inspect('FINAL', cap, '100', stale.final, fee, Date.now() - 5001),
        /direct_account_rounding_authority_unproven/,
      );
      const changes: Array<(snapshot: Snapshot) => Partial<Snapshot>> = [
        () => ({ authenticated: false }),
        () => ({ complete: false }),
        () => ({ observedAtMs: now }),
        () => ({ orders: [] }),
        (s) => ({ orders: [{ ...s.orders[0]!, filledHundredths: '1' }] }),
        (s) => ({ orders: [{ ...s.orders[0]!, terminal: false }] }),
      ];
      for (const change of changes) {
        const probe = await prepared();
        await assert.rejects(
          probe.inspect('FINAL', cap, '100', { ...probe.final, ...change(probe.final) }),
          /final_history_changed/,
        );
      }
      const f = await (await prepared()).inspect('FINAL', cap);
      assert.equal(f.limitMicros, Math.round(cap * 1e6));
      assert.ok(f.plannedAllInCents <= 2503);
    });
  await t.test('active amount substitution cannot override the saved proof and READY', async () => {
    const { x, inspect } = await scenario(2001);
    await inspect('PREPARE');
    await pool.query(`UPDATE active SET scope=jsonb_set(scope,'{stakeCents}','2503'::jsonb) WHERE request_id=$1`, [
      x.id,
    ]);
    await assert.rejects(inspect('FINAL'), /scope_changed/);
  });
  await t.test('same observation and expired BRTI cannot be reused', async () => {
    const { inspect, gate, source, previous, current } = await scenario(2001);
    assert.equal(gate.identify({ ...source, fresh_cross: false }, previous), null);
    // @ts-expect-error Malformed observations cannot supply an eligible trigger.
    assert.equal(gate.identify({ ...source, qualifying_trigger: false }, previous), null);
    assert.equal(gate.identify(source, current), null);
    await inspect('PREPARE');
    t.mock.timers.tick(2851);
    await assert.rejects(
      inspect('FINAL', 0.52, '100', undefined, fee, Date.now()),
      /native_recross_release_or_clock_changed/,
    );
  });
  assert.equal(attempted, 0);
  assert.equal(
    (await pool.query(`SELECT count(*)::int AS n FROM shadow_slot WHERE state='CHECKED_WITHOUT_SUBMIT'`)).rows[0]
      .n,
    6,
  );
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM active WHERE execution_authority')).rows[0].n, 0);
  assert.equal(
    (
      await pool.query(
        "SELECT count(*)::int AS n FROM public.v13_production_intent WHERE crossing_key<>market||':first'",
      )
    ).rows[0].n,
    0,
  );
  console.log('FLEX_RECROSS_SYNTHETIC_ONLY orders=0 executionAuthority=NONE');
});
