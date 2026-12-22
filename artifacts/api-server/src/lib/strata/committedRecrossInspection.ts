// Non-executable predecessor contract. No selector is defined by an application
// build. The exact disposable launcher alone defines this compile-time symbol.
import type { PoolClient } from '@workspace/db';
import { digest, requireProof } from '../v13-production/types';
import type { ClassExecutionCeiling } from '../v13ClassIocTerms';

declare const __STRATA_DISPOSABLE_COMMITTED_RECROSS__: boolean;
function isolated() {
  const e = process.env;
  requireProof(
    typeof __STRATA_DISPOSABLE_COMMITTED_RECROSS__ !== 'undefined' &&
      __STRATA_DISPOSABLE_COMMITTED_RECROSS__ === true &&
      e.NODE_TEST_CONTEXT === 'child-v8' &&
      e.STRATA_TEST_COMMITTED_RECROSS === 'committed_v1' &&
      e.STRATA_OFFLINE_ORDERS_DISABLED === 'true' &&
      e.LIVE_EXECUTION_ENABLED === 'false' &&
      e.V13_PRODUCTION_EXECUTION_ENABLED === 'false' &&
      e.FORWARD_TEST_PRODUCTION_WORKER_ENABLED === 'false' &&
      !e.RAILWAY_PROJECT_ID &&
      !e.RAILWAY_SERVICE_ID &&
      !e.RAILWAY_ENVIRONMENT_ID &&
      e.DATABASE_URL === e.V13_DISPOSABLE_DATABASE_URL &&
      /^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/.test(e.DATABASE_URL ?? ''),
    'recross_inspection_off',
  );
}

export type CommittedInspection = Readonly<{
  executionAuthority: false;
  account: string;
  owner: string;
  release: string;
  request: string;
  pin: string;
  cents: number;
  revision: number;
  epoch: string;
  policy: string;
  credential: string;
  cash: string;
  evidence: string;
  reconciledAt: number;
  fee: string;
  holder: string;
  fence: string;
  stage: 'PREPARE' | 'CLAIM' | 'FINAL';
}>;
const active = new WeakMap<CommittedInspection, { tx: PoolClient; xid: string }>();

// The prior pin is held by the isolated test after verifying the saved
// signature and AAL2 identity. A stored row by itself is insufficient.
// Re-read under the worker's own account-first lock for each short-lived use.
export async function inspectCommitted<T>(
  tx: PoolClient,
  account: string,
  request: string,
  pin: string,
  stage: CommittedInspection['stage'],
  visit: (w: CommittedInspection) => Promise<T>,
): Promise<T> {
  isolated();
  const login = await tx.query(
    `SELECT current_user=session_user AND session_user='v13_inspection_worker'
      AND current_database()=$1 AND inet_server_port()=$2 AND inet_client_addr()='127.0.0.1'::inet
      AND inet_server_addr()='127.0.0.1'::inet AND current_setting('server_version_num')::int/10000=17
      AND NOT rolsuper AND NOT rolbypassrls AND NOT rolinherit AS isolated
    FROM pg_roles WHERE rolname=session_user`,
    [new URL(process.env.DATABASE_URL!).pathname.slice(1), Number(new URL(process.env.DATABASE_URL!).port)],
  );
  requireProof(login.rows[0]?.isolated === true, 'recross_inspection_role');
  const locked = await tx.query(
    `SELECT pg_current_xact_id()::text AS xid FROM public.configured
    WHERE account_id=$1 FOR UPDATE`,
    [account],
  );
  const xid = locked.rows[0]?.xid;
  requireProof(locked.rowCount === 1 && xid, 'recross_inspection_account');
  const result = await tx.query(
    `SELECT t.proof, t.scope, g.start_cash_digest,
      w.holder_id,w.fencing_token::text,a.credential,a.revision::text,a.cents,
      a.cash_micros,a.evidence_digest,a.observed_ms
    FROM public.configured a JOIN public.ready b ON b.id=$2 AND b.started
    JOIN public.saved t ON t.nonce=b.nonce AND t.scope=b.scope
    JOIN public.active g ON g.nonce=t.nonce AND g.request_id=b.id AND g.scope=t.scope
    JOIN private.kalshi_account_worker_lease w ON w.execution_account_id=a.account_id
    WHERE a.account_id=$1 AND pg_current_xact_id()::text=$3 AND NOT g.revoked
      AND NOT t.execution_authority AND NOT g.execution_authority
      AND t.xmin::text<>$3 AND g.xmin::text<>$3 AND b.xmin::text<>$3
      AND t.scope->>'variant'='DIRECT_CHAMPION_FLEX_ALL_IN_V1' AND a.mode=t.scope->>'variant'
      AND t.scope->>'accountId'=a.account_id AND t.scope->>'ownerId'=a.own::text
      AND t.scope->>'nonce'=t.nonce::text AND t.scope->>'requestId'=b.id::text
      AND t.scope->>'policyHash'=a.policy_hash AND t.scope->>'controlEpoch'=a.epoch::text
      AND t.scope->>'releaseSha'=a.release_sha AND t.scope->>'credentialFingerprint'=a.credential
      AND t.scope->>'stakeCents'=a.cents::text AND t.scope->>'stakeRevision'=a.revision::text
      AND t.scope->>'priorStakeRevision'=(a.revision-1)::text AND a.revision>=2
      AND a.cents BETWEEN 500 AND 4500 AND a.cash_micros>=a.cents::bigint*10000
      AND a.reserved_micros=0 AND a.fee_active AND a.custody_active AND NOT a.stopped
      AND w.owner_user_id=a.own AND w.credential_fingerprint=a.credential AND w.state='owned'
      AND NOT w.account_kill AND w.arm_requested AND w.holder_id IS NOT NULL AND w.fencing_token>0
      AND w.heartbeat_at BETWEEN clock_timestamp()-interval '5 seconds' AND clock_timestamp()
    FOR SHARE OF a,b,t,g,w`,
    [account, request, xid],
  );
  const row = result.rows[0],
    s = row?.scope;
  requireProof(
    result.rowCount === 1 &&
      s.executionAuthority === false &&
      Number.isSafeInteger(s.stakeRevision) &&
      s.stakeCents === row.cents &&
      s.stakeRevision === s.priorStakeRevision + 1 &&
      s.tradePolicy?.stakeCents === row.cents &&
      s.tradePolicy.allInCents === row.cents &&
      s.tradePolicy.requireFullDepth === true &&
      s.tradePolicy.maxOpenPositions === 1 &&
      s.tradePolicy.limitCents === 4500 &&
      s.tradePolicy.holding === 'HOLD_TO_SETTLEMENT_V1' &&
      s.tradePolicy.owner === s.ownerId &&
      s.tradePolicy.account === account &&
      s.tradePolicy.mode === s.variant &&
      s.tradePolicy.sourceEpoch + 1 === s.controlEpoch &&
      s.binding?.issuerRevision === s.releaseSha &&
      s.binding.mode === 'OWNER_ONLY' &&
      s.binding.custody === s.custodyId &&
      s.releaseSha === process.env.RAILWAY_GIT_COMMIT_SHA &&
      ['PREPARE', 'CLAIM', 'FINAL'].includes(stage) &&
      Number.isSafeInteger(Number(row.observed_ms)) &&
      Number(row.observed_ms) <= Date.now() &&
      Date.now() - Number(row.observed_ms) < 5000,
    'recross_inspection_scope',
  );
  const lease = {
    holderId: row.holder_id,
    fencingToken: row.fencing_token,
    credentialFingerprint: row.credential,
    releaseSha: s.releaseSha,
  };
  requireProof(
    pin === digest({ scope: s, lease, start: row.start_cash_digest, proof: row.proof }),
    'recross_inspection_pin',
  );
  const w: CommittedInspection = Object.freeze({
    executionAuthority: false,
    account,
    request,
    owner: s.ownerId,
    release: s.releaseSha,
    pin,
    cents: row.cents,
    revision: s.stakeRevision,
    epoch: String(s.controlEpoch),
    policy: s.policyHash,
    credential: row.credential,
    fee: s.feeDigest,
    holder: row.holder_id,
    fence: row.fencing_token,
    cash: row.cash_micros,
    evidence: row.evidence_digest,
    reconciledAt: Number(row.observed_ms),
    stage,
  });
  active.set(w, { tx, xid });
  try {
    const output = await visit(w);
    await checkInspectionTransaction(w, tx);
    return output;
  } finally {
    active.delete(w);
  }
}

export function inspectionBudget(w: CommittedInspection, c: ClassExecutionCeiling | undefined): number {
  isolated();
  requireProof(
    active.has(w) &&
      w.executionAuthority === false &&
      c &&
      w.policy === c.policyHash &&
      w.request === c.runId &&
      w.release === c.releaseSha &&
      w.epoch === c.controlEpoch &&
      w.account === c.accountId &&
      w.owner === c.ownerId,
    'recross_inspection_inactive',
  );
  return w.cents;
}

export async function checkInspectionTransaction(w: CommittedInspection, tx: PoolClient) {
  isolated();
  const scope = active.get(w);
  requireProof(scope && scope.tx === tx, 'recross_inspection_inactive');
  const { rows } = await tx.query('SELECT pg_current_xact_id_if_assigned()::text AS xid');
  requireProof(rows[0]?.xid === scope.xid, 'recross_inspection_transaction');
}
