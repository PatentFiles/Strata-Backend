import { createHash } from 'node:crypto';
import type { ArmQuery, OwnerArmFence } from './ownerArmContext';
import { authenticatedArmSession } from './supabaseAuth';

// Inert rehearsal ONLY. The candidate V3 policy is never installed on an
// account, never used to size an entry and never substitutes for a V2 check.
// Existing approval tables remain immutable. No release/worker ACL is added.
type Stage = 'START' | 'CLAIM' | 'CLAIMED' | 'PREPARE' | 'FINAL';
type Scope = { accountId: string; ownerId: string; sha: string; requestId?: string; epoch?: string };
type Stake = { cents: number; revision: number };
const authorityError = 'flex_shadow_permission_changed';
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
export const flexShadowRequested = () =>
  process.env.NODE_ENV === 'test' && process.env.STRATA_TEST_FLEX_SHADOW_SHA !== undefined;
export function rejectUnapprovedFlex(policySource: unknown) {
  if (policySource === 'DIRECT_CHAMPION_FLEX_ALL_IN_V1') throw Error('flex_execution_not_authorized');
}

function requireDisposable(sha: string) {
  const e = process.env;
  if (
    !/^[a-f0-9]{40}$/.test(sha) ||
    e.STRATA_TEST_FLEX_SHADOW_SHA !== sha ||
    e.RAILWAY_GIT_COMMIT_SHA !== sha ||
    e.NODE_ENV !== 'test' ||
    e.RAILWAY_ENVIRONMENT_ID ||
    e.RAILWAY_SERVICE_ID ||
    e.RAILWAY_PROJECT_ID ||
    e.STRATA_OFFLINE_ORDERS_DISABLED !== 'true' ||
    e.LIVE_EXECUTION_ENABLED !== 'false' ||
    e.V13_PRODUCTION_EXECUTION_ENABLED !== 'false' ||
    e.FORWARD_TEST_PRODUCTION_WORKER_ENABLED !== 'false' ||
    e.DATABASE_URL !== e.V13_DISPOSABLE_DATABASE_URL ||
    !/^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/.test(e.DATABASE_URL ?? '')
  )
    throw Error('flex_shadow_requires_offline_disposable');
}

// Caller holds account FOR UPDATE first. Read the exact committed inert SAVE,
// READY and proposed run, separately from the still-authoritative live-policy
// predecessor. Same amount only. The candidate revision is the next revision,
// not an implicit edit to the configured stake. Nothing returned grants orders.
const sql = `
SELECT g.request_id::text AS request,
  encode(sha256(convert_to(jsonb_build_array(g.receipt_id,g.saved_receipt_id,g.request_id,
    g.owner_id,g.account_id,g.control_epoch,g.release_sha,g.policy_id,g.policy_hash,g.stake_revision,
    g.stake_cents,g.fee_model_id,g.fee_digest,g.cash_digest,g.owner_session_digest,g.custody_id,
    t.decision_digest,t.prior_policy_hash,t.prior_policy_id,t.prior_stake_revision,
    st.challenge_digest,r.final_key_fingerprint,extract(epoch FROM g.issued_at),extract(epoch FROM g.start_by))::text,
    'UTF8')),'hex') AS pin,
  encode(sha256(convert_to(w.holder_id,'UTF8')),'hex') AS holder,w.fencing_token::text AS token
FROM public.v13_production_account a
JOIN public.v13_live_money_policy p ON p.id=a.policy_id AND p.execution_account_id=a.id
JOIN public.strata_configured_stake s ON s.execution_account_id=a.id
JOIN private.strata_owner_arm_attempt r ON r.execution_account_id=a.id AND r.owner_user_id=a.owner_user_id
JOIN private.kalshi_account_worker_lease w ON w.execution_account_id=a.id AND w.owner_user_id=a.owner_user_id
JOIN private.strata_champion_flex_ready_v3 b ON b.request_id=r.request_id
JOIN private.strata_champion_flex_active_run_v3 g ON g.request_id=b.request_id AND g.saved_receipt_id=b.saved_receipt_id
JOIN private.strata_champion_flex_transition_v3 t ON t.nonce=g.saved_receipt_id
JOIN private.strata_champion_flex_staged_receipt_v3 st ON st.nonce=t.nonce
WHERE current_user=session_user AND session_user='v13_test' AND current_database() ~ '^v13_disposable_[0-9]+$'
  AND inet_server_addr()='127.0.0.1'::inet AND inet_client_addr()='127.0.0.1'::inet
  AND a.id=$1 AND a.owner_user_id=$2::uuid AND a.subaccount=1 AND a.exchange_index=2 AND a.commissioned
  AND a.execution_enabled AND NOT a.kill_switch AND a.blocked_reason IS NULL AND a.cash_precision_verified
  AND r.control_epoch=a.owner_control_epoch AND r.release_commit_sha=$3
  AND ($4::uuid IS NULL OR r.request_id=$4) AND ($5::bigint IS NULL OR r.control_epoch=$5)
  AND r.final_policy_hash=p.policy_hash AND p.state='APPROVED' AND p.entry_limit_source<>'DIRECT_CHAMPION_FLEX_ALL_IN_V1'
  AND r.final_stake_cents=s.configured_stake_cents AND r.final_key_fingerprint=a.key_fingerprint
  AND r.final_fee_digest=a.fee_artifact_digest AND r.final_fee_digest=g.fee_digest
  AND NOT st.execution_authority AND NOT t.execution_authority AND NOT b.execution_authority AND NOT g.execution_authority
  AND st.owner_user_id=g.owner_id AND st.execution_account_id=a.id AND st.release_sha=$3
  AND st.previous_policy_id=p.id AND st.previous_policy_hash=p.policy_hash
  AND st.fee_artifact_digest=t.fee_digest AND st.stake_cents=g.stake_cents AND st.configured_stake_revision=s.revision
  AND st.owner_session_digest=t.owner_session_digest AND st.control_epoch=t.control_epoch AND st.custody_id=g.custody_id
  AND st.transition_xid=t.transition_xid AND t.transition_xid IS DISTINCT FROM pg_current_xact_id_if_assigned()
  AND t.account_id=a.id AND t.owner_id=g.owner_id AND t.release_sha=$3 AND t.control_epoch+1=r.control_epoch
  AND t.prior_policy_id=p.id AND t.prior_policy_hash=p.policy_hash AND t.prior_stake_revision=s.revision
  AND t.next_policy_id=g.policy_id AND t.next_policy_hash=g.policy_hash AND t.stake_cents=g.stake_cents
  AND t.next_fee_model_id=g.fee_model_id AND t.fee_digest=g.fee_digest
  AND st.accepted_at<=t.confirmed_at AND t.confirmed_at<=r.created_at AND r.created_at<=g.issued_at
  AND b.owner_id=g.owner_id AND b.account_id=a.id AND b.release_sha=$3 AND b.control_epoch=r.control_epoch
  AND b.owner_session_digest=g.owner_session_digest AND b.policy_hash=g.policy_hash
  AND b.fee_model_id=g.fee_model_id AND b.fee_digest=g.fee_digest
  AND b.stake_cents=g.stake_cents AND b.stake_revision=g.stake_revision
  AND g.owner_id=a.owner_user_id AND g.account_id=a.id AND g.release_sha=$3 AND g.control_epoch=r.control_epoch
  AND g.stake_cents=s.configured_stake_cents AND g.stake_revision=s.revision+1 AND g.revoked_at IS NULL
  AND g.issued_at<=clock_timestamp() AND g.cash_digest=a.evidence_digest
  AND g.xmin IS DISTINCT FROM pg_current_xact_id_if_assigned()::xid
  AND (($6::text IN ('PREPARE','FINAL') AND r.state='STARTED')
    OR ($6 IN ('START','CLAIM','CLAIMED') AND r.state='STARTING' AND g.owner_session_digest=$7
      AND g.start_by>clock_timestamp() AND r.expires_at>clock_timestamp()))
  AND ($8::int IS NULL OR (s.configured_stake_cents=$8 AND s.revision=$9::bigint))
  AND NOT w.account_kill AND w.credential_fingerprint=r.final_key_fingerprint
  AND (($6='START' AND w.state='released' AND NOT w.arm_requested)
    OR ($6<>'START' AND w.state='owned' AND w.arm_requested AND w.holder_id IS NOT NULL AND w.fencing_token>0))
  AND ($6<>'CLAIM' OR w.xmin=pg_current_xact_id()::xid)
LIMIT 2 FOR SHARE OF p,s,r,w,b,g,t,st`;

async function read(tx: ArmQuery, stage: Stage, scope: Scope, stake?: Stake) {
  requireDisposable(scope.sha);
  const session = stake ? undefined : authenticatedArmSession(scope.ownerId);
  const { rows } = await tx.query(sql, [
    scope.accountId,
    scope.ownerId,
    scope.sha,
    scope.requestId ?? null,
    scope.epoch ?? null,
    stage,
    session?.digest ?? null,
    stake?.cents ?? null,
    stake?.revision ?? null,
  ]);
  const row = rows[0];
  if (
    rows.length !== 1 ||
    !row ||
    typeof row.pin !== 'string' ||
    !/^[a-f0-9]{64}$/.test(row.pin) ||
    typeof row.request !== 'string' ||
    (session && authenticatedArmSession(scope.ownerId).digest !== session.digest)
  )
    throw Error(authorityError);
  return { pin: row.pin, id: 'direct-flex-shadow:' + row.request, holder: row.holder, token: row.token };
}

export async function readFlexShadowStart(tx: ArmQuery, f: OwnerArmFence) {
  return (await read(tx, 'START', f)).pin;
}

// Only the local, owner-scoped Direct simulator uses this read. A new
// process without the pin must never downgrade an existing shadow claim.
export async function refuseUnpinnedShadow(tx: ArmQuery, account: string) {
  const result = await tx.query(
    `SELECT 1 FROM public.v13_production_observation
    WHERE account_id=$1 AND kind='FLEX_SHADOW_CLAIM_V3' LIMIT 1`,
    [account],
  );
  if (result.rows.length) throw Error('flex_shadow_pin_withdrawn');
}

export async function recordFlexShadowClaim(tx: ArmQuery, f: OwnerArmFence, holder: string, token: number) {
  const r = await read(tx, 'CLAIM', f);
  if (!('flexShadow' in f) || f.flexShadow !== r.pin || r.holder !== hash(holder) || r.token !== String(token))
    throw Error(authorityError);
  const result = await tx.query(
    `WITH witness AS (SELECT jsonb_build_object('pin',$3::text,'holder',$4::text,
      'token',$5::text,'executionAuthority','NONE') AS payload)
    INSERT INTO public.v13_production_observation(id,account_id,kind,payload,digest)
      SELECT $1,$2,'FLEX_SHADOW_CLAIM_V3',payload,encode(sha256(convert_to(payload::text,'UTF8')),'hex')
      FROM witness RETURNING id`,
    [r.id, f.accountId, r.pin, r.holder, r.token],
  );
  if (result.rows.length !== 1) throw Error(authorityError);
}

export async function checkFlexShadowClaim(tx: ArmQuery, f: OwnerArmFence) {
  const r = await read(tx, 'CLAIMED', f);
  if (!('flexShadow' in f) || f.flexShadow !== r.pin) throw Error(authorityError);
  await witness(tx, f.accountId, r);
}

async function witness(tx: ArmQuery, account: string, r: Awaited<ReturnType<typeof read>>) {
  const rows = await tx.query(
    `SELECT id FROM public.v13_production_observation
    WHERE id=$1 AND account_id=$2 AND kind='FLEX_SHADOW_CLAIM_V3'
      AND payload=jsonb_build_object('pin',$3::text,'holder',$4::text,'token',$5::text,'executionAuthority','NONE')
      AND digest=encode(sha256(convert_to(payload::text,'UTF8')),'hex') FOR SHARE`,
    [r.id, account, r.pin, r.holder, r.token],
  );
  if (rows.rows.length !== 1) throw Error('flex_shadow_claim_changed');
}

export async function readFlexShadowEntry(
  tx: ArmQuery,
  stage: 'PREPARE' | 'FINAL',
  accountId: string,
  ownerId: string,
  stake: Stake,
  pin?: unknown,
) {
  const r = await read(
    tx,
    stage,
    { accountId, ownerId, sha: process.env.RAILWAY_GIT_COMMIT_SHA ?? '' },
    stake,
  );
  if (stage === 'FINAL' && pin !== r.pin) throw Error(authorityError);
  await witness(tx, accountId, r);
  return r.pin;
}
