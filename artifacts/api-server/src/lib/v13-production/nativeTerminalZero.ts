import {championBudget} from '../v13ClassIocTerms';
import {checkInspectionTransaction,inspectionBudget,type CommittedInspection} from "../strata/committedRecrossInspection";
import {matchesClassTerms,type ClassExecutionCeiling} from "../v13ClassIocTerms";
import type {PoolClient} from "@workspace/db";
import {decisionBrtiStatus,isCurrentDecisionBrti,type DecisionBrtiEvent} from "../brtiDecisionEvents";
import {liveBrtiMode} from "../strata/liveBrtiRelease";
import {canonical,digest,requireProof,type Snapshot} from "./types";
import {identity,type Account,type ReconciliationReceipt} from "./ledger";
import type {DirectEvaluation} from "./directEntrySource";
import {signedRecrossFailure} from "./nativeRecrossAudit";
import {reconciliationObservation} from "./reconciliationObservation";

export const nativeKey=(market:string)=>market+":brti-zero:1";
export function nativeRecrossSelected(sha:string) {
  return process.env.STRATA_NATIVE_ZERO_RECROSS_ENABLED==="true" &&
    process.env.STRATA_NATIVE_ZERO_RECROSS_SHA===sha && /^[0-9a-f]{40}$/.test(sha) &&
    liveBrtiMode(sha)==="kalshi_authenticated_5hz";
}
export type NativeOrigin=Readonly<{
  kind:"NATIVE_BRTI_ZERO_V1"; originalId:string; orderId:string; previous:DecisionBrtiEvent;
  beforeId:string; currentId:string; policyHash:string;
}>;
type Proof={id:string;snapshot:Snapshot;committedBy:number};
const at=(value:unknown)=>new Date(String(value)).getTime();

function flat(s:Snapshot) {
  return s.authenticated===true && s.complete===true && s.cashExact===true &&
    s.unexplainedCashActivity===false && s.positions.every(p=>p.quantityHundredths==="0") &&
    s.orders.every(o=>o.terminal===true);
}
function uniqueZero(s:Snapshot,market:string) {
  const buys=s.orders.filter(o=>o.request.market===market&&o.request.action==="BUY");
  const o=buys[0];
  if(!o||buys.length!==1||!flat(s)||!o.orderId||o.request.timeInForce!=="IOC"||
    o.request.reduceOnly!==false||o.filledHundredths!=="0"||
    !/^v13p-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(o.request.clientOrderId)||
    s.orders.filter(x=>x.orderId===o.orderId||x.request.clientOrderId===o.request.clientOrderId).length!==1||
    s.fills.some(f=>f.market===market||f.orderId===o.orderId||f.clientOrderId===o.request.clientOrderId))return null;
  return o;
}
export function currentCross(source:DirectEvaluation,previous:DecisionBrtiEvent) {
  const next=source.brti;
  // The previous side is a historical witness, proven current by the
  // producer when the crossing formed. Recheck its exact retained event and
  // continuity. Only the new event is the execution quote at every fence.
  return !!next&&decisionBrtiStatus(previous)!=="invalid"&&isCurrentDecisionBrti(next)&&
    previous.generation===next.generation&&previous.continuity===next.continuity&&
    previous.sid===next.sid&&previous.seq<next.seq&&previous.sourceTimestampMs<next.sourceTimestampMs&&
    next.sourceTimestampMs-previous.sourceTimestampMs<=5000&&
    previous.receivedAtMs<next.receivedAtMs&&next.receivedAtMs-previous.receivedAtMs<=5000&&source.fresh_cross&&source.qualifying_trigger&&
    !source.price_retry_of&&!source.bot_strategy_id;
}

// One owned executor only. Receipts enter after successful native signed
// reconciliation. Neither a stored summary nor a candidate record can seed it.
export class NativeTerminalZero {
  #before:Proof|null=null;
  #current:Proof|null=null;
  constructor(private readonly releaseSha:string,private readonly policyHash:string,
    private readonly admitted:()=>boolean) {}
  reset(){this.#before=null;this.#current=null;}
  active(){return nativeRecrossSelected(this.releaseSha)&&this.admitted();}
  observe(receipt:ReconciliationReceipt,snapshot:Snapshot,committedBy:number){
    if(!this.active()||!flat(snapshot)||!Number.isSafeInteger(committedBy)||committedBy<snapshot.observedAtMs){
      this.reset();return;
    }
    this.#before=this.#current;
    this.#current={id:receipt.observationId,snapshot:structuredClone(snapshot),committedBy};
  }
  identify(source:DirectEvaluation,previous:DecisionBrtiEvent):NativeOrigin|null {
    const b=this.#before,c=this.#current;
    if(!b||!c||b.id===c.id||!this.active()||!currentCross(source,previous)||
      source.worker_pin?.releaseSha!==this.releaseSha||source.execution_environment!=="LIVE_OBSERVATION"||
      b.committedBy>=Math.min(previous.sourceTimestampMs,previous.receivedAtMs,source.original_oldest_ms,c.snapshot.observedAtMs))return null;
    const first=uniqueZero(b.snapshot,source.market_ticker),current=uniqueZero(c.snapshot,source.market_ticker);
    if(!first||!current||canonical(first)!==canonical(current))return null;
    return {kind:"NATIVE_BRTI_ZERO_V1",originalId:first.request.clientOrderId.slice(5),
      orderId:first.orderId,previous,beforeId:b.id,currentId:c.id,policyHash:this.policyHash};
  }
  assertClock(source:DirectEvaluation,now:number) {
    const pin=source.native_zero;
    requireProof(pin&&this.active()&&pin.policyHash===this.policyHash&&currentCross(source,pin.previous)&&
      source.crossing_key===nativeKey(source.market_ticker)&&source.worker_pin?.releaseSha===this.releaseSha&&
      now>=source.original_oldest_ms&&now-source.original_oldest_ms<=5000&&now<source.market_close_ms&&
      now>=pin.previous.sourceTimestampMs&&now-pin.previous.sourceTimestampMs<=5000,
      "native_recross_release_or_clock_changed");
  }
  // Always invoked inside the executor's account lock. The same original IOC
  // must be present in BOTH complete signed snapshots and the final fresh read.
  assertLocked(tx:PoolClient,a:Account,source:DirectEvaluation,policy:string,now:number,
    claimed?:{id:string;reserved:string;state:"PREPARED"|"DISPATCHED";snapshot?:Snapshot},
    ceiling?:ClassExecutionCeiling) {
    return this.#assertBound(championBudget(ceiling),tx,a,source,policy,now,claimed,ceiling);
  }

  // This is an audit of an inert row in disposable PostgreSQL. The live limit comes from the policy-bound ceiling.
  async inspectCommittedClaim(w:CommittedInspection,tx:PoolClient,a:Account,source:DirectEvaluation,policy:string,now:number,
    claimed?:{id:string;reserved:string;state:"PREPARED"|"DISPATCHED";snapshot?:Snapshot},
    ceiling?:ClassExecutionCeiling) {
    const limit=inspectionBudget(w,ceiling);
    await checkInspectionTransaction(w,tx);
    requireProof(w.policy===policy&&w.credential===a.key_fingerprint&&w.holder===source.worker_pin?.holderId&&
      w.cash===a.cash_micros&&w.evidence===a.evidence_digest&&w.reconciledAt===a.reconciled_at?.getTime()&&
      w.fence===source.worker_pin?.fencingToken&&source.account_id===w.account&&source.owner_user_id===w.owner&&
      (w.stage==="PREPARE"?claimed===undefined:w.stage==="CLAIM"?claimed?.state==="PREPARED":
        claimed?.state==="DISPATCHED"&&!!claimed.snapshot),"recross_inspection_claim_scope");
    const lockedAt=Date.now();
    requireProof(lockedAt>=now,"recross_inspection_time");
    await this.#assertBound(limit,tx,a,source,policy,lockedAt,claimed,ceiling);
    return {executionAuthority:false as const,stage:w.stage};
  }

  async #assertBound(limitCents:number,tx:PoolClient,a:Account,source:DirectEvaluation,policy:string,now:number,
    claimed?:{id:string;reserved:string;state:"PREPARED"|"DISPATCHED";snapshot?:Snapshot},
    ceiling?:ClassExecutionCeiling) {
    this.assertClock(source,now);
    const o=source.native_zero!,b=this.#before,c=this.#current;
    requireProof(b&&c&&policy===this.policyHash&&a.id===source.account_id&&a.owner_user_id===source.owner_user_id&&
      a.owner_held_policy!=null&&a.commissioned&&!a.kill_switch&&a.execution_enabled&&a.blocked_reason===null&&String(a.subaccount)==="1"&&String(a.exchange_index)==="2"&&
      a.key_fingerprint===source.worker_pin!.credentialFingerprint&&a.reserved_micros===(claimed?.reserved??"0")&&
      canonical(this.identify(source,o.previous))===canonical(o)&&a.evidence_digest===digest(c.snapshot)&&
      a.reconciled_at?.getTime()===c.snapshot.observedAtMs&&a.cash_micros===c.snapshot.cashMicros,
      "native_recross_owner_or_reconciliation_changed");
    const {rows}=await tx.query(`SELECT to_jsonb(i) AS original,s.evidence_bytes,
        to_jsonb(q) AS earlier,to_jsonb(r) AS latest,
        (SELECT count(*)::int FROM public.v13_production_intent j WHERE j.account_id=i.account_id AND j.id<>i.id
          AND ($6::text IS NULL OR j.id<>$6) AND ((j.kind='ENTRY' AND j.market=i.market)
            OR j.reserved_micros<>0 OR (NOT j.terminal AND NOT (j.kind='EXIT' AND
              private.strata_has_economic_exit_discharge(j.account_id,j.client_order_id))))) AS other,
        EXISTS(SELECT 1 FROM public.v13_production_position p WHERE p.account_id=i.account_id
           AND (p.quantity_hundredths<>0 OR p.basis_micros<>0)) AS exposure
      FROM public.v13_production_intent i JOIN public.strata_direct_entry_source s
       ON s.id=i.direct_source_id AND s.account_id=i.account_id AND s.market_ticker=i.market
       AND s.crossing_key=i.crossing_key AND i.crossing_key=i.market||':first' AND s.entry_generation=1
      JOIN public.v13_production_observation q ON q.id=$4 AND q.account_id=i.account_id
      JOIN public.v13_production_observation r ON r.id=$5 AND r.account_id=i.account_id
      JOIN private.kalshi_account_worker_lease l ON l.execution_account_id=i.account_id
      WHERE i.id=$1 AND i.account_id=$2 AND i.market=$3 AND l.arm_requested AND NOT l.account_kill
        AND l.state='owned' AND l.owner_user_id=$7 AND l.holder_id=$8 AND l.fencing_token=$9::bigint
        AND l.credential_fingerprint=$10 AND l.financial_account_id=$11
        AND l.heartbeat_at BETWEEN clock_timestamp()-interval '5 seconds' AND clock_timestamp()
      FOR SHARE OF i,s,l`,
      [o.originalId,a.id,source.market_ticker,b.id,c.id,claimed?.id??null,a.owner_user_id,
        source.worker_pin!.holderId,source.worker_pin!.fencingToken,a.key_fingerprint,a.kalshi_connection_id]);
    const row=rows[0],i=row?.original;
    requireProof(rows.length===1&&row.other===0&&!row.exposure&&i.kind==="ENTRY"&&i.state==="TERMINAL"&&
      i.terminal===true&&i.cancel_attempted===false&&String(i.filled_hundredths)==="0"&&String(i.reserved_micros)==="0"&&
      i.exchange_order_id===o.orderId&&i.client_order_id==="v13p-"+i.id&&i.policy_hash===policy&&
      i.evaluation_id===null&&i.direct_source_id!==source.id&&at(i.created_at)<=at(i.dispatch_at)&&
      i.capability_digest===digest({id:i.id,request:i.request,decision:i.decision,policyHash:policy,fee:i.fee_fingerprint}),
      "native_recross_original_or_slot_invalid");
    const original=JSON.parse(row.evidence_bytes).source;
    requireProof(original.id===i.direct_source_id&&original.account_id===a.id&&original.owner_user_id===a.owner_user_id&&
      original.market_ticker===i.market&&original.market_close_ms===source.market_close_ms&&original.target===source.target&&
      original.worker_pin?.credentialFingerprint===a.key_fingerprint&&original.worker_pin?.releaseSha===this.releaseSha&&
      original.brti&&original.brti.sourceTimestampMs<o.previous.sourceTimestampMs&&
      !original.class_refusal_of&&!original.price_retry_of&&!original.native_zero&&!original.bot_strategy_id&&
      canonical(original)===canonical(i.decision.source),"native_recross_original_source_invalid");
    const initial=i.decision.executionCeiling as ClassExecutionCeiling|undefined;
    if(initial!==undefined||ceiling!==undefined) {
      // A distinct tick may have a different observed offer. It cannot change
      // the authorized class, run, owner, release, fee model, or maximum.
      requireProof(initial&&ceiling&&matchesClassTerms(initial,original.signal,original.entry_offer)&&
        matchesClassTerms(ceiling,source.signal,source.entry_offer)&&initial.policyHash===policy&&
        initial.executionCeilingMicros===i.request.limitMicros&&i.request.timeInForce==="IOC"&&
        canonical({...initial,observedOffer:source.entry_offer})===canonical(ceiling),
        "native_recross_class_authority_changed");
    }
    for(const [proof,obs] of [[b,row.earlier],[c,row.latest]] as const) {
      const summary=reconciliationObservation(proof.snapshot);
      requireProof(obs.kind==="RECONCILIATION"&&obs.digest===digest(summary)&&canonical(obs.payload)===canonical(summary)&&
        at(obs.observed_at)>=proof.snapshot.observedAtMs&&at(obs.observed_at)<=now,
        "native_recross_observation_invalid");
    }
    requireProof(at(row.earlier.observed_at)<Math.min(o.previous.sourceTimestampMs,o.previous.receivedAtMs,source.original_oldest_ms),
      "native_recross_before_commit");
    if(claimed){
      const result=await tx.query(`SELECT id FROM public.v13_production_intent WHERE id=$1 AND account_id=$2
        AND direct_source_id=$3 AND state=$4 AND crossing_key=$5 AND NOT terminal AND filled_hundredths=0
        AND reserved_micros=$6 AND policy_hash=$7 AND exchange_order_id IS NULL AND NOT cancel_attempted`,
        [claimed.id,a.id,source.id,claimed.state,source.crossing_key,claimed.reserved,policy]);
      requireProof(result.rowCount===1&&BigInt(claimed.reserved)>0n&&BigInt(claimed.reserved)<=BigInt(limitCents)*10000n&&
        (claimed.state==="PREPARED"||claimed.snapshot),"native_recross_claim_changed");
    }
    for(const s of [b.snapshot,c.snapshot,...(claimed?.snapshot?[claimed.snapshot]:[])]){
      const order=uniqueZero(s,i.market);
      const matches=(s!==claimed?.snapshot||s.observedAtMs>=c.snapshot.observedAtMs)&&order&&order.orderId===i.exchange_order_id&&canonical(order.request)===canonical(i.request)&&
        order.request.side===i.side&&canonical(s.identity)===canonical(identity(a))&&s.historyFromMs<=at(i.created_at)&&
        at(i.dispatch_at)<=s.observedAtMs&&s.observedAtMs<=now;
      if(!(matches&&now-s.observedAtMs<=5000)){
        // Keep the exact gate and error. Sample at the fence, not when telemetry drains.
        throw signedRecrossFailure(source,!claimed?"prepare":claimed.state==="PREPARED"?"claim":"final",
          s===b.snapshot?"earlier":s===c.snapshot?"current":"final",
          matches===true&&Number.isSafeInteger(s.observedAtMs)&&s.observedAtMs>0&&now-s.observedAtMs>5000,
          now,b.snapshot.observedAtMs,c.snapshot.observedAtMs,claimed?.snapshot?.observedAtMs,
          !order?'missing_unique_terminal_zero':order.orderId!==i.exchange_order_id?'order_identity':
          canonical(order.request)!==canonical(i.request)||order.request.side!==i.side?'request_content':
          canonical(s.identity)!==canonical(identity(a))?'account_identity':s.historyFromMs>at(i.created_at)?'history_coverage':
          !(at(i.dispatch_at)<=s.observedAtMs&&s.observedAtMs<=now&&
            (s!==claimed?.snapshot||s.observedAtMs>=c.snapshot.observedAtMs))?'snapshot_clock':'unclassified');
      }
    }
  }
}
