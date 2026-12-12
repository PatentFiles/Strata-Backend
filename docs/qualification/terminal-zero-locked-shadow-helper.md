# Fixture-only locked shadow 

Exact passing source against existing venue-boundary fixture. New filename: artifacts/api-server/src/lib/v13-production/terminalZeroLockedShadow.fixture.ts. Mac native PostgreSQL 17.11 result: one would-evaluate telemetry, default off, wrong fence and policy refused, worker STOP refused, no real orders or runtime wiring. Uses current real account row and normalized signed test reads; not a separate approved deployment policy, durable claim, or executable crossing/market-order authority.

```ts
import {ProductionLedger} from './ledger';
import type {Snapshot} from './types';
import {inspectFreshCommittedTerminalZero} from './terminalZeroVenueBoundary.fixture';
type Row=Record<string,unknown>;
type Scope=Readonly<{accountId:string; ownerId:string; market:string; policyHash:string; releaseSha:string;
 holderId:string; fencingToken:string; credentialFingerprint:string;
 priorIntentId:string; earlierZeroObservedAtMs:number; candidateObservedId:string}>;
const at=(x:unknown)=>x instanceof Date?x.getTime():Date.parse(String(x));
const fail=(reason:string)=>({outcome:'REFUSED' as const,reason,executionAuthority:'NONE' as const});
/**
 * Test-only integration of current worker telemetry, signed mock GET reconciliation,
 * and the actual account/executor transaction primitive. Telemetry is not an order source.
 * Never imports/wires a transport or admission writer; never returns a token, request or permit.
 */
export async function inspectTerminalZeroUnderWorkerLock(ledger:ProductionLedger, opts:{
 readonly enabled?:boolean; readonly scope:Scope; readonly fixtureSnapshots:ReadonlyMap<string,Snapshot>;
 readonly now:()=>number;
}) {
 if(opts.enabled!==true)return fail('shadow_disabled');
 const s=opts.scope;
 if(ledger.accountId!==s.accountId)return fail('shadow_scope_changed');
 return await ledger.transaction(async(tx,a)=>{
  // Read current authoritative rows only after the real account lock is acquired.
  if(a.owner_user_id!==s.ownerId||a.kill_switch!==false||a.execution_enabled!==true||
     a.blocked_reason!==null||a.key_fingerprint!==s.credentialFingerprint)return fail('account_stopped_or_scope_changed');
  const [lease]=(await tx.query(`SELECT owner_user_id,holder_id,fencing_token,state,account_kill,arm_requested,credential_fingerprint,heartbeat_at
    FROM private.kalshi_account_worker_lease WHERE execution_account_id=$1 FOR SHARE`,[s.accountId])).rows;
  if(!lease||lease.owner_user_id!==s.ownerId||lease.holder_id!==s.holderId||String(lease.fencing_token)!==s.fencingToken||
    lease.state!=='owned'||lease.account_kill!==false||lease.arm_requested!==true||
    lease.credential_fingerprint!==s.credentialFingerprint)
   return fail('worker_lease_changed');
  const [row]=(await tx.query(`SELECT to_jsonb(i) intent,to_jsonb(o) observation,
    (SELECT count(*)::int FROM public.v13_production_intent j WHERE j.account_id=i.account_id AND NOT j.terminal
      AND NOT (j.kind='EXIT' AND private.strata_has_economic_exit_discharge(j.account_id,j.client_order_id))) unresolved,
    (SELECT count(*)::int FROM public.v13_production_position p WHERE p.account_id=i.account_id AND p.quantity_hundredths<>0) positions,
    (SELECT count(*)::int FROM public.v13_production_intent j WHERE j.account_id=i.account_id AND j.market=i.market AND j.kind='ENTRY') entry_count,
    src.entry_generation, d.facts,d.observed_at,d.direction
    FROM public.v13_production_intent i
    JOIN public.strata_direct_entry_source src ON src.id=i.direct_source_id AND src.account_id=i.account_id
    JOIN private.strata_live_decision_log_v1 d ON d.execution_account_id=i.account_id AND d.market_ticker=i.market
      AND d.owner_user_id=$3 AND d.release_commit_sha=$4 AND d.id=$5 AND d.policy_hash=$6 AND d.stage='OBSERVATION'
      AND d.reason_code='crossing_already_consumed' AND d.direct_source_id IS NULL
    JOIN LATERAL (SELECT x.* FROM public.v13_production_observation x WHERE x.account_id=i.account_id
      AND x.kind='RECONCILIATION' AND x.payload->>'fullSnapshotDigest'=$7 ORDER BY x.observed_at DESC,x.id DESC LIMIT 1) o ON true
    WHERE i.account_id=$1 AND i.id=$2 AND i.market=$8 AND i.policy_hash=$6`,
    [s.accountId,s.priorIntentId,s.ownerId,s.releaseSha,s.candidateObservedId,s.policyHash,a.evidence_digest,s.market])).rows;
  const now=opts.now(), validAge=(t:number)=>Number.isSafeInteger(t)&&t<=now&&now-t<=5000;
  if(!row||row.entry_count!==1||row.entry_generation!==1||!validAge(at(lease.heartbeat_at)))return fail('locked_original_or_observation_unavailable');
  const seen=at(row.observed_at), f=row.facts as Row;
  const ages=[f?.btcProviderAgeMs,f?.btcReceiveAgeMs,f?.marketAgeMs];
  if(!validAge(seen)||seen<=s.earlierZeroObservedAtMs||f?.freshCross!==true||f?.qualifyingTrigger!==true||
    !ages.every(v=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0&&now-seen+v<=5000)||
    (row.direction==='UP'?!(Number(f.previousBuffer)<0):row.direction==='DOWN'?!(Number(f.previousBuffer)>0):true))
   return fail('later_observation_not_fresh_distinct_cross');
  const snapshot=typeof a.evidence_digest==='string'?opts.fixtureSnapshots.get(a.evidence_digest):undefined;
  if(!snapshot)return fail('current_signed_worker_snapshot_missing');
  const p=inspectFreshCommittedTerminalZero({accountId:s.accountId, ownerId:s.ownerId,intentId:s.priorIntentId,
    account:a as unknown as Row,intent:row.intent,observation:row.observation,snapshot,nowMs:now,
    localNonterminalCount:row.unresolved,localPositionCount:row.positions});
  return p.ok?{outcome:'SHADOW_WOULD_EVALUATE' as const,executionAuthority:'NONE' as const}:fail(p.reason);
 },{lockTimeoutMs:1200});
}

```
