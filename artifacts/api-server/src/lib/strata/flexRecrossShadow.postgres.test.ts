import { reviewOnlySchema } from './committedIssuerContract.postgres.fixture';
import pg from 'pg';
import { ProductionExecutor } from '../v13-production/executor';
import { inspectRecrossCash } from '../v13EntryCashRisk';
import { inspectCommitted, inspectionBudget, type CommittedInspection } from './committedRecrossInspection';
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
const workerUrl = new URL(db);
workerUrl.username = 'v13_inspection_worker';
const worker = new pg.Pool({ connectionString: workerUrl.href, max: 3 });
after(async () => {
  await worker.end();
  await pool.end();
});

function check(condition: unknown, label: string): asserts condition {
  if (!condition) throw Error(label);
}
async function atomic<T>(fn: (tx: PoolClient) => Promise<T>, client = pool) {
  const tx = await client.connect();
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

// No migrations. Only the disposable worker can use the inspection entry point,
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
      CHECK(state IN ('OBSERVED','CLAIM_CHECKED','CHECKED_WITHOUT_SUBMIT')), PRIMARY KEY(account_id,market));
    CREATE ROLE v13_inspection_worker LOGIN NOSUPERUSER NOINHERIT NOBYPASSRLS;
    GRANT USAGE ON SCHEMA private TO v13_inspection_worker;
    GRANT SELECT ON v13_production_position, v13_production_observation TO v13_inspection_worker;
    GRANT SELECT, INSERT, UPDATE(state) ON shadow_slot TO v13_inspection_worker;
    -- Disposable non-orders only. The inspector cannot insert into the parent.
    CREATE TABLE inspection_stub (
      CHECK(request IS NULL AND client_order_id IS NULL AND exchange_order_id IS NULL AND
            state IS NOT NULL AND state IN ('PREPARED','DISPATCHED') AND kind='ENTRY')
    ) INHERITS (v13_production_intent);
    GRANT INSERT ON inspection_stub TO v13_inspection_worker;
  `);
  for (const relation of [
    'configured',
    'saved',
    'ready',
    'active',
    'private.kalshi_account_worker_lease',
    'v13_production_intent',
    'strata_direct_entry_source',
  ]) {
    // A no-value column permits native FOR SHARE / FOR UPDATE, without
    // delegating mutation of any real field to the synthetic reader.
    await pool.query(
      'ALTER TABLE ' + relation + ' ADD COLUMN lock_only boolean NOT NULL DEFAULT false CHECK(NOT lock_only)',
    );
    await pool.query('GRANT SELECT, UPDATE(lock_only) ON ' + relation + ' TO v13_inspection_worker');
  }
}

type Mode = typeof variant | typeof CLASS_IOC_V2;
type Signal = 'SCOUT' | 'CONFIRM';
const sessionKeys = generateKeyPair('ES256'),
  proofKeys = generateKeyPair('ES256');

// Real owner/session verification with a disposable JWKS and no network.
async function asOwner<T>(
  owner: string,
  sid: string,
  fn: (sessionDigest: string, close: () => void) => Promise<T>,
  aal = 'aal2',
) {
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
    result = fn(authenticatedArmSession(owner).digest, () => res.emit('close'));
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
async function seed(x: Fixture, startingCash: string, capture = false) {
  return asOwner(x.owner, x.sid, async (session) => {
    const scope = binding(x, session);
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
      await tx.query(
        `INSERT INTO configured VALUES($1,$2,$3,$4,$5,$6,10,$7,$8,false,45000000,0,$9,$10,true,true)`,
        [x.account, x.owner, x.revision, x.cents, x.policy, x.mode, sha, key, startingCash, Date.now() - 50],
      );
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
      if (capture) {
        const verified = await jwtVerify(proof, (await proofKeys).publicKey, {
          algorithms: ['ES256'],
          issuer: nonceIssuer,
          audience: 'shadow-only',
          subject: x.owner,
          requiredClaims: ['exp', 'jti'],
        });
        check(
          verified.payload.jti === x.nonce &&
            verified.payload.commitment === digest(scope) &&
            verified.payload.executionAuthority === false,
          'invalid_signed_scope',
        );
        await tx.query(
          `INSERT INTO review_only.origin(request_id,saved_id,account_id,owner_id,release_sha,
        scope,saved_xid,proof_hash,slot,financial,reviewed_at,expires_at)
        SELECT $1,nonce,$2,$3,$4,scope,xmin,sha256(convert_to(proof,'UTF8')),$5,$6,clock_timestamp(),
          to_timestamp($7) FROM saved WHERE nonce=$8 AND xmin::text=pg_current_xact_id()::text`,
          [x.id, x.account, x.owner, sha, x.custody, x.financial, verified.payload.exp, x.nonce],
        );
        await tx.query(
          `INSERT INTO review_only.custody(request_id,slot,binding,valid_until)
        VALUES($1,$2,$3,clock_timestamp()+interval '2 minutes')`,
          [x.id, x.custody, scope.binding],
        );
      }
      check(authenticatedArmSession(x.owner).digest === session, 'save_session_changed');
    });
    return scope;
  });
}

// Consume READY once, under the verified live request's synthetic session.
// Never use a mutable configured amount as an authorization or a missing-mode default.
async function start(x: Fixture, session: string, receipt?: string) {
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
    if (receipt !== undefined) await witnessTestStart(tx, x, receipt);
    check(authenticatedArmSession(x.owner).digest === session, 'start_session_changed');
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
  const pin = digest({ scope: row.scope, lease: x.lease, start: row.start_cash_digest, proof: row.proof });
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
    return { ceiling, proof: incumbent.cashRisk, selected: incumbent.feeEvidence, input };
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
  return { ceiling, proof, selected, input };
}

// Synthetic login sessions. Never a SET ROLE, DSN import or live signer.
function isolatedLogin(role: 'v13_check_owner' | 'v13_check_worker') {
  const u = new URL(db!);
  u.username = role;
  return new pg.Pool({ connectionString: u.toString(), max: 2, connectionTimeoutMillis: 2000 });
}
const ownerCheck = isolatedLogin('v13_check_owner'),
  workerCheck = isolatedLogin('v13_check_worker');
after(async () => {
  await ownerCheck.end();
  await workerCheck.end();
});

// The private route accepts exactly one request ID. Its owner is the verified
// subject. No request fields carry a release, session, expiry, amount or limit.
async function recordReview(owner: string, body: Record<string, unknown>, afterLock?: () => void) {
  check(
    Object.keys(body).length === 1 &&
      typeof body.requestId === 'string' &&
      /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(body.requestId),
    'request_shape',
  );
  const current = authenticatedArmSession(owner);
  return atomic(async (tx) => {
    await tx.query("SET LOCAL lock_timeout='2s'");
    const r = await tx.query(`SELECT review_only.record($1,$2,$3,$4,$5) AS id`, [
      owner,
      body.requestId,
      current.digest,
      current.expires,
      sha,
    ]);
    check(r.rowCount === 1 && r.rows[0].id, 'review_refused');
    afterLock?.();
    const beforeCommit = authenticatedArmSession(owner);
    check(
      beforeCommit.expires === current.expires && beforeCommit.digest === current.digest,
      'review_session_changed',
    );
    return String(r.rows[0].id);
  }, ownerCheck);
}

async function readyForReview(cents = 2001) {
  const x = context(cents, variant, 'SCOUT');
  const scope = await seed(x, digest('review cash ' + x.account), true);
  const submit = () => asOwner(x.owner, x.sid, () => recordReview(x.owner, { requestId: x.id }));
  return { x, scope, submit };
}

// This INSERT is performed by the independent synthetic START actor only,
// inside its existing test transaction after its signed, released-lease check.
// The two review sessions cannot start, create, update or rebind a claim.
async function witnessTestStart(tx: PoolClient, x: Fixture, receipt: string) {
  // Acquire custody before sampling wall time. An immutable receipt cannot
  // extend its lifetime by waiting behind an uncommitted revocation.
  await tx.query("SET LOCAL lock_timeout='2s'");
  await tx.query('SELECT 1 FROM review_only.custody WHERE request_id=$1 FOR SHARE', [x.id]);
  const inserted = await tx.query(
    `INSERT INTO review_only.observed_start
    (request_id,receipt_id,holder,fence,start_cash,claim_xid)
    SELECT b.id,q.id,w.holder_id,w.fencing_token,g.start_cash_digest,pg_current_xact_id()
    FROM review_only.receipt q JOIN review_only.origin o ON o.request_id=q.request_id AND o.saved_id=q.saved_id
    JOIN review_only.custody c ON c.request_id=o.request_id AND c.slot=o.slot
    JOIN public.ready b ON b.id=o.request_id AND b.nonce=o.saved_id AND b.scope=o.scope
    JOIN public.active g ON g.request_id=b.id AND g.scope=o.scope AND g.nonce=b.nonce
    JOIN public.configured a ON a.account_id=o.account_id AND a.own=o.owner_id
    JOIN private.kalshi_account_worker_lease w ON w.execution_account_id=a.account_id AND w.owner_user_id=a.own
    WHERE b.id=$1 AND q.id=$2 AND q.written_xid<>pg_current_xact_id() AND b.started
      AND q.valid_before>clock_timestamp() AND NOT q.execution_authority AND NOT g.execution_authority AND NOT g.revoked
      AND q.scope_hash=sha256(convert_to(o.scope::text,'UTF8')||o.proof_hash)
      AND g.start_cash_digest=q.cash_at_review AND g.start_cash_digest=a.evidence_digest
      AND g.xmin::text=pg_current_xact_id()::text AND b.xmin::text=g.xmin::text AND w.xmin::text=g.xmin::text
      AND w.fencing_token=q.released_token+1 AND w.holder_id=$3 AND w.state='owned' AND w.arm_requested AND NOT w.account_kill
      AND c.valid_until>clock_timestamp() AND c.binding=o.scope->'binding' AND NOT c.revoked
    FOR SHARE OF c,o`,
    [x.id, receipt, x.lease.holderId],
  );
  check(inserted.rowCount === 1, 'start_receipt_refused');
}

type ReviewedRun = Awaited<ReturnType<typeof readyForReview>> & { receipt: string; pin: string };
async function reviewedRun(cents = 2001): Promise<ReviewedRun> {
  const ready = await readyForReview(cents);
  const { x } = ready;
  const receipt = await ready.submit();
  const pin = await asOwner(x.owner, x.sid, (s) => start(x, s, receipt));
  return { ...ready, receipt, pin };
}
const checkSql = 'SELECT review_only.check_final($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) AS status';
function reviewArgs(run: ReviewedRun) {
  const { x, scope, receipt } = run;
  return [
    x.owner,
    x.id,
    receipt,
    sha,
    x.lease.holderId,
    x.lease.fencingToken,
    x.revision,
    x.cents,
    x.policy,
    scope.ownerSessionDigest,
  ];
}
async function checkFinal(run: ReviewedRun, after?: () => Promise<void>, args = reviewArgs(run)) {
  return atomic(async (tx) => {
    await tx.query("SET LOCAL lock_timeout='2s'");
    const result = await tx.query(checkSql, args);
    check(result.rows[0]?.status === 'INERT_REVIEW_MATCH', 'final_review_refused');
    if (after) await after();
    // Every final recheck repeats current facts under the same lock.
    const last = await tx.query(checkSql, args);
    check(last.rows[0]?.status === 'INERT_REVIEW_MATCH', 'final_review_refused');
    return { executionAuthority: false, orders: 0 };
  }, workerCheck);
}
async function waitingFor(holder: PoolClient, expected: string) {
  for (let i = 0; i < 140; i++) {
    const r = await holder.query(
      `SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
      AND usename=$1 AND pg_backend_pid()=ANY(pg_blocking_pids(pid))) AS blocked`,
      [expected],
    );
    if (r.rows[0].blocked) return;
    await new Promise((res) => setTimeout(res, 4));
  }
  throw Error('did_not_observe_lock');
}

test('isolated settled-zero recross, committed revision and fee-inclusive stake, no transport', async (t) => {
  await setup();
  let attempted = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    attempted++;
    throw Error('transport_forbidden');
  });
  await atomic(async (tx) => {
    await tx.query(reviewOnlySchema);
  });

  await t.test('inert assurance logins have one call each and cannot touch account or approval rows', async () => {
    for (const [dbPool, role, issuerLogin] of [
      [ownerCheck, 'v13_check_owner', true],
      [workerCheck, 'v13_check_worker', false],
    ] as const) {
      const meta = await dbPool.query(
        `SELECT current_user=session_user AND session_user=$1 AND NOT rolsuper
        AND NOT rolinherit AND NOT rolbypassrls AND NOT rolcreaterole AND NOT rolcreatedb
        AND NOT EXISTS(SELECT FROM pg_auth_members WHERE roleid=r.oid OR member=r.oid)
        AND NOT has_schema_privilege('review_only','CREATE')
        AND NOT EXISTS(SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
          WHERE n.nspname IN ('private','public','review_only') AND c.relkind IN ('r','p','v')
          AND (has_any_column_privilege(c.oid,'SELECT,INSERT,UPDATE,REFERENCES')
            OR has_table_privilege(c.oid,'DELETE,TRUNCATE,TRIGGER')))
        AND (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
          WHERE n.nspname='review_only' AND has_function_privilege(p.oid,'EXECUTE'))=1
        AND has_function_privilege('review_only.record(uuid,uuid,text,bigint,text)','EXECUTE')=$2
        AND has_function_privilege('review_only.check_final(uuid,uuid,uuid,text,text,bigint,bigint,integer,text,text)','EXECUTE')<>$2 AS ok
        FROM pg_roles r WHERE rolname=current_user`,
        [role, issuerLogin],
      );
      assert.equal(meta.rows[0]?.ok, true);
      for (const attempt of [
        'SELECT 1 FROM review_only.receipt',
        'UPDATE configured SET cents=1 WHERE false',
        'UPDATE active SET execution_authority=true WHERE false',
        'INSERT INTO review_only.observed_start DEFAULT VALUES',
      ]) {
        await assert.rejects(dbPool.query(attempt), /permission denied/);
      }
    }
    const acl = await pool.query(`SELECT bool_and(NOT rolcanlogin AND NOT rolsuper AND NOT rolbypassrls
      AND NOT rolinherit AND NOT rolcreaterole AND NOT rolcreatedb AND
      NOT has_table_privilege(oid,'public.active','INSERT') AND
      NOT has_column_privilege(oid,'public.configured','cents','UPDATE') AND
      NOT has_table_privilege(oid,'review_only.observed_start','INSERT') AND
      NOT has_table_privilege(oid,'review_only.receipt','UPDATE,DELETE') AND
      has_table_privilege(oid,'review_only.receipt','INSERT')=(rolname='v13_check_writer')) AS ok,
      count(*)::int AS n FROM pg_roles WHERE rolname IN ('v13_check_writer','v13_check_reader')`);
    assert.deepEqual(acl.rows[0], { ok: true, n: 2 });
    await assert.rejects(
      pool
        .query(`SELECT review_only.record(NULL,NULL,NULL,NULL,NULL) AS result`)
        .then((r) => check(r.rows[0].result, 'no_admin_fallback')),
      /no_admin_fallback/,
    );
  });
  await t.test('only AAL2 owner, same session, one identifier and a still-open request may record', async () => {
    const { x, submit } = await readyForReview();
    const call = (who: string, sid: string, aal = 'aal2') =>
      asOwner(who, sid, () => recordReview(who, { requestId: x.id }), aal);
    await assert.rejects(call(x.owner, x.sid, 'aal1'), /session_refused/);
    await assert.rejects(call(randomUUID(), x.sid), /review_refused/);
    await assert.rejects(call(x.owner, randomUUID()), /review_refused/);
    await assert.rejects(
      asOwner(x.owner, x.sid, () => recordReview(x.owner, { requestId: x.id, cents: 1 })),
      /request_shape/,
    );
    await assert.rejects(recordReview(x.owner, { requestId: x.id }), /owner_arm_current_session_required/);
    await assert.rejects(
      asOwner(x.owner, x.sid, (_, close) => recordReview(x.owner, { requestId: x.id }, close)),
      /owner_arm_current_session_required/,
    );
    const row = await pool.query('SELECT started FROM ready WHERE id=$1', [x.id]);
    assert.equal(row.rows[0].started, false);
    assert.equal(
      (await pool.query('SELECT count(*)::int AS n FROM review_only.receipt WHERE request_id=$1', [x.id])).rows[0]
        .n,
      0,
    );
    const results = await Promise.allSettled([submit(), submit()]);
    assert.deepEqual(results.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
    assert.equal(results.find((r) => r.status === 'rejected')?.reason.message, 'review_refused');
    await assert.rejects(submit(), /review_refused/);
    assert.deepEqual(
      (
        await pool.query(
          `SELECT NOT q.execution_authority AND NOT b.started AND
      NOT EXISTS(SELECT FROM active g WHERE g.request_id=b.id) AS inert FROM review_only.receipt q
      JOIN ready b ON b.id=q.request_id WHERE b.id=$1`,
          [x.id],
        )
      ).rows,
      [{ inert: true }],
    );
  });
  await t.test('owner closes while waiting for account lock and the inserted receipt rolls back', async () => {
    const { x } = await readyForReview();
    const blocker = await pool.connect();
    try {
      await blocker.query('BEGIN');
      await blocker.query('SELECT 1 FROM configured WHERE account_id=$1 FOR UPDATE', [x.account]);
      let close: (() => void) | undefined;
      const pending = assert.rejects(
        asOwner(x.owner, x.sid, (_, disconnect) => {
          close = disconnect;
          return recordReview(x.owner, { requestId: x.id });
        }),
        /owner_arm_current_session_required/,
      );
      await waitingFor(blocker, 'v13_check_owner');
      close!();
      await blocker.query('COMMIT');
      await pending;
    } finally {
      await blocker.query('ROLLBACK');
      blocker.release();
    }
    assert.equal((await pool.query('SELECT 1 FROM review_only.receipt WHERE request_id=$1', [x.id])).rowCount, 0);
  });
  for (const [name, sql] of [
    ['current release drift', 'UPDATE configured SET release_sha=NULL WHERE account_id=$1'],
    ['predecessor revision', 'UPDATE configured SET revision=revision-1 WHERE account_id=$1'],
    ['configured cents', 'UPDATE configured SET cents=cents+1 WHERE account_id=$1'],
    ['stale evidence', 'UPDATE configured SET observed_ms=observed_ms-5000 WHERE account_id=$1'],
    ['future evidence', 'UPDATE configured SET observed_ms=observed_ms+60000 WHERE account_id=$1'],
    ['custody replacement', 'UPDATE review_only.custody SET slot=gen_random_uuid() WHERE request_id=$1'],
    ['revoked identity', 'UPDATE review_only.custody SET revoked=true WHERE request_id=$1'],
    ['expired READY', 'UPDATE ready SET deadline=1 WHERE id=$1'],
    [
      'owned lease',
      "UPDATE private.kalshi_account_worker_lease SET state='owned',arm_requested=true WHERE execution_account_id=$1",
    ],
    ['open exposure', 'INSERT INTO public.v13_production_position VALUES($1,1,1)'],
    ['fee withdrawn', 'UPDATE configured SET fee_active=false WHERE account_id=$1'],
    ['previous epoch', 'UPDATE configured SET epoch=epoch+1 WHERE account_id=$1'],
    [
      'wrong original nonce',
      "UPDATE ready SET scope=jsonb_set(scope,'{nonce}',to_jsonb(gen_random_uuid())) WHERE id=$1",
    ],
  ] as const)
    await t.test('issue refuses ' + name, async () => {
      const { x, submit } = await readyForReview();
      await pool.query(sql, [sql.includes('account_id') || sql.startsWith('INSERT') ? x.account : x.id]);
      await assert.rejects(submit(), /review_refused/);
    });
  await t.test('change between review and claim rolls back START and leaves lease released', async () => {
    const { x, submit } = await readyForReview();
    const receipt = await submit();
    await pool.query('UPDATE review_only.custody SET revoked=true WHERE request_id=$1', [x.id]);
    await assert.rejects(
      asOwner(x.owner, x.sid, (s) => start(x, s, receipt)),
      /start_receipt_refused/,
    );
    const r = await pool.query(
      `SELECT NOT b.started AND w.state='released' AND NOT w.arm_requested
      AND NOT EXISTS(SELECT FROM active g WHERE g.request_id=b.id) AS unchanged
      FROM ready b JOIN private.kalshi_account_worker_lease w ON w.execution_account_id=$2 WHERE b.id=$1`,
      [x.id, x.account],
    );
    assert.equal(r.rows[0].unchanged, true);
  });
  for (const cents of [2001, 2503])
    await t.test('same inert receipt across owner, claim and worker ' + cents, async () => {
      const run = await reviewedRun(cents);
      const { x, scope, pin } = run;
      const fresh = digest('refreshed ' + x.id);
      await pool.query('UPDATE configured SET evidence_digest=$2, observed_ms=$3 WHERE account_id=$1', [
        x.account,
        fresh,
        Date.now() - 5,
      ]);
      const witness = await atomic((tx) => locked(tx, x, scope, pin, 'FINAL'), worker);
      assert.equal(witness.cents, cents);
      assert.equal(witness.evidence, fresh);
      assert.deepEqual(await checkFinal(run), { executionAuthority: false, orders: 0 });
      for (const [index, value] of [
        randomUUID(),
        randomUUID(),
        randomUUID(),
        'b'.repeat(40),
        randomUUID(),
        '10',
        x.revision + 1,
        cents + 1,
        digest('different'),
        digest('other session'),
      ].entries()) {
        const args = reviewArgs(run);
        args[index] = value;
        await assert.rejects(checkFinal(run, undefined, args), /final_review_refused/);
      }
      await assert.rejects(run.submit(), /review_refused/);
      await assert.rejects(
        pool.query('DELETE FROM review_only.receipt WHERE id=$1', [run.receipt]),
        /immutable_shadow_receipt/,
      );
    });
  for (const [label, sql] of [
    ['STOP', 'UPDATE configured SET stopped=true WHERE account_id=$1'],
    ['revoked', 'UPDATE active SET revoked=true WHERE request_id=$1'],
    ['replaced custody', 'UPDATE review_only.custody SET slot=gen_random_uuid() WHERE request_id=$1'],
    ['stale cash', 'UPDATE configured SET observed_ms=observed_ms-6000 WHERE account_id=$1'],
    ['new reserve', 'UPDATE configured SET reserved_micros=1 WHERE account_id=$1'],
    ['insufficient cash', 'UPDATE configured SET cash_micros=0 WHERE account_id=$1'],
    ['binding no longer exact', "UPDATE review_only.custody SET binding='{}' WHERE request_id=$1"],
    ['new revision', 'UPDATE configured SET revision=revision+1 WHERE account_id=$1'],
    [
      'replaced lease',
      'UPDATE private.kalshi_account_worker_lease SET holder_id=gen_random_uuid()::text WHERE execution_account_id=$1',
    ],
    [
      'new fencing token',
      'UPDATE private.kalshi_account_worker_lease SET fencing_token=fencing_token+1 WHERE execution_account_id=$1',
    ],
    ['credential change', 'UPDATE configured SET credential=NULL WHERE account_id=$1'],
    ['withdrawn fee', 'UPDATE configured SET fee_active=false WHERE account_id=$1'],
  ] as const)
    await t.test('independent locked final refuses ' + label, async () => {
      const run = await reviewedRun();
      await pool.query(sql, [sql.includes('request_id') ? run.x.id : run.x.account]);
      await assert.rejects(checkFinal(run), /final_review_refused/);
    });
  await t.test('worker final holds the account lock and then sees a committed STOP', async () => {
    const run = await reviewedRun();
    await checkFinal(run, async () => {
      const writer = await pool.connect();
      try {
        await writer.query('BEGIN');
        await writer.query("SET LOCAL lock_timeout='100ms'");
        await assert.rejects(
          writer.query('UPDATE configured SET stopped=true WHERE account_id=$1', [run.x.account]),
          (e: unknown) => (e as { code?: string }).code === '55P03',
        );
      } finally {
        await writer.query('ROLLBACK');
        writer.release();
      }
    });
    await pool.query('UPDATE configured SET stopped=true WHERE account_id=$1', [run.x.account]);
    await assert.rejects(checkFinal(run), /final_review_refused/);
  });

  await t.test('expiry during a held READY lock cannot leave a review receipt', async () => {
    const { x, submit } = await readyForReview();
    const hold = await pool.connect();
    try {
      await hold.query('BEGIN');
      await hold.query(
        'UPDATE ready SET deadline=floor(extract(epoch FROM clock_timestamp())*1000)+450 WHERE id=$1',
        [x.id],
      );
      const check = assert.rejects(submit(), /review_refused/);
      await waitingFor(hold, 'v13_check_owner');
      await hold.query('SELECT pg_sleep(0.5)');
      await hold.query('COMMIT');
      await check;
      assert.equal(
        (await pool.query('SELECT 1 FROM review_only.receipt WHERE request_id=$1', [x.id])).rowCount,
        0,
      );
    } finally {
      await hold.query('ROLLBACK');
      hold.release();
    }
  });
  await t.test('first worker check rejects custody expiring while blocked on independent START row', async () => {
    const run = await reviewedRun();
    const hold = await pool.connect();
    try {
      await hold.query('BEGIN');
      await hold.query('SELECT 1 FROM active WHERE request_id=$1 FOR UPDATE', [run.x.id]);
      await pool.query(
        "UPDATE review_only.custody SET valid_until=clock_timestamp()+interval '500 milliseconds' WHERE request_id=$1",
        [run.x.id],
      );
      const pending = atomic(async (tx) => {
        await tx.query("SET LOCAL lock_timeout='2s'");
        const r = await tx.query(checkSql, reviewArgs(run));
        return r.rows[0].status;
      }, workerCheck);
      await waitingFor(hold, 'v13_check_worker');
      await hold.query('SELECT pg_sleep(0.55)');
      await hold.query('COMMIT');
      assert.equal(await pending, null, 'stale_custody_under_lock');
    } finally {
      await hold.query('ROLLBACK');
      hold.release();
    }
  });

  await t.test('admission blocked on expired custody rolls back the synthetic claim', async () => {
    const { x, submit } = await readyForReview();
    await pool.query(
      "UPDATE review_only.custody SET valid_until=clock_timestamp()+interval '650 milliseconds' WHERE request_id=$1",
      [x.id],
    );
    const receipt = await submit();
    const hold = await pool.connect();
    try {
      await hold.query('BEGIN');
      await hold.query('SELECT 1 FROM review_only.custody WHERE request_id=$1 FOR UPDATE', [x.id]);
      const pending = assert.rejects(
        asOwner(x.owner, x.sid, (s) => start(x, s, receipt)),
        /start_receipt_refused/,
      );
      await waitingFor(hold, 'v13_test');
      await hold.query('SELECT pg_sleep(0.7)');
      await hold.query('COMMIT');
      await pending;
      assert.equal((await pool.query('SELECT 1 FROM active WHERE request_id=$1', [x.id])).rowCount, 0);
      assert.equal(
        (await pool.query('SELECT 1 FROM review_only.observed_start WHERE request_id=$1', [x.id])).rowCount,
        0,
      );
    } finally {
      await hold.query('ROLLBACK');
      hold.release();
    }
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
    // Separate three worker transactions. The input amount and saved revision
    // travel in the START pin. Only a shadow receipt may survive a transaction.
    const claimId = randomUUID();
    type Fault =
      | 'reserve'
      | 'source'
      | 'missing_final'
      | 'stake'
      | 'invalid_pin'
      | 'stale_book'
      | 'late_fee'
      | 'wrong_revision'
      | 'bad_depth'
      | 'wrong_tx'
      | 'released_ticket'
      | 'no_selector'
      | 'aligned_reserve'
      | 'balance'
      | 'other_order'
      | 'stale_history'
      | 'other_client_id';
    let leaked: CommittedInspection | undefined;
    const native = async (phase: CommittedInspection['stage'], fault?: Fault) =>
      atomic(async (tx) => {
        const binding = await locked(tx, x, scope, pin, phase === 'PREPARE' ? 'PREPARE' : 'FINAL');
        check(binding.evidence === digest(newer) && binding.cash === newer.cashMicros, 'evidence_changed');
        return inspectCommitted(
          tx,
          x.account,
          x.id,
          fault === 'invalid_pin' ? digest('different') : pin,
          phase,
          async (w) => {
            const startBook = book(x, w.cents, now + 2175, 0.5, '100');
            const oracle = project(x, w.cents, startBook, source.entry_offer);
            if (fault === 'wrong_tx')
              await atomic(
                async (other) =>
                  gate.inspectCommittedClaim(
                    w,
                    other,
                    account as never,
                    source,
                    x.policy,
                    Date.now(),
                    undefined,
                    oracle.ceiling,
                  ),
                worker,
              );
            if (fault === 'released_ticket') inspectionBudget(leaked!, oracle.ceiling);
            if (fault === 'no_selector') {
              const original = process.env.STRATA_TEST_COMMITTED_RECROSS;
              try {
                delete process.env.STRATA_TEST_COMMITTED_RECROSS;
                inspectionBudget(w, oracle.ceiling);
              } finally {
                process.env.STRATA_TEST_COMMITTED_RECROSS = original;
              }
            }
            leaked = w;
            const computed = inspectRecrossCash(w, {
              ...oracle.input,
              budgetCents: fault === 'stake' ? w.cents - 1 : w.cents,
            });
            assert.equal(computed.executionAuthority, false);
            assert.deepEqual(computed.proof, oracle.proof);
            const { proof } = computed;
            const stored = { ...startBook, fee: computed.fee };
            const reserve = String(proof.plannedAllInCents * 10000);
            const sealed = digest({ pin: w.pin, revision: w.revision, source, origin, proof, claimId });
            const args = [x.account, market, x.originalId, x.nonce, sealed, reserve];
            if (phase === 'PREPARE') {
              await gate.inspectCommittedClaim(
                w,
                tx,
                account as never,
                source,
                x.policy,
                Date.now(),
                undefined,
                oracle.ceiling,
              );
              const saved = await tx.query(
                `INSERT INTO shadow_slot VALUES($1,$2,$3,$4,$5,$6,'OBSERVED')
            ON CONFLICT DO NOTHING RETURNING pin`,
                args,
              );
              check(saved.rowCount === 1, 'duplicate_recross');
              return proof;
            }
            const last = phase === 'CLAIM' ? 'OBSERVED' : 'CLAIM_CHECKED';
            const slot = await tx.query(
              `SELECT pin FROM shadow_slot WHERE account_id=$1 AND market=$2 AND
          original_id=$3 AND receipt=$4 AND pin=$5 AND reserved=$6 AND state=$7 FOR UPDATE`,
              [...args, last],
            );
            check(slot.rowCount === 1, 'slot_changed');
            const rowReserve = fault === 'aligned_reserve' ? String(BigInt(reserve) - 1n) : reserve;
            const activeAccount = { ...account, reserved_micros: rowReserve };
            await tx.query('SAVEPOINT inert_claim');
            try {
              await tx.query(
                `INSERT INTO inspection_stub
            (id,account_id,kind,market,side,policy_hash,crossing_key,direct_source_id,
             state,terminal,cancel_attempted,filled_hundredths,reserved_micros)
            VALUES($1,$2,'ENTRY',$3,'YES',$4,$5,$6,$7,false,false,0,$8)`,
                [
                  claimId,
                  x.account,
                  market,
                  x.policy,
                  source.crossing_key,
                  fault === 'source' ? randomUUID() : source.id,
                  phase === 'CLAIM' ? 'PREPARED' : 'DISPATCHED',
                  fault === 'reserve' ? String(BigInt(reserve) + 1n) : rowReserve,
                ],
              );
              const claim = { id: claimId, reserved: rowReserve };
              if (phase === 'CLAIM') {
                await gate.inspectCommittedClaim(
                  w,
                  tx,
                  activeAccount as never,
                  source,
                  x.policy,
                  Date.now(),
                  { ...claim, state: 'PREPARED' },
                  oracle.ceiling,
                );
              } else {
                const latest = book(
                  x,
                  w.cents,
                  now + 2200,
                  x.signal === 'CONFIRM' ? 0.53 : 0.52,
                  fault === 'bad_depth' ? '1' : '100',
                );
                if (fault === 'stale_book') latest.observedAtMs = Date.now() - 5001;
                if (fault === 'late_fee') latest.fee = { ...latest.fee, verifiedAtMs: Date.now() - 5001 };
                const history = structuredClone(final);
                if (fault === 'balance') history.cashMicros = String(BigInt(final.cashMicros) - 1n);
                if (fault === 'other_order') history.orders[0]!.orderId = randomUUID();
                if (fault === 'stale_history') history.observedAtMs = now + 1750;
                if (fault === 'other_client_id') history.orders[0]!.request.clientOrderId = 'v13p-' + randomUUID();
                const checked = await ProductionExecutor.inspectCommittedRecrossFinal(
                  w,
                  tx,
                  gate,
                  activeAccount as never,
                  source,
                  oracle.ceiling,
                  stored,
                  latest,
                  fault === 'missing_final' ? (undefined as never) : history,
                  claim,
                  { pin, revision: fault === 'wrong_revision' ? w.revision - 1 : w.revision, proof },
                );
                assert.deepEqual(checked, { executionAuthority: false, outcome: 'CHECKED_WITHOUT_SUBMIT' });
              }
            } finally {
              await tx.query('ROLLBACK TO SAVEPOINT inert_claim');
            }
            const checked = await tx.query(
              `UPDATE shadow_slot SET state=$3
          WHERE account_id=$1 AND market=$2 AND state=$4 RETURNING pin`,
              [x.account, market, phase === 'CLAIM' ? 'CLAIM_CHECKED' : 'CHECKED_WITHOUT_SUBMIT', last],
            );
            check(checked.rowCount === 1, 'already_checked');
            return proof;
          },
        );
      }, worker);
    return { x, scope, inspect, final, source, gate, previous, current, legacyClaimControl, native, pin };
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
  await t.test('disposable worker cannot issue, mutate, revoke or store an order', async () => {
    const privileges = (
      await worker.query(`SELECT current_user=session_user AND session_user='v13_inspection_worker'
      AND NOT has_table_privilege('saved','INSERT') AND NOT has_column_privilege('saved','scope','UPDATE')
      AND NOT has_table_privilege('active','INSERT') AND NOT has_column_privilege('active','revoked','UPDATE')
      AND NOT has_column_privilege('configured','cents','UPDATE') AND NOT has_column_privilege('ready','started','UPDATE')
      AND NOT has_table_privilege('v13_production_intent','INSERT') AS ok`)
    ).rows[0];
    assert.equal(privileges.ok, true);
    await assert.rejects(worker.query('UPDATE active SET revoked=true'), /permission denied/);
    const { x, pin } = await scenario(2001);
    await assert.rejects(
      atomic((tx) => inspectCommitted(tx, x.account, x.id, pin, 'PREPARE', async () => null)),
      /recross_inspection_role/,
    );
  });
  for (const [cents, signal] of [
    [2001, 'SCOUT'],
    [2503, 'SCOUT'],
    [1739, 'CONFIRM'],
    [503, 'SCOUT'],
  ] as const) {
    await t.test('shared planner, native claim and worker final check ' + cents + ' ' + signal, async () => {
      const { native } = await scenario(cents, variant, signal);
      const proof = await native('PREPARE');
      assert.equal(proof.budgetCents, cents);
      assert.ok(proof.plannedAllInCents <= cents);
      assert.equal(proof.limitMicros, signal === 'SCOUT' ? 520000 : 530000);
      await assert.rejects(native('PREPARE'), /duplicate_recross/);
      const claimed = await Promise.allSettled([native('CLAIM'), native('CLAIM')]);
      assert.deepEqual(claimed.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
      assert.equal(claimed.find((r) => r.status === 'rejected')?.reason.message, 'slot_changed');
      assert.deepEqual(await native('FINAL'), proof);
      await assert.rejects(native('FINAL'), /slot_changed/);
    });
  }
  for (const [fault, stage, reason] of [
    ['invalid_pin', 'PREPARE', /recross_inspection_pin/],
    ['wrong_tx', 'PREPARE', /recross_inspection_inactive/],
    ['no_selector', 'PREPARE', /recross_inspection_off/],
    ['stake', 'PREPARE', /recross_inspection_budget/],
    ['released_ticket', 'CLAIM', /recross_inspection_inactive/],
    ['source', 'CLAIM', /native_recross_claim_changed/],
    ['reserve', 'CLAIM', /native_recross_claim_changed/],
    ['source', 'FINAL', /native_recross_claim_changed/],
    ['reserve', 'FINAL', /native_recross_claim_changed/],
    ['aligned_reserve', 'FINAL', /direct_class_wire_terms_changed/],
    ['balance', 'FINAL', /recross_inspection_final_history/],
    ['other_order', 'FINAL', /native_recross_signed_order_changed/],
    ['other_client_id', 'FINAL', /native_recross_signed_order_changed/],
    ['stale_history', 'FINAL', /recross_inspection_final_history/],
    ['wrong_revision', 'FINAL', /production_pinned_stake_changed_or_unproven/],
    ['missing_final', 'FINAL', /recross_inspection_claim_scope/],
    ['stale_book', 'FINAL', /direct_class_wire_terms_changed/],
    ['late_fee', 'FINAL', /direct_class_wire_terms_changed/],
    ['bad_depth', 'FINAL', /direct_class_wire_terms_changed/],
  ] as const)
    await t.test('closed ' + stage + ' ' + fault, async () => {
      const { native } = await scenario(2503);
      if (stage !== 'PREPARE') await native('PREPARE');
      if (stage === 'FINAL') await native('CLAIM');
      await assert.rejects(native(stage, fault), reason);
    });
  await t.test('incumbent receipt cannot select the Flex checker', async () => {
    const { native } = await scenario(1500, CLASS_IOC_V2);
    await assert.rejects(native('PREPARE'), /recross_inspection_scope/);
  });
  for (const [reason, sql] of [
    ['revoked', 'UPDATE active SET revoked=true WHERE request_id=$1'],
    ['same cents and different revision', 'UPDATE configured SET revision=revision+1 WHERE account_id=$1'],
    ['fee model withdrawn', 'UPDATE configured SET fee_active=false WHERE account_id=$1'],
    ['credential withdrawn', 'UPDATE configured SET credential=NULL WHERE account_id=$1'],
    ['lost cash headroom', 'UPDATE configured SET cash_micros=20009999 WHERE account_id=$1'],
    ['other exposure', 'INSERT INTO v13_production_position VALUES($1,1,1)'],
    ['STOP', 'UPDATE configured SET stopped=true WHERE account_id=$1'],
    ['new lease', 'UPDATE private.kalshi_account_worker_lease SET fencing_token=10 WHERE execution_account_id=$1'],
    ['absent', 'DELETE FROM active WHERE request_id=$1'],
    ['UNKNOWN', "UPDATE v13_production_intent SET state='UNKNOWN',terminal=false WHERE account_id=$1"],
    ['partial', 'UPDATE v13_production_intent SET filled_hundredths=1 WHERE account_id=$1'],
    [
      'no post',
      "UPDATE v13_production_intent SET state='PROVEN_NOT_POSTED',exchange_order_id=NULL WHERE account_id=$1",
    ],
  ] as const)
    await t.test('race after CLAIM ' + reason, async () => {
      const { native, x } = await scenario(2001);
      await native('PREPARE');
      await native('CLAIM');
      const writer = await pool.connect();
      try {
        await writer.query('BEGIN');
        await writer.query('SELECT 1 FROM configured WHERE account_id=$1 FOR UPDATE', [x.account]);
        await writer.query(sql, [sql.includes('request_id') ? x.id : x.account]);
        const rejected = assert.rejects(native('FINAL'), /scope_changed|native_recross_original_or_slot_invalid/);
        let waiting = false;
        for (let j = 0; j < 100 && !waiting; j++) {
          waiting = (
            await writer.query(`SELECT EXISTS(SELECT FROM pg_stat_activity WHERE
            datname=current_database() AND usename='v13_inspection_worker'
            AND pg_backend_pid()=ANY(pg_blocking_pids(pid))) AS blocked`)
          ).rows[0].blocked;
          if (!waiting) await new Promise((r) => setTimeout(r, 3));
        }
        await writer.query('COMMIT');
        await rejected;
        assert.ok(waiting);
      } finally {
        await writer.query('ROLLBACK');
        writer.release();
      }
      assert.equal(
        (await pool.query('SELECT state FROM shadow_slot WHERE account_id=$1', [x.account])).rows[0].state,
        'CLAIM_CHECKED',
      );
    });
  await t.test('native code rechecks BRTI and signed history on final', async () => {
    const { native } = await scenario(2503);
    await native('PREPARE');
    await native('CLAIM');
    t.mock.timers.tick(2851);
    await assert.rejects(native('FINAL'), /native_recross_release_or_clock_changed/);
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
    10,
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
