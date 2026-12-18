import {transientSnapshotRetry} from '../strata/transientSignedSnapshotRead';
import {isRecoverableHeldObservation} from './workerRecoveryDisposition';
import {IndependentWorkerReplay,type IndependentReplayPorts,type IndependentReplayScope} from "./independentWorkerReplay";
import {signalTraceSourceAgeMs} from "./signalTraceSourceAge";
import {onCommittedForwardSignal,type CommittedForwardSourceHint} from "../forwardTestSignalWake";
import {ProtectivePreparationInterrupted} from "../strata/protectivePreparationDeadline";
import { ProductionExecutor } from "./executor";
import {getEntryRefusalAudit,getPrepareEntryPriceFacts} from "./entryRefusalAudit";
import {isEntryGateBlockReason,isNewEntryHoldCause,type EntryGateBlockReason} from "./entryGateBlockAudit";
import {enqueueLiveDecision,liveAnalyticsFailure} from "./liveDecisionAnalytics";
import {deployedGitSha,requireIndependentPaperCutover} from "../../../strata/deployedGitSha";
import {getOwnedFeeFailureStage} from "../strata/ownedFeeFailureDiagnostic";
import { consumeOwnedPosition, type ProtectiveExitDispatch } from "./consumer";
import {sanitizedDecisionReason,type LiveSignalPhase} from "./signalDecisionTrace";

export type SignalTracePort={
 record(input:{accountId:string;evaluationId:string;phase:LiveSignalPhase;sourceAgeMs?:number|null;reason?:string}):Promise<boolean>;
 sweep(accountId:string):Promise<number>;
};

/** Explicit lifecycle only. API startup neither constructs nor starts this worker. */
/** Rate-limit sequential reconciliation cycles while avoiding an extra full
 * poll interval AFTER each slow signed exchange reconciliation. The 250ms
 * minimum prevents a back-to-back hot loop on a delayed provider response.
 * This does not extend source ages or loosen order admission limits.
 */
export function nextSequentialPollDelayMs(intervalMs:number,elapsedMs:number):number {
  return Math.max(250,Math.ceil(intervalMs - Math.max(0,elapsedMs)));
}

/** Server-internal binding from an acknowledged transfer. Do not bind any
 * public endpoint until its proof and exclusive transfer are validated. */
export type HeldOnlyWorkerBinding=Readonly<{
 accountId:string;positionId:string;market:string;side:"YES"|"NO";
 initialQuantityHundredths:string;
 admitScheduling:(schedule:()=>void)=>Promise<void>;
 beginWork:()=>Promise<void>;
 assertCurrentLease:()=>Promise<void>;
 reconcileFlatAndRetire:()=>Promise<void>;
}>;
export class ProductionWorker {
  /** Staging-only assembly with no execution, signing, or paper capabilities.
   * Existing production factories do not call this entry point. */
  static createIndependentReplay(scope:IndependentReplayScope,reads:IndependentReplayPorts):IndependentWorkerReplay {
    if(process.env.NODE_ENV!=='test'||process.env.RAILWAY_ENVIRONMENT_ID||
      process.env.RAILWAY_SERVICE_ID||process.env.RAILWAY_PROJECT_ID)
      throw new Error('independent_worker_replay_test_only');
    return new IndependentWorkerReplay(scope,reads);
  }

  /** Trusted same-session recovery only. No route/client can supply this hook.
   * Returning false retains the normal fail-closed scheduler stop. */
  recoverUnreconciledEntry:((error:unknown)=>Promise<boolean>)|null=null;
  heldRecoveryActive:(()=>boolean)|null=null;
  /** Synchronous advisory read; never queried by the admission predicate. */
  readEntryGateBlockReason:(()=>EntryGateBlockReason)|null=null;
  /** Installed only after a verified STOP retains protective exposure.
   * All trading workers leave it null; it cannot reopen entry authority. */
  onTickFinished:(()=>Promise<void>)|null=null;
  /** Installed before startup by the owner lease binding. Covers the full
   * scheduler callback, including recovery and post-wire outcome writes. */
  runLifecycle: ((work: () => Promise<void>) => Promise<void>) | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  private readonly idleWaiters=new Set<()=>void>();
  private scheduledTicksInFlight=0;
  isIdle():boolean{return !this.running && !this.starting && this.scheduledTicksInFlight===0;}
  whenIdle():Promise<void>{return this.running?new Promise(resolve=>this.idleWaiters.add(resolve)):Promise.resolve();}
  private lifecycle = 0;
  private starting: Promise<void> | null = null;
  private recoveryOnly = false;
  private heldOnly:HeldOnlyWorkerBinding|null=null;
  private heldStartupPending=false;
  private pendingSourceHint:CommittedForwardSourceHint|undefined;
  private mandatoryReconcileActive=false;
  private metadataAttempt:ReturnType<NonNullable<ProductionExecutor["prefetchCommittedPublicMetadata"]>>=null;
  private beginMetadata(hint:CommittedForwardSourceHint|undefined):void {
    if(!hint||this.recoveryOnly||this.metadataAttempt||!this.executor.prefetchCommittedPublicMetadata)return;
    // A scheduling hint may fail or exhaust its budget; it never fails a tick.
    try{this.metadataAttempt=this.executor.prefetchCommittedPublicMetadata(hint);}catch{/* normal reads remain the fallback only before any attempt is admitted */}
  }
  private technicalRenewalDebt = false;
  private detachWake:(()=>void)|null=null;
  private entryHoldReported = false;
  private lastOwnedEntryHoldCause:EntryGateBlockReason|null=null;
  private lastTraceSweepAt = 0;
  private traceSweep: Promise<void> | null = null;
  private traceSweepsStopped = false;
  private readonly tracedEvaluations = new Set<string>();
  constructor(readonly executor: ProductionExecutor, readonly intervalMs = 2_500,
    readonly report: (error: unknown) => void = () => {},
    readonly entriesOpen: () => boolean = () => true,
    /** Trusted, never-submitting UNKNOWN protective-exit recovery pass. */
    readonly recoverProtectiveExits: () => Promise<void> = async () => {},
    /** Trusted owner-scoped IOC exit, never obtained from user requests. */
    readonly dispatchProtectiveExit?: ProtectiveExitDispatch,
    readonly signalTrace: SignalTracePort|null=null,
    readonly independentPaperCutover=requireIndependentPaperCutover()) {
    // Reporting has no execution authority. A broken logger/telemetry sink
    // must not terminate reconciliation, kill a healthy scheduler, or turn a
    // recoverable read failure into an unhandled rejection. Safety decisions
    // still use the original error and all STOP/fence/UNKNOWN paths below.
    const sink=report;
    this.report=error=>{try{sink(error);}catch{/* Optional diagnostics only. */}};
  }
  private entryGateBlockReason(tickLifecycle:number):EntryGateBlockReason{
    if(this.lifecycle!==tickLifecycle)return "worker_lifecycle_changed";
    try {
      const reason=this.readEntryGateBlockReason?.();
      if(isEntryGateBlockReason(reason))return reason;
    }catch{/* Diagnostics cannot change the tick outcome. */}
    return "entry_gate_reason_unavailable";
  }
  /** Advisory sink only; kept separate so orders-off tests can inspect rows
   * without enabling the production queue or constructing a database pool. */
  protected enqueueOwnedDecision(input:Parameters<typeof enqueueLiveDecision>[0]):void{
    enqueueLiveDecision(input);
  }
  private async recordDecision(input:Parameters<SignalTracePort["record"]>[0]):Promise<boolean>{
    return this.signalTrace?this.signalTrace.record(input):true;
  }
  /** Optional catch-up observability is single-flight and rate-limited. It
   * must not hold the serialized trading tick or a committed-signal wake.
   * Per-signal decision receipts remain awaited on the trading path below.
   * STOP cancels work not yet begun. An already-running DB audit may finish;
   * it cannot submit orders, reopen entries, or schedule a trading tick.
   */
  private scheduleTraceSweep(observedAt: number): void {
    if ((this.independentPaperCutover&&this.executor.exchange?.mode === "LIVE") || this.executor.independentSourceBound || !this.signalTrace || this.traceSweepsStopped || this.traceSweep ||
        observedAt - this.lastTraceSweepAt < 30_000) return;
    this.lastTraceSweepAt = observedAt;
    const trace = this.signalTrace;
    this.traceSweep = Promise.resolve().then(async () => {
      if (this.traceSweepsStopped) return;
      await trace.sweep(this.executor.ledger.accountId);
    }).catch(() => {
      try { this.report(new Error("production_signal_trace_sweep_unavailable")); }
      catch { /* Optional audit/reporting cannot acquire execution authority. */ }
    }).finally(() => { this.traceSweep = null; });
  }
  async tick(origin: "normal" | "committed_signal" = "normal"): Promise<void> {
    if (this.running) return;
    this.running = true;
    const tickLifecycle=this.lifecycle;
    try {
      if(this.heldOnly){
        if(this.heldStartupPending)await this.heldOnly.beginWork();
        else await this.heldOnly.assertCurrentLease();
        if(this.lifecycle!==tickLifecycle)return;
      }
      // Resolve or retain UNKNOWN protective exits BEFORE ordinary reconciliation
      // and before any chance of a new entry. Failures stop this tick; never POST.
      await this.recoverProtectiveExits();
      // One deferred early rotation forces the next tick normal even under a
      // flood of committed wakes. Origin/debt cannot grant execution authority.
      const scheduling=Object.freeze({
        origin: this.technicalRenewalDebt || this.recoveryOnly ? "normal" as const : origin,
        allowEarlyTechnicalLeaseReuse: origin === "committed_signal" &&
          !this.technicalRenewalDebt && !this.recoveryOnly,
      });
      // Reserve before awaiting: partial failure after reuse must still force
      // the next tick normal. A fresh settled result cancels this debt.
      if(scheduling.allowEarlyTechnicalLeaseReuse)this.technicalRenewalDebt=true;
      let renewal;
      this.mandatoryReconcileActive=true;
      try {
        this.beginMetadata(this.pendingSourceHint);this.pendingSourceHint=undefined;
        renewal=await this.executor.reconcile(scheduling); // never replay dispatched POSTs
      }finally{this.mandatoryReconcileActive=false;this.metadataAttempt?.pause?.();}
      if(renewal?.technicalRenewal === "deferred")this.technicalRenewalDebt=true;
      else if(renewal?.technicalRenewal === "settled")this.technicalRenewalDebt=false;
      if(this.heldOnly&&this.heldStartupPending){
        await this.heldOnly.assertCurrentLease();
        if(this.lifecycle!==tickLifecycle)return;
        await this.executor.ledger.transaction((tx, a) => this.executor.gate(tx, a, false, null, true));
        if(this.lifecycle!==tickLifecycle)return;
        this.heldStartupPending=false;
      }
      if (this.recoveryOnly) return;
      if(this.heldOnly&&!this.executor.independentSourceBound)throw Error("held_only_protective_dispatch_unavailable");
      // The signed snapshot and the committed ledger agree that this owner is holding.
      // A transferred worker still checks its exact position, lease and retirement below.
      if (renewal?.holdOwnedPositionToSettlement && !this.heldOnly) return;
      if(this.executor.independentSourceBound){
        // The independent owner source never reads a paper window, evaluation or wake.
        const held=await this.executor.ledger.pool.query("SELECT id,market,side,quantity_hundredths::text FROM v13_production_position WHERE account_id=$1 AND quantity_hundredths>0 ORDER BY id",[this.executor.ledger.accountId]);
        // Entry authorization is not a protective-exit gate. Existing account
        // STOP/kill, reconciliation and reduce-only financial gates still apply.
        if(this.heldOnly){
          const scope=this.heldOnly;
          await scope.assertCurrentLease();
          if(this.lifecycle!==tickLifecycle)return;
          if(held.rows.length===0){
            await scope.reconcileFlatAndRetire();
            if(this.lifecycle===tickLifecycle)this.stop();
            return;
          }
          const pos=held.rows[0];
          if(held.rows.length!==1||pos.id!==scope.positionId||pos.market!==scope.market||pos.side!==scope.side||
             !/^[1-9][0-9]*$/.test(pos.quantity_hundredths)||
             BigInt(pos.quantity_hundredths)>BigInt(scope.initialQuantityHundredths))
            throw Error("held_only_transferred_position_changed");
          if (renewal?.holdOwnedPositionToSettlement) return;
          const sourceId=await this.executor.captureIndependentExit(pos.id);
          if(!sourceId||this.lifecycle!==tickLifecycle)return;
          const account=await this.executor.ledger.readAccount();
          if(account.minimum_exit_micros===null||!this.dispatchProtectiveExit)
            throw Error("held_only_protective_dispatch_unavailable");
          if(this.lifecycle!==tickLifecycle)return;
          await scope.assertCurrentLease();
          if(this.lifecycle!==tickLifecycle)return;
          await this.dispatchProtectiveExit({positionId:pos.id,market:pos.market,side:scope.side,
            quantityHundredths:pos.quantity_hundredths,minimumExitMicros:account.minimum_exit_micros,directHeldId:sourceId});
          return; // Never fall through into independent observation or BUY.
        }
        if(held.rows.length){
          for(const pos of held.rows){
            if(this.lifecycle!==tickLifecycle)return;
            const sourceId=await this.executor.captureIndependentExit(pos.id);
            if(!sourceId||this.lifecycle!==tickLifecycle)continue;
            const account=await this.executor.ledger.readAccount();
            if(account.minimum_exit_micros===null)throw Error("production_exit_floor_not_approved");
            if(this.executor.exchange.mode==="LIVE"){
              if(!this.dispatchProtectiveExit)throw Error("reviewed_protective_exit_worker_not_bound");
              if(pos.side!=="YES"&&pos.side!=="NO")throw Error("protective_exit_side_unverified");
              await this.dispatchProtectiveExit({positionId:pos.id,market:pos.market,side:pos.side,
                quantityHundredths:pos.quantity_hundredths,minimumExitMicros:account.minimum_exit_micros,directHeldId:sourceId});
            }else{
              const intent=await this.executor.prepareExit(pos.id,account.minimum_exit_micros/1000000,sourceId);
              if(this.lifecycle!==tickLifecycle)return;
              await this.executor.dispatch(intent);
            }
          }
          return;
        }
        const audit=(stage:"ENTRY_GATE"|"PREPARE"|"DISPATCH",reasonCode:string,sourceId?:string,error?:unknown)=>{
          if(this.executor.exchange.mode!=="LIVE"||!this.executor.accountOwnerUserId)return;
          let newCause:EntryGateBlockReason|undefined;
          if(stage==="ENTRY_GATE"){
            const cause=this.entryGateBlockReason(tickLifecycle);
            if(isNewEntryHoldCause(this.lastOwnedEntryHoldCause,cause)){
              this.lastOwnedEntryHoldCause=cause;
              newCause=cause;
            }
            // A source-linked decision is always retained. The generic tick
            // only reports a cause which was not already recorded for the hold.
            if(!sourceId&&!newCause)return;
          }
          const feeStage=getOwnedFeeFailureStage(error);
          const entryRefusalAudit=stage==="DISPATCH"?getEntryRefusalAudit(error):undefined;
          const preparePriceFacts=stage==="PREPARE"?getPrepareEntryPriceFacts(error):undefined;
          this.enqueueOwnedDecision({accountId:this.executor.ledger.accountId,ownerId:this.executor.accountOwnerUserId,
            botId:this.executor.observedBotId??undefined,releaseSha:deployedGitSha(),observedAtMs:Date.now(),stage,outcome:"BLOCKED",reasonCode,sourceId,
            ...(feeStage?{reasonDetail:feeStage}:{}),
            ...(newCause?{facts:{entryGateBlockReason:newCause}}:entryRefusalAudit?{facts:{entryRefusalAudit}}:preparePriceFacts?{facts:preparePriceFacts}:{})});
        };
        if(!this.entriesOpen()||this.lifecycle!==tickLifecycle){
          audit("ENTRY_GATE","production_entries_not_authorized");
          return;
        }
        this.lastOwnedEntryHoldCause=null;
        this.entryHoldReported=false;
        const prefetch=this.executor.prefetchDirectPublicMetadata;
        const id=await this.executor.captureIndependentEntry(prefetch?hint=>{
          if(!this.metadataAttempt&&this.lifecycle===tickLifecycle&&this.entriesOpen())
            this.metadataAttempt=prefetch(hint);
        }:undefined);
        if(!id)return;
        if(!this.entriesOpen()||this.lifecycle!==tickLifecycle){audit("ENTRY_GATE","entry_gate_closed_after_observation",id);return;}
        let intent:string;
        try{intent=await this.executor.prepareEntry(id,()=>this.lifecycle===tickLifecycle&&this.entriesOpen());}
        catch(error){audit("PREPARE",liveAnalyticsFailure(error),id,error);throw error;}
        if(!this.entriesOpen()||this.lifecycle!==tickLifecycle){this.executor.abandonPreparedPublic(intent);audit("ENTRY_GATE","entry_gate_closed_before_dispatch",id);return;}
        try{await this.executor.dispatch(intent);}
        catch(error){audit("DISPATCH",liveAnalyticsFailure(error),id,error);throw error;}
        // A dispatcher callback returning is not proof of an order or fill.
        // This is advisory DISPATCH context; a second OBSERVATION would replace
        // the richer source record used by the analytics normalizer.
        try{
          if(this.executor.exchange.mode==="LIVE"&&this.executor.accountOwnerUserId)
            enqueueLiveDecision({accountId:this.executor.ledger.accountId,ownerId:this.executor.accountOwnerUserId,
              botId:this.executor.observedBotId??undefined,releaseSha:deployedGitSha(),observedAtMs:Date.now(),stage:"DISPATCH",outcome:"QUALIFIED",
              reasonCode:"direct_entry_observed_dispatch_returned",sourceId:id});
        }catch{/* Best-effort analytics cannot change an already-resolved dispatch. */}
        return;
      }
      if(!this.independentPaperCutover||this.executor.exchange?.mode!=="LIVE")
        await consumeOwnedPosition(this.executor,this.dispatchProtectiveExit);
      if((this.independentPaperCutover&&this.executor.exchange?.mode === "LIVE") || this.executor.liveEntryContained){
        if(!this.entryHoldReported){
          this.entryHoldReported=true;
          this.report(new Error("production_independent_entry_source_unavailable"));
        }
        return;
      }
      if (!this.entriesOpen()) {
        // A healthy reconciliation heartbeat does not prove entries are open.
        // Report this once per suspended interval without attempting an order.
        if (!this.entryHoldReported) {
          this.entryHoldReported = true;
          this.report(new Error("production_entries_not_authorized"));
        }
        return;
      }
      this.entryHoldReported = false;
      const observedAt = new Date(this.executor.now());
      // The owner account's approved quote-age window, not an arbitrary
      // 15-second replay window, determines which paper signals remain
      // executable. Newest first: do not spend a slow Kalshi/fee fetch on an
      // older crossing while a newer qualifying entry expires.
      // A non-PREPARED intent can never dispatch again. Exclude it before the
      // bounded result limit and provider reads; PREPARED remains eligible for
      // its original one-use dispatch. The locked duplicate check in prepareEntry
      // still resolves races and remains the only reservation authority.
      const query = this.executor.accountOwnerUserId
        ? `SELECT e.id,e.evaluated_at FROM forward_test_evaluations e
          JOIN v13_production_account a ON a.id=$1
          JOIN v13_live_money_policy p ON p.id=a.policy_id
            AND p.execution_account_id=a.id AND p.state='APPROVED'
          WHERE e.evaluation_source='paper' AND e.qualifying_trigger=true
            AND e.fresh_cross=true AND e.signal IN ('SCOUT','CONFIRM')
            AND e.evaluated_at BETWEEN $2::timestamptz -
              (p.max_quote_age_ms * interval '1 millisecond') AND $2::timestamptz
            AND NOT EXISTS (SELECT 1 FROM v13_production_intent i
              WHERE i.account_id=a.id AND i.evaluation_id=e.id AND i.state<>'PREPARED')
            AND NOT EXISTS (SELECT 1 FROM v13_production_intent i
              WHERE i.account_id=a.id AND i.kind='ENTRY' AND i.crossing_key=e.crossing_key
                AND i.state<>'PREPARED')
          ORDER BY e.evaluated_at DESC,e.id DESC LIMIT 100`
        : `SELECT id,evaluated_at FROM forward_test_evaluations
          WHERE evaluation_source='paper' AND qualifying_trigger=true
            AND fresh_cross=true AND signal IN ('SCOUT','CONFIRM')
            AND evaluated_at >= $1
          ORDER BY evaluated_at DESC,id DESC LIMIT 100`;
      const args = this.executor.accountOwnerUserId
        ? [this.executor.ledger.accountId, observedAt]
        : [new Date(observedAt.getTime() - 15_000)];
      const discovery=this.executor.startTiming("signal_discovery");
      let ids;
      try{ids=(await this.executor.ledger.pool.query(query,args)).rows;discovery("completed");}
      catch(error){discovery("rejected",{error});throw error;}
      for (const { id, evaluated_at } of ids) {
        if (!this.entriesOpen()) break;
        // Trace only: preserve pg Date milliseconds; unknown/future ages are not zero.
        const ageMs=()=>signalTraceSourceAgeMs(evaluated_at,this.executor.now());
        if (!this.tracedEvaluations.has(String(id))) {
          const recorded=await this.recordDecision({accountId:this.executor.ledger.accountId,
            evaluationId:String(id),phase:"QUALIFYING_SEEN",sourceAgeMs:ageMs()});
          if(!recorded)throw new Error("production_signal_trace_unavailable");
          this.tracedEvaluations.add(String(id));
          if(this.tracedEvaluations.size>500){
            const oldest=this.tracedEvaluations.values().next().value;
            if(oldest)this.tracedEvaluations.delete(oldest);
          }
        }
        let prepared=false;
        try {
          const intent=await this.executor.prepareEntry(id);
          prepared=true;
          if(!await this.recordDecision({accountId:this.executor.ledger.accountId,
            evaluationId:String(id),phase:"ENTRY_PREPARED",sourceAgeMs:ageMs()}))
            throw new Error("production_signal_trace_unavailable");
          await this.executor.dispatch(intent);
          if(!await this.recordDecision({accountId:this.executor.ledger.accountId,
            evaluationId:String(id),phase:"DISPATCH_COMPLETED",sourceAgeMs:ageMs()})){
            // A missing audit receipt does not mean the order was rejected.
            // Leave order recovery to the durable intent/UNKNOWN ledger.
            this.report(new Error("production_dispatch_trace_unavailable"));
            break;
          }
        }catch(error){
          const recorded=await this.recordDecision({accountId:this.executor.ledger.accountId,
            evaluationId:String(id),phase:prepared?"DISPATCH_REJECTED":"PREPARE_REJECTED",
            sourceAgeMs:ageMs(),reason:sanitizedDecisionReason(error)});
          if(!recorded)this.report(new Error("production_rejection_trace_unavailable"));
          this.report({error,evaluationId:id});
        }
      }
    } finally {
      try {
      // Scan even while entry authority is held or reconciliation fails.
      // Never infer a past block reason from the worker's current state.
      const observedAt=this.signalTrace?this.executor.now():0;
      this.scheduleTraceSweep(observedAt);
      } finally {
        const metadata=this.metadataAttempt;this.metadataAttempt=null;
        metadata?.discard();
        // Never let advisory I/O delay mandatory recovery/reconciliation.
        // The coordinator retains actual in-flight/account slots until settle;
        // an abort-ignoring adapter cannot start replacement speculative work.
        void metadata?.drained.catch(()=>{});
        this.running = false;
        for(const resolve of this.idleWaiters)resolve();this.idleWaiters.clear();
      }
    }
  }
  start(): Promise<void> {
    if(this.heldOnly)return Promise.reject(Error("held_only_worker_cannot_open_entries"));
    return this.beginStart(false);
  }
  startRecovery(): Promise<void> {
    if(this.heldOnly)return Promise.reject(Error("held_only_worker_mode_is_immutable"));
    return this.beginStart(true);
  }
  startHeldOnly(binding:HeldOnlyWorkerBinding):Promise<void>{
    if(this.heldOnly||this.timer||this.starting||this.running||this.executor.exchange?.mode!=="LIVE"||
       !this.executor.independentSourceBound||!this.dispatchProtectiveExit||
       binding.accountId!==this.executor.ledger.accountId||!binding.positionId||
       !/^KXBTC15M-[A-Za-z0-9-]+$/.test(binding.market)||!["YES","NO"].includes(binding.side)||
       !/^[1-9][0-9]{0,17}$/.test(binding.initialQuantityHundredths))
      return Promise.reject(Error("held_only_worker_unqualified"));
    this.heldOnly=Object.freeze({...binding});
    this.heldStartupPending=true;
    return this.beginStart(false);
  }
  private beginStart(recoveryOnly: boolean): Promise<void> {
    if (this.timer) return Promise.resolve();
    // Repeated START cannot install multiple loops or wake subscriptions. STOP
    // invalidates this generation even before the first timer exists.
    if (this.starting) return this.starting;
    const lifecycle = this.lifecycle;
    const current = () => lifecycle === this.lifecycle;
    const open = async () => {
      if (!current()) return;
      if (this.heldOnly) {
        // Reconciliation renews the lease. Keep that work in the first tick
        // so the bootstrap version survives until the first-work fence.
        await this.heldOnly.admitScheduling(() => { if (current()) this.schedule(); });
        return;
      }
      if (recoveryOnly) {
        await this.executor.ledger.readAccount();
        if (!current()) return;
        try {
          await this.recoverProtectiveExits();
          if (!current()) return;
          await this.executor.reconcile();
        } catch (error) {
          if (current()) this.report(error);
        }
      } else {
        await this.recoverProtectiveExits();
        if (!current()) return;
        await this.executor.reconcile();
        if (!current()) return;
        // The API must never read a paper position or enable a normal
        // unbound LIVE worker. UNKNOWN recovery uses startRecovery instead.
        if(this.independentPaperCutover&&this.executor.exchange?.mode==="LIVE"&&!this.executor.independentSourceBound)
          throw Error("production_independent_entry_source_unavailable");
        await this.executor.ledger.transaction((tx, a) => this.executor.gate(tx, a, false, null, true));
      }
      if (!current()) return;
      this.recoveryOnly = recoveryOnly;
      this.schedule();
    };
    const pending = (this.runLifecycle ? this.runLifecycle(open) : Promise.resolve().then(open))
      .catch(error => { if (current()) throw error; })
      .finally(() => { if (this.starting === pending) this.starting = null; });
    this.starting = pending;
    return pending;
  }
  private schedule(): void {
    const lifecycle = this.lifecycle;
    const current = () => lifecycle === this.lifecycle;
    this.traceSweepsStopped = false;
    let active=false,pending=false,consecutiveReadFailures=0,retryNotBeforeMs=0;
    const cycle = async (origin: "normal" | "committed_signal") => {
      if (!current() || !this.timer) return;
      active=true;
      this.scheduledTicksInFlight++;
      try {
      const tickStartedAt = Date.now();
      try {
        // Held scheduling happens under the admission locks. Join its reply
        // before any tick can use the separately fenced first-work boundary.
        if(this.heldStartupPending)await this.starting;
        if(!current())return;
        await this.tick(origin);
        consecutiveReadFailures=0;retryNotBeforeMs=0;
      } catch (error) {
        if (!current()) return;
        if(this.heldStartupPending){
          this.stop();
          this.report(error);
          return;
        }
        this.report(error);
        if(error instanceof Error && error.message==='personal_exchange_history_unreconciled' &&
          this.executor.exchange?.mode==='LIVE' && this.executor.accountOwnerUserId) {
          // Observation counters alone do not cover post-submission failures.
          // Persist a separate runtime error; it is NOT another signal or order.
          try { enqueueLiveDecision({accountId:this.executor.ledger.accountId,
            ownerId:this.executor.accountOwnerUserId,botId:this.executor.observedBotId??undefined,releaseSha:deployedGitSha(),observedAtMs:Date.now(),
            stage:'ENTRY_GATE',outcome:'ERROR',reasonCode:'personal_exchange_history_unreconciled',
            reasonDetail:'Signed exchange history could not be reconciled. New entries remain closed; order outcome must be verified.'}); }
          catch { /* telemetry cannot reopen the entry gate or affect recovery */ }
        }
        const readRetry=transientSnapshotRetry(error,consecutiveReadFailures+1);
        if(readRetry){
          consecutiveReadFailures=Math.min(1_000_000,consecutiveReadFailures+1);
          retryNotBeforeMs=Date.now()+readRetry.delayMs;
          // This tick ended at a completed read-only collector; it never used
          // incomplete evidence. Retain the existing scheduler and entry hold,
          // including during protective recovery, instead of terminating it.
          if(this.executor.exchange?.mode==='LIVE'&&this.executor.accountOwnerUserId){
            try{enqueueLiveDecision({accountId:this.executor.ledger.accountId,ownerId:this.executor.accountOwnerUserId,
             botId:this.executor.observedBotId??undefined,releaseSha:deployedGitSha(),observedAtMs:Date.now(),
             stage:'ENTRY_GATE',outcome:'ERROR',reasonCode:'signed_snapshot_read_retrying',
             reasonDetail:readRetry.reason+'; monitoring stays scheduled; next signed-read attempt in '+readRetry.delayMs+'ms. No order was resent.'});}catch{/* logging has no trading authority */}
          }
        }else if(isRecoverableHeldObservation(error)){
          // A fresh exit signal may disappear before any POST. Keep the exact
          // existing protection/reconciliation loop alive; never retry its old
          // intent or reopen entry authority. Next tick takes fresh evidence.
          if(this.executor.exchange?.mode==='LIVE'&&this.executor.accountOwnerUserId){
            try{enqueueLiveDecision({accountId:this.executor.ledger.accountId,ownerId:this.executor.accountOwnerUserId,
             botId:this.executor.observedBotId??undefined,releaseSha:deployedGitSha(),observedAtMs:Date.now(),
             stage:'ENTRY_GATE',outcome:'PASS',reasonCode:error.message,
             reasonDetail:'No new exit was sent. The existing worker continues signed reconciliation and protective monitoring.'});}catch{/* diagnostics cannot authorize trading */}
          }
        }else if(error instanceof ProtectivePreparationInterrupted){
          // This exact refusal happens before any EXIT intent, reservation or
          // POST. The one-shot UNKNOWN-entry adopter cannot reopen and must
          // not terminate held protection after a deadline or owner STOP.
          // KILL still invalidates the active scheduler immediately.
          if(error.stage==="kill")this.stop();
        }else if(this.recoverUnreconciledEntry && (this.heldRecoveryActive?.() ||
          (error instanceof Error && error.message === "personal_exchange_history_unreconciled"))){
          try{const recovered=await this.recoverUnreconciledEntry(error);if(current()&&!recovered)this.stop();}
          catch(recoveryError){if(current()){this.report(recoveryError);this.stop();}}
        }else if (error instanceof Error && (error.message === "personal_exchange_history_unreconciled" ||
          error.message === "stale_worker_fence" || error.message === "account_kill_switch")) this.stop();
      }
      // A committed qualifying signal already waited for this serialized tick;
      // dispatch its coalesced wake immediately. Ordinary polling retains the
      // minimum delay and every recovery/reconciliation/entry gate is unchanged.
      // Schedule by tick START time rather than sleeping a full interval
      // AFTER the signed exchange read. Tick itself serializes all actions.
      // After a STOP with protective exposure, finish the owned lease once
      // the real exchange/ledger is flat. Never run this on the entry path.
      if(current()&&this.timer&&retryNotBeforeMs===0&&this.onTickFinished){
        try{await this.onTickFinished();}
        catch(error){if(current())this.report(error);}
      }
      active=false;
      if (current() && this.timer) this.timer = setTimeout(pending?()=>loop("committed_signal"):()=>loop("normal"),
        Math.max(0,retryNotBeforeMs-Date.now(),pending?0:nextSequentialPollDelayMs(this.intervalMs, Date.now()-tickStartedAt)));
      pending=false;
      }finally{this.scheduledTicksInFlight--;}
    };
    const loop = (origin: "normal" | "committed_signal" = "normal") => {
      if (!this.runLifecycle) return cycle(origin);
      return this.runLifecycle(() => cycle(origin)).catch(error => {
        if (current()) {
          this.stop();
          this.report(error);
        }
      });
    };
    this.detachWake=(this.independentPaperCutover&&this.executor.exchange?.mode==="LIVE")||this.executor.liveEntryContained||this.executor.independentSourceBound?null:onCommittedForwardSignal((hint)=>{
      if(!current()||!this.timer||this.recoveryOnly)return;
      if(hint){
        this.pendingSourceHint=hint;
        if(this.metadataAttempt&&this.metadataAttempt.source.evaluationId!==hint.evaluationId)
          this.metadataAttempt.discard("entry_metadata_source_changed");
        if(this.mandatoryReconcileActive)this.beginMetadata(hint);
      }
      if(active){pending=true;return;}
      clearTimeout(this.timer);this.timer=setTimeout(()=>loop("committed_signal"),Math.max(0,retryNotBeforeMs-Date.now()));
    });
    this.timer = setTimeout(loop, 0);
  }
  stop(): void {this.lifecycle++;this.lastOwnedEntryHoldCause=null;this.starting=null; this.pendingSourceHint=undefined;this.metadataAttempt?.discard("entry_metadata_stopped"); this.traceSweepsStopped = true; this.detachWake?.();this.detachWake=null; if (this.timer) clearTimeout(this.timer); this.timer = null; }
  /** True only after start() has scheduled the loop. Database flags are not a substitute. */
  isScheduled(): boolean { return this.timer !== null; }
}
