import {type DirectionPin,type EntryChoice,type LockedView,selectEntry,assertSelectedBook,assertDirectionFinal} from "./championDirection";
import {championBudget} from '../v13ClassIocTerms';
import {inspectionBudget,type CommittedInspection} from "../strata/committedRecrossInspection";
import {refusedAskMicros} from "./championPriceRefusal";
import {flexShadowRequested,readFlexShadowEntry,refuseUnpinnedShadow,rejectUnapprovedFlex} from "../strata/flexShadow";
import {withFirstEntryReads} from "./firstEntryReadScope";
import {NativeTerminalZero,nativeKey,nativeRecrossSelected} from "./nativeTerminalZero";
import type {ProtectiveSealFreshness} from "../strata/ownedProtectiveFinancialIntent";
import {boundedProtectiveFeeReadDatabase,boundedProtectiveHeldObservationDatabase,ProtectivePreparationInterrupted,type ProtectivePreparationDeadline} from "../strata/protectivePreparationDeadline";
import {observePrepareRead,PrepareReadCapture} from './prepareReadTiming';
import {captureEconomicProtectiveEvidence} from '../strata/economicExitProtectiveEvidence';
import {economicExitFinalityEnabled,BOUNDED_ECONOMIC_CTE,ECONOMIC_RECEIPTS_JSON,verifiedReceiptArray} from '../strata/economicExitDischargeScope';
import {readEconomicRuntimeEvidence,verifyEconomicRuntimeEvidence} from '../strata/economicExitRuntimeEvidence';
import {OWNED_GATE_READ_SQL,OWNED_RECHECK_WITH_IDS_SQL,firstEntryGateRead} from "./ownedGateRead";
import {directRunPinned} from "../strata/directPrecisionRollout";
import {DirectEntrySource,assertDirectEntryQuoteEvidence,assertWarrenWindowAtSend,type DirectEvaluation,type DirectCommittedMetadataSource,readRecrossProducerWitness,type V2RecrossProducerWitness} from "./directEntrySource";
import {decisionBrtiStatus,isCurrentDecisionBrti} from "../brtiDecisionEvents";
import {encodeProductionOrder} from "./transport";
import {readPrepareEntryCapacity,readFirstEntryCapacity,ownedStakeLock} from "./prepareEntryCapacity";
import {FIXED_FIFTEEN_NO_LOSS_CAP_PRESET_ID, PROPORTIONAL_TWENTY_NO_LOSS_CAP_PRESET_ID, CASH_ALL_IN_NO_LOSS_CAP_PRESET_ID, cashAllocationPercentFromPresetId, isNoHistoricalLossLimitPresetId} from "../strata/sharedPresets";
import {captureEntrySizingDiagnostics,type EntrySizingDiagnostics} from "./entrySizingDiagnostics";
import {selectedAllInCashBudgetFunded} from "../strata/selectedAllInCashBudget";
import {FeeAuthorityTimingCapture,withFeeAuthorityTimingPurpose,withoutFeeAuthorityTiming} from "../strata/feeAuthorityTiming";
import type {FinalPublicMetadataHooks,FinalPublicMetadataContext} from "../strata/finalPublicMetadataPhases";
import {getMarketEvidenceReadTiming,type MarketEvidenceReadTiming} from "../strata/marketEvidenceReadTiming";
import {getOwnedFeeFailureStage,type OwnedFeeFailureStage} from "../strata/ownedFeeFailureDiagnostic";
import {OwnedFeedTimingCapture} from "../strata/ownedFeedReadTiming";
import type {CommittedForwardSourceHint} from "../forwardTestSignalWake";
import {ExecutionSubtimings} from "./executionSubtimings";
import {recordEntryRefusalAudit,recordPrepareEntryPriceFacts,type EntryRefusalAuditCode} from "./entryRefusalAudit";
import {captureFinalComparison,finalAskAboveSealedLimit,isFinalComparisonDiagnostics,type FinalComparisonDiagnostics} from "./finalComparisonDiagnostics";
import {bindClassCeiling} from "../strata/bindClassCeiling";
import {CLASS_IOC_V2,type ClassExecutionCeiling} from "../v13ClassIocTerms";
import {DIRECT_ENTRY_CASH_RISK_VERSION,entryCashProof,validEntryCashRisk,samePinnedCashModel,pinnedEntryDepthAvailable,type V13EntryCashProof} from "../v13EntryCashRisk";
import {conservativeExitFeeMicros} from "./fractionalExitFee";
import {requestQuantityHundredths,EXIT_QUANTITY_VERSION} from "./requestQuantity";
import {planFractionalIocExit} from "./fractionalExitPlanner";
import {assertCanonicalEntryQuoteEvidence} from "./entryQuoteEvidence";
import {assertAuthorizedEntrySourceReference as assertChampionSourceReference} from "./sourceReference";
import {WARREN_BOT} from "../strategies/warrenBotIdentity";
import {assessWarrenV2Entry} from "../strategies/warrenV2EntryAssessment";
import {assertOwnedBotAtOrder,verifiedBotChoice} from "../strategies/ownerBotCatalog";
import {captureEntryPriceDiagnostics, type EntryPriceDiagnostics} from "./entryPriceDiagnostics";
import {beginExecutionStage,type TimingObserver,type ExecutionStage,type StageContext,type FinalSourceGate} from "./stageTiming";
import {isEntryWireClockRefusal} from "../strata/entryWireClock";
import {isDurableFeePreTransportRefusal} from "../strata/guardedDurableFeeWire";
import {isReviewedApiFeeWireRefusal} from "../strata/guardedReviewedApiFeeWire";
import { randomUUID } from "node:crypto";
import type { PoolClient } from "@workspace/db";
import { V13_CHAMPION_PARAMETER_HASH, V13_CHAMPION_PARAMETER_SET, V13_ENTRY_POLICY_VERSION,
  V13_LEGACY_ENTRY_POLICY, previousBufferFromSide, evaluateV13Strategy } from "@workspace/v13-strategy";
import { remainingLossBudgetAllowsEntry,computeV13LiveMoneyPolicyHash,type V13ApprovedLiveMoneyPolicy } from "../v13LiveMoneyRisk";
import { preflightV13LiveMoneyEntry } from "../v13LiveMoneyEntryPreflight";
import {verifyWalletV4FinalSignedAdmission} from "../strata/walletV4FinalSignedAdmission";
import {DYNAMIC_FEE_POLICY_VERSION_V4} from "../strata/dynamicFeeOrderRiskV4";
import { planV13IocEntry, signalCap } from "../v13ExecutionPlanner";
import { ProductionLedger, identity, type Account, type Intent, type ReconciliationReceipt } from "./ledger";
import { canonical, cents, digest, money, requireProof, type Exchange, type MarketEvidence, type Request, type Snapshot } from "./types";

/** Only a previously saved, verified integer revision can be signed. */
function stakeRevisionFromDecision(decision:unknown):number {
 const value=(decision as {stakeRevision?:unknown}|null)?.stakeRevision;
 requireProof(typeof value==="number"&&Number.isSafeInteger(value)&&value>=1,
   "wallet_v4_final_pinned_stake_revision_missing");
 return value;
}
/**
 * Never constructed or started by API startup. Production mutation authority
 * is separate from micro-live and never inherits paper positions or sizing.
 */
/** Scheduling metadata only: never substitutes for entry/exit authorization. */
export type ReconcileSchedulingContext = Readonly<{
  origin: "normal" | "committed_signal";
  allowEarlyTechnicalLeaseReuse: boolean;
}>;
export type ReconcileSchedulingResult = {technicalRenewal: "deferred" | "settled"} | void;
type WorkerReconcileResult = {
  technicalRenewal?: "deferred" | "settled";
  holdOwnedPositionToSettlement?: true;
} | void;

/** Diagnostic, process-local proof of the exact first market read boundary.
 * Not a durable receipt, a replacement permission, or an order capability.
 */
export type FirstOwnedMarketFeeRefusal = Readonly<{
  accountId:string;
  sourceId:string;
  crossingKey:string;
  sourceSha256:string;
  failureStage:OwnedFeeFailureStage;
}>;
export type FirstReadReceiptWorkerPin = Readonly<{
 ownerId:string; releaseSha:string; holderId:string; fencingToken:string; credentialFingerprint:string;
}>;
/** Explicit trusted bootstrap only, never a route, flag or the ordinary ledger pool. */
export type FirstReadReceiptWriter = Readonly<{
 pin:FirstReadReceiptWorkerPin;
 database:Pick<ProductionLedger["pool"],"query">;
}>;
type PreparedPublicHandoff=Readonly<{first?:boolean;recrossReads?:boolean;classPolicy?:string;invocation?:symbol;id:string;capability:string;policyHash:string;source:FinalPublicMetadataContext["source"]}>;
export class FreshHeldExitNoLongerQualifies extends Error {
 constructor(){super("fresh_held_exit_no_longer_qualifies");}
}
export class ExactPreparedExitPending extends Error {
 constructor(){super("production_exit_already_pending");}
}
/** Classification for a temporary hold only. Never clears or sends this intent. */
export function isLockedExactPreparedExit(row:Intent&{marker_exists:boolean},
 scope:{accountId:string;parentId:string;market:string;side:string}):boolean{
 try{
  const request=row.request;
  return row.account_id===scope.accountId&&row.parent_id===scope.parentId&&row.kind==="EXIT"&&
    row.market===scope.market&&row.side===scope.side&&row.state==="PREPARED"&&row.terminal===false&&
    row.dispatch_at===null&&row.exchange_order_id===null&&row.marker_exists===false&&
    money(row.filled_hundredths)===0n&&money(row.reserved_micros)===0n&&money(row.exit_fee_micros)===0n&&
    request.market===scope.market&&request.side===scope.side&&request.action==="SELL"&&request.reduceOnly===true&&
    request.timeInForce==="IOC"&&request.clientOrderId===row.client_order_id&&
    row.client_order_id===`v13p-${row.id}`&&/^v13p-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(row.client_order_id)&&
    row.capability_digest===digest({id:row.id,request,decision:row.decision,policyHash:row.policy_hash,fee:row.fee_fingerprint});
 }catch{return false;}
}

export class ProductionExecutor {
  static #fences = new WeakSet<() => Promise<void>>();

  static #assertPinnedStake(pinned:unknown,revision:unknown,stake:{cents:number;revision:number},
    limit:number):asserts pinned is number {
    requireProof(typeof pinned==="number"&&pinned===stake.cents&&typeof revision==="number"&&
      revision===stake.revision&&stake.cents<=limit,"production_pinned_stake_changed_or_unproven");
  }

  static #wireCashAndDepth(stored:MarketEvidence,book:MarketEvidence,n:number,pinnedCash:V13EntryCashProof,
    reserved:string,limitMicros:number,budget:number) {
    return samePinnedCashModel(stored.fee,book.fee)&&
      canonical(entryCashProof(stored.fee,n,pinnedCash.budgetCents,pinnedCash.holdPolicyHash))===canonical(pinnedCash)&&
      pinnedCash.plannedAllInCents<=budget&&BigInt(pinnedCash.plannedAllInCents)*10000n===money(reserved)&&
      pinnedEntryDepthAvailable(book.bestAskDollars,book.asks,n,limitMicros);
  }

  // No executor instance, exchange or callback. This path cannot enter the
  // submit fence set. The live class path below continues to require V2.
  static async inspectCommittedRecrossFinal(w:CommittedInspection,tx:PoolClient,gate:NativeTerminalZero,
    a:Account,source:DirectEvaluation,terms:ClassExecutionCeiling,stored:MarketEvidence,book:MarketEvidence,
    snapshot:Snapshot,claim:{id:string;reserved:string},sealed:{pin:string;revision:number;proof:V13EntryCashProof}) {
    const limit=inspectionBudget(w,terms), proof=sealed.proof;
    requireProof(w.stage==="FINAL"&&sealed.pin===w.pin&&source.native_zero&&
      source.signal===terms.signal&&source.entry_offer===terms.observedOffer&&
      terms.cashModel===stored.fee.cashRisk?.modelFingerprint&&stored.fee.cashRisk?.artifactDigest===w.fee&&
      proof.holdPolicyHash===w.policy&&proof.version===DIRECT_ENTRY_CASH_RISK_VERSION&&
      proof.reservedExitFeeCents===0&&proof.limitMicros===terms.executionCeilingMicros,
      "recross_inspection_final_scope");
    ProductionExecutor.#assertPinnedStake(proof.budgetCents,sealed.revision,w,limit);
    await gate.inspectCommittedClaim(w,tx,a,source,w.policy,Date.now(),{...claim,state:"DISPATCHED",snapshot},terms);
    const now=Date.now();
    gate.assertClock(source,now);
    requireProof(snapshot.observedAtMs>=source.original_oldest_ms&&snapshot.observedAtMs>=w.reconciledAt&&
      snapshot.cashMicros===w.cash&&money(snapshot.cashMicros)>=BigInt(limit)*10000n&&
      digest({...snapshot,observedAtMs:w.reconciledAt})===w.evidence,
      "recross_inspection_final_history");
    requireProof([book.observedAtMs,book.fee.verifiedAtMs,snapshot.observedAtMs].every(
      ms=>Number.isSafeInteger(ms)&&ms<=now&&now-ms<=5000)&&
      ProductionExecutor.#wireCashAndDepth(stored,book,proof.contracts,proof,claim.reserved,proof.limitMicros,limit),
      "direct_class_wire_terms_changed");
    return Object.freeze({executionAuthority:false as const,outcome:"CHECKED_WITHOUT_SUBMIT" as const});
  }
  static readonly #seenFirstReadErrors = new WeakSet<object>();
  static readonly #ambiguousFirstReadErrors = new WeakSet<object>();
  static readonly #simulationFirstRead = new WeakMap<object,FirstOwnedMarketFeeRefusal>();
  readonly #liveFirstRead = new WeakMap<object,FirstOwnedMarketFeeRefusal>();
  #firstReadWriter:FirstReadReceiptWriter|null=null;
  static readFirstMarketFeeRefusal(error:unknown):FirstOwnedMarketFeeRefusal|undefined{
    if(error===null||typeof error!=="object")return undefined;
    const receipt=this.#simulationFirstRead.get(error);
    this.#simulationFirstRead.delete(error);
    return this.#ambiguousFirstReadErrors.has(error)?undefined:receipt;
  }
  /** Set by actual production factories until independent source qualification. */
  private independentEntryHold = false;
  #directSource:DirectEntrySource|null=null;
  #nativeZero:NativeTerminalZero|null=null;
  bindNativeTerminalZero(sha:string,policyHash:string,admitted:()=>boolean){
    requireProof(!this.#nativeZero&&this.#directSource?.environment==="LIVE_OBSERVATION"&&
      this.exchange.mode==="LIVE"&&this.accountOwnerUserId&&this.authorizeFinalEntry&&!this.heldReconcile&&
      /^[a-f0-9]{64}$/.test(policyHash),"native_recross_binding_invalid");
    this.#nativeZero=new NativeTerminalZero(sha,policyHash,admitted);
  }
  /** Test-only binding. Real factories remain contained; a source label or
   * environment flag alone cannot turn on independent live orders. */
  bindIndependentSimulationSource(source:DirectEntrySource):void {
    requireProof(this.exchange.mode==="SIMULATION"&&!this.#directSource&&source instanceof DirectEntrySource,
      "direct_entry_simulation_binding_invalid");
    source.assertSimulationBinding({accountId:this.ledger.accountId,ownerId:this.accountOwnerUserId});
    this.#directSource=source;
  }
  /** The actual owner factory supplies the source after existing release and
   * startup checks. The general unbound network transport stays contained. */
  bindIndependentLiveSource(source:DirectEntrySource):void{
    requireProof(this.exchange.mode==="LIVE"&&this.accountOwnerUserId&&!this.#directSource&&source instanceof DirectEntrySource,
      "direct_live_source_binding_invalid");
    source.assertExecutorBinding("LIVE",{accountId:this.ledger.accountId,ownerId:this.accountOwnerUserId});
    this.#directSource=source;
  }
  /** Disabled unless a trusted server bootstrap explicitly supplies a scoped writer.
   * No known production entry point calls this method. The SQL wrapper checks the
   * actual session ACL, current owner/lease/fence and exact release independently.
   */
  bindFirstReadReceiptWriter(binding:FirstReadReceiptWriter):void{
    const source=this.#directSource;
    requireProof(source&&this.exchange.mode==="LIVE"&&
      !this.#firstReadWriter&&binding.database!==this.ledger.pool,
      "direct_fee_refusal_writer_binding_invalid");
    this.assertDirectBinding(source);
    source.assertFirstReadReceiptWorkerPin(binding.pin);
    this.#firstReadWriter=Object.freeze({database:binding.database,pin:Object.freeze({...binding.pin})});
  }
  async recordPinnedFirstReadReceipt(error:unknown):Promise<boolean>{
    if(error===null||typeof error!=="object")return false;
    const receipt=this.#liveFirstRead.get(error);
    // Consume before any await. Lost result, rejection or expired lease can
    // never turn into a source-replacement retry on an ambiguous outcome.
    this.#liveFirstRead.delete(error);
    const source=this.#directSource,writer=this.#firstReadWriter;
    if(ProductionExecutor.#ambiguousFirstReadErrors.has(error)||!receipt||!source||!writer||this.exchange.mode!=="LIVE"||
      receipt.accountId!==this.ledger.accountId)return false;
    this.assertDirectBinding(source);
    const pin=writer.pin;
    source.assertFirstReadReceiptWorkerPin(pin);
    const result=await writer.database.query(
      "SELECT CASE WHEN current_user='strata_direct_retry_receipt_writer' AND session_user='strata_direct_retry_receipt_writer' "+
      "THEN private.strata_record_worker_first_market_fee_refusal($1,$2::uuid,$3,$4,$5::bigint,$6,$7,$8,$9) ELSE false END AS recorded",
      [receipt.accountId,pin.ownerId,pin.releaseSha,pin.holderId,pin.fencingToken,pin.credentialFingerprint,
       receipt.crossingKey,receipt.sourceId,receipt.sourceSha256]);
    return result.rows.length===1&&result.rows[0]?.recorded===true;
  }
  /** Telemetry-only bound source identity; does not grant execution authority. */
  get observedBotId():string|null{return this.#directSource?.strategyId??null;}
  get independentSourceBound():boolean{return this.#directSource!==null;}
  get independentSimulationBound():boolean{return this.independentSourceBound&&this.exchange.mode==="SIMULATION";}
  private assertDirectBinding(source:DirectEntrySource):void{
    source.assertExecutorBinding(this.exchange.mode,{accountId:this.ledger.accountId,ownerId:this.accountOwnerUserId});
  }
  private assertLiveSourceQuote(source:unknown, onDirectExpiry?: (ageMs:number)=>void):void{
    if(this.exchange.mode!=="LIVE")return;
    const now=this.now();
    if(!this.#directSource){assertCanonicalEntryQuoteEvidence(source,now);return;}
    if(!onDirectExpiry){assertDirectEntryQuoteEvidence(source,now);return;}
    try{assertDirectEntryQuoteEvidence(source,now);}
    catch(error){
      try{
        if(error instanceof Error && error.message==="direct_entry_original_source_expired"){
          const oldest=(source as Partial<DirectEvaluation>|null)?.original_oldest_ms;
          if(typeof oldest==="number" && Number.isSafeInteger(oldest) && oldest>=0 &&
            Number.isSafeInteger(now) && now>=oldest)onDirectExpiry(now-oldest);
        }
      }catch{/* Optional diagnostics cannot replace the original guard refusal. */}
      throw error;
    }
  }
  /** Orders-disabled review integration only. It does not write a v13 intent,
   * reserve money, issue a wire token, or take a production caller. */
  async prepareTerminalZeroV2Review(input:{enabled?:boolean;nativeIntentRehearsal?:true;nativePreparedLifecycleRehearsal?:true;v2Id:string;witness:V2RecrossProducerWitness;revalidateFlatFrom?:Snapshot}){
    if(input.enabled!==true||process.env.RAILWAY_ENVIRONMENT_ID||process.env.RAILWAY_SERVICE_ID||
       process.env.RAILWAY_PROJECT_ID||!/^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/.test(process.env.V13_DISPOSABLE_DATABASE_URL??""))
       return {status:"DISABLED" as const,executionAuthority:"NONE" as const};
    if((input.nativeIntentRehearsal===true&&process.env.STRATA_NATIVE_V2_INTENT_REHEARSAL!=="true")||
       (input.nativePreparedLifecycleRehearsal===true&&
        (input.nativeIntentRehearsal!==true||process.env.STRATA_NATIVE_V2_PREPARED_REHEARSAL!=="true")))
      return {status:"DISABLED" as const,executionAuthority:"NONE" as const};
    const observed=readRecrossProducerWitness(input.witness), source=observed?.source;
    requireProof(source?.brti&&isCurrentDecisionBrti(source.brti)&&this.#directSource?.environment==="LIVE_OBSERVATION"&&
      !!this.accountOwnerUserId&&source.owner_user_id===this.accountOwnerUserId&&source.account_id===this.ledger.accountId,
      "v2_prepare_current_brti_required");
    const side=source.direction==="UP"?"YES":"NO";
    const book=await this.exchange.market(source.market_ticker,side,undefined,"ENTRY");
    return this.ledger.transaction(async(tx,a)=>{
      const [v]=(await tx.query(`SELECT s.* FROM strata_terminal_zero_candidate.verified_v2_source s
         WHERE s.id=$1 AND s.account_id=$2 AND s.market=$3 AND s.producer_observation_id=$4
         AND NOT EXISTS (SELECT 1 FROM strata_terminal_zero_candidate.verified_v2_source n WHERE n.previous_source_id=s.id)`,
        [input.v2Id,a.id,source.market_ticker,source.id])).rows;
      requireProof(v&&v.body_digest===digest(v.body)&&v.body?.schema==="TERMINAL_ZERO_RECROSS_SOURCE_V2"&&
        v.body?.executionAuthority==="NONE"&&v.body.quoteDigest===source.direct_quote_evidence.normalizedBookDigest&&
        v.body.entryOffer===source.entry_offer&&v.body.ownerId===a.owner_user_id&&
        v.body.releaseSha===source.worker_pin?.releaseSha&&v.body.fencingToken===source.worker_pin?.fencingToken&&
        String(v.fencing_token)===v.body.fencingToken&&v.body.holderId===source.worker_pin?.holderId&&
        source.worker_pin?.credentialFingerprint===a.key_fingerprint,
        "v2_prepare_source_scope_mismatch");
      const [active]=(await tx.query(`SELECT 1 FROM private.kalshi_account_worker_lease l
        JOIN strata_terminal_zero_candidate.eligibility e ON e.account_id=l.execution_account_id AND e.owner_id=l.owner_user_id
        WHERE l.execution_account_id=$1 AND l.owner_user_id=$2 AND l.holder_id=$3 AND l.fencing_token=$4
          AND l.credential_fingerprint=$5 AND l.state='owned' AND NOT l.account_kill AND l.arm_requested
          AND l.heartbeat_at<=clock_timestamp() AND l.heartbeat_at>clock_timestamp()-interval '5 seconds'
          AND e.market=$6 AND e.policy_hash=$7 AND e.release_sha=$8 AND e.review_id=$9
          AND e.enabled AND e.expires_at>clock_timestamp() FOR SHARE OF l,e`,
        [a.id,a.owner_user_id,source.worker_pin?.holderId,source.worker_pin?.fencingToken,a.key_fingerprint,
          source.market_ticker,v.body.policyHash,v.body.releaseSha,v.body.reviewId])).rows;
      requireProof(active,"v2_prepare_lease_or_review_missing");
      let currentReceiptId=v.current_receipt_id;
      if(input.revalidateFlatFrom!==undefined){
        // Read-only replacement of the *receipt used by this transaction*.
        // The previously stored source, witness and original market clock do
        // not move. A caller cannot manufacture either authenticated snapshot.
        const previous=structuredClone(input.revalidateFlatFrom);
        const currentSnapshot=this.#economicReconciledSnapshot;
        const [stored]=(await tx.query(`SELECT payload,digest FROM public.v13_production_observation
          WHERE id=$1 AND account_id=$2 AND kind='RECONCILIATION'`,[v.current_receipt_id,a.id])).rows;
        const originalDigest=digest(previous);
        requireProof(stored&&stored.digest===digest(stored.payload)&&stored.payload?.fullSnapshotDigest===originalDigest&&
          stored.payload?.observedAtMs===previous.observedAtMs,"v2_flat_revalidation_old_full_proof_mismatch");
        const now=this.now();
        requireProof(currentSnapshot&&currentSnapshot.authenticated&&currentSnapshot.complete&&currentSnapshot.cashExact&&
          !currentSnapshot.unexplainedCashActivity&&currentSnapshot.positions.length===0&&
          currentSnapshot.orders.every(o=>o.terminal)&&currentSnapshot.observedAtMs>previous.observedAtMs&&
          currentSnapshot.observedAtMs<=now&&now-currentSnapshot.observedAtMs<=5000&&
          a.reconciled_at?.getTime()===currentSnapshot.observedAtMs&&
          canonical(identity(a))===canonical(currentSnapshot.identity),"v2_flat_revalidation_new_full_proof_unavailable");
        const fullDigest=digest(currentSnapshot);
        const normalized=(x:Snapshot)=>{const {observedAtMs:_,...economics}=x;return economics;};
        requireProof(canonical(normalized(previous))===canonical(normalized(currentSnapshot)),
          "v2_flat_revalidation_economics_changed");
        const [latest]=(await tx.query(`SELECT id,payload,digest FROM public.v13_production_observation
          WHERE account_id=$1 AND kind='RECONCILIATION' AND payload->>'fullSnapshotDigest'=$2
          ORDER BY observed_at DESC,id DESC LIMIT 1`,[a.id,fullDigest])).rows;
        requireProof(latest&&latest.digest===digest(latest.payload)&&latest.payload?.observedAtMs===currentSnapshot.observedAtMs,
          "v2_flat_revalidation_new_receipt_missing");
        currentReceiptId=latest.id;
      }
      const [current]=(await tx.query(`SELECT 1 FROM public.v13_production_observation o
        JOIN public.v13_production_intent i ON i.id=$3 AND i.account_id=o.account_id
        WHERE o.id=$1 AND o.account_id=$2 AND o.kind='RECONCILIATION'
          AND o.payload->>'fullSnapshotDigest'=$4
          AND o.payload->'authenticated'='true'::jsonb AND o.payload->'complete'='true'::jsonb
          AND o.payload->'counts'->'nonzeroPositions'='0'::jsonb AND o.payload->'counts'->'nonterminalOrders'='0'::jsonb
          AND i.kind='ENTRY' AND i.state='TERMINAL' AND i.terminal AND i.filled_hundredths=0 AND i.reserved_micros=0
          AND i.exchange_order_id IS NOT NULL AND i.market=$5
          AND NOT EXISTS (SELECT 1 FROM public.v13_production_position pn WHERE pn.account_id=i.account_id AND pn.quantity_hundredths<>0)
          AND NOT EXISTS (SELECT 1 FROM public.v13_production_intent j WHERE j.account_id=i.account_id AND NOT j.terminal
            AND NOT (j.kind='EXIT' AND private.strata_has_economic_exit_discharge(j.account_id,j.client_order_id)))`,
        [currentReceiptId,a.id,v.original_intent_id,a.evidence_digest,source.market_ticker])).rows;
      requireProof(current&&a.reserved_micros==="0"&&!a.blocked_reason,"v2_prepare_current_flat_receipt_missing");
      await this.gate(tx,a,false,null,false,true,undefined,true);
      const p=await this.ledger.policy(tx,a);
      requireProof(typeof p.policyHash==="string"&&p.policyHash===v.body.policyHash&&p.entryPolicyVersion===source.entry_policy_version,
        "v2_prepare_policy_changed");
      const now=this.now();
      this.assertLiveSourceQuote(source);
      requireProof(source.brti&&isCurrentDecisionBrti(source.brti)&&now-source.original_oldest_ms<=p.maxQuoteAgeMs,
        "v2_prepare_brti_expired");
      let holdPolicyHash:string|undefined;
      if(a.owner_held_policy!=null){await this.ledger.verifyOwnerHeldPolicy(a,tx);holdPolicyHash=p.policyHash;}
      const cap=await readPrepareEntryCapacity((sql,args)=>tx.query(sql,args),a.id,new Date(new Date(now).toISOString().slice(0,10)));
      const stake=await this.readConfiguredStake(tx), noLossCap=this.isNoLossCapStake(stake,p);
      const cash=money(a.cash_micros)-money(a.reserved_micros);
      const capital=BigInt(p.capitalLimitCents)*10_000n-money(cap.basis)-money(a.reserved_micros)-(noLossCap?0n:money(cap.total_loss));
      requireProof(stake.cents<=p.maxEntryStakeCents&&selectedAllInCashBudgetFunded({presetId:stake.presetId,
        selectedBudgetCents:stake.capitalCents,cashMicros:money(a.cash_micros),otherReservedMicros:money(a.reserved_micros)}),
        "v2_prepare_stake_unfunded");
      const f=preflightV13LiveMoneyEntry({policy:p,strategyParameterSetId:source.strategy_parameter_set_id,
        strategyParameterHash:source.strategy_parameter_hash,signal:source.signal,direction:source.direction,
        referenceOffer:source.entry_offer,bestAskDollars:book.bestAskDollars,askLevels:book.asks,quoteAgeMs:now-book.observedAtMs,
        nowMs:now,feeEvidence:book.fee,availableCashCents:cents(cash),capitalRemainingCents:cents(capital),openPositions:Number(cap.open),
        realizedDailyLossCents:Math.ceil(Number(money(cap.daily_loss))/10_000),realizedTotalLossCents:Math.ceil(Number(money(cap.total_loss))/10_000),
        configuredStakeCents:stake.cents,requireCashRisk:true,noLossCap,holdPolicyHash,retainQualifiedReference:true});
      requireProof(f.ok,f.ok?"":f.reason);
      requireProof(f.plannedAllInCents<=stake.cents&&f.plannedAllInCents<=p.maxEntryAllInCents,"v2_prepare_fee_inclusive_cap_exceeded");
      if(f.cashRisk)requireProof(book.fee.cashRisk?.marketTicker===source.market_ticker&&book.fee.cashRisk.side===side&&
        book.fee.cashRisk.policyHash===p.policyHash&&book.fee.cashRisk.artifactDigest===a.fee_artifact_digest,"v2_prepare_fee_identity");
      requireProof(isCurrentDecisionBrti(source.brti)&&this.now()-source.original_oldest_ms<=p.maxQuoteAgeMs,"v2_prepare_observation_expired");
      if(input.nativeIntentRehearsal===true){
        // Same locked native create transaction and fee/stake preflight as the
        // review preparation. This disposable variant is irreversibly BLOCKED,
        // without a reserve, position, send capability or eligible client ID.
        const scope=await tx.query("SELECT current_user AS who,current_database() AS db,host(inet_server_addr()) AS host");
        requireProof(scope.rows[0]?.who==="v13_test"&&/^v13_disposable_[0-9]+$/.test(scope.rows[0]?.db)&&
          scope.rows[0]?.host==="127.0.0.1","native_v2_rehearsal_requires_loopback");
        const id=randomUUID(),clientOrderId="no-wire-v2-"+id;
        const request:Request={market:source.market_ticker,side,action:"BUY",contracts:f.plan.contracts,
          limitMicros:Math.round(f.plan.limitPrice*1_000_000),timeInForce:"IOC",reduceOnly:false,clientOrderId};
        const preparedRehearsal=input.nativePreparedLifecycleRehearsal===true;
        const decision={source,policy:p,preflight:f,executionAuthority:"NONE",configuredStakeCents:stake.cents,
          ...(preparedRehearsal?{rehearsalLifecycle:"PREPARED_NO_WIRE"}:{}) ,
          originalIntentId:v.original_intent_id,reconciliationId:currentReceiptId,sourceReconciliationId:v.current_receipt_id,recrossSourceId:input.v2Id};
        const reserved=preparedRehearsal?BigInt(f.plannedAllInCents)*10_000n:0n;
        // The recovery digest is an integrity checksum, NOT a wire permit.
        // Neither the legacy source identity nor any signing capability exists.
        const integrity=preparedRehearsal?digest({id,request,decision,policyHash:p.policyHash,fee:f.feeEvidenceFingerprint}):"0".repeat(64);
        const native=await tx.query(`INSERT INTO public.v13_production_intent(id,account_id,crossing_key,kind,market,side,
           request,decision,policy_hash,fee_fingerprint,capability_digest,client_order_id,reserved_micros,exit_fee_micros,
           state,terminal,recross_v2_source_id,recross_v2_original_intent_id)
          VALUES($1,$2,$3,'ENTRY',$4,$5,$6,$7,$8,$9,$10,$11,$12,0,$13,$14,$15,$16)
          ON CONFLICT DO NOTHING RETURNING id`,
          [id,a.id,source.market_ticker+":recross-v2:"+v.original_intent_id,source.market_ticker,side,
           JSON.stringify(request),JSON.stringify(decision),p.policyHash,f.feeEvidenceFingerprint,integrity,clientOrderId,String(reserved),
           preparedRehearsal?"PREPARED":"BLOCKED",!preparedRehearsal,input.v2Id,v.original_intent_id]);
        if(native.rowCount===1&&preparedRehearsal){
          a.reserved_micros=String(money(a.reserved_micros)+reserved);
          await tx.query("INSERT INTO v13_production_position(id,account_id,market,side) VALUES($1,$2,$3,$4)",[id,a.id,request.market,side]);
          this.fault("after_reservation");
          await this.ledger.persist(tx,a);
        }
        await this.ledger.assertConservation(tx,a);
        return native.rowCount===1?{status:preparedRehearsal?"NATIVE_PREPARED_NO_WIRE" as const:"NATIVE_INTENT_REVIEW_ONLY" as const,id,executionAuthority:"NONE" as const}:
          {status:"ALREADY_CLAIMED" as const,executionAuthority:"NONE" as const};
      }
      const inserted=await tx.query(`WITH claim AS (
        INSERT INTO strata_terminal_zero_candidate.prepare_claim (account_id,market,source_id)
        VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING source_id)
        INSERT INTO strata_terminal_zero_candidate.prepared_review
          (source_id,contracts,limit_micros,planned_all_in_cents,stake_cents,fee_fingerprint,brti_sequence,execution_authority)
        SELECT source_id,$4,$5,$6,$7,$8,$9,'NONE' FROM claim RETURNING source_id`,
        [a.id,source.market_ticker,input.v2Id,f.plan.contracts,Math.round(f.plan.limitPrice*1_000_000),
          f.plannedAllInCents,stake.cents,f.feeEvidenceFingerprint,source.brti.seq]);
      return {status:inserted.rowCount===1?"PREPARED_REVIEW_ONLY" as const:"ALREADY_CLAIMED" as const,executionAuthority:"NONE" as const};
    },{lockTimeoutMs:1200});
  }

  async captureIndependentEntry(afterCommit?:(hint:DirectCommittedMetadataSource)=>void):Promise<string|null>{
    const source=this.#directSource;
    requireProof(source,"direct_entry_source_binding_invalid");
    this.assertDirectBinding(source);
    const origin=this.#nativeZero;
    return source.capture(this.ledger.pool,undefined,afterCommit,undefined,
      origin?(s,previous)=>origin.identify(s,previous):undefined);
  }
  async captureIndependentExit(parentId:string):Promise<string|null>{
    const source=this.#directSource;
    requireProof(source,"direct_held_source_binding_invalid");
    this.assertDirectBinding(source);
    return source.captureHeld(this.ledger.pool,parentId);
  }
  private assertIntentSourceKind(i:Intent):void {
    if(i.kind==="EXIT"){
      const owned=i.decision?.ownedEvaluation as {sourceDirectHeldId?:unknown}|undefined;
      if(this.#directSource||owned?.sourceDirectHeldId!=null){
        requireProof(this.#directSource&&typeof owned?.sourceDirectHeldId==="string","direct_held_intent_source_mismatch");
        this.assertDirectBinding(this.#directSource);
      }
      return;
    }
    if(i.kind!=="ENTRY")return;
    if(this.#directSource||i.direct_source_id!=null){
      requireProof(this.#directSource&&i.direct_source_id&&i.evaluation_id===null,
        "direct_entry_intent_source_mismatch");
      this.assertDirectBinding(this.#directSource);
      const entrySource=i.decision?.source as Partial<DirectEvaluation>|undefined;
      if(entrySource?.class_refusal_of!==undefined)requireProof(i.kind==="ENTRY"&&i.decision?.executionCeiling&&
        this.#directSource.validClassContinuation(entrySource as DirectEvaluation,i.decision.executionCeiling as ClassExecutionCeiling),
        'class_fresh_cross_not_current');
      if(entrySource?.price_retry_of!==undefined)requireProof(this.#directSource.priceRetryPermitted(),'direct_price_retry_release_disabled');
    }
  }
  containLiveEntries():void { this.independentEntryHold=true; }
  get liveEntryContained():boolean { return this.independentEntryHold; }
  private assertEntrySourceAvailable():void {
    requireProof(!this.independentEntryHold, "production_independent_entry_source_unavailable");
  }
  static isFinalFence(check: () => Promise<void>): boolean { return this.#fences.has(check); }
  // Candidate only. No live direction issuer, activation flag or caller-supplied HTTP mode.
  readonly #directionPin:DirectionPin|null;
  readonly #readDirection:((tx:PoolClient)=>Promise<LockedView>)|null;
  constructor(readonly ledger: ProductionLedger, readonly exchange: Exchange,
    readonly now: () => number = Date.now, readonly fault: (stage: string) => void = () => {},
    directionPin:DirectionPin|null=null,readDirection:((tx:PoolClient)=>Promise<LockedView>)|null=null) {
    requireProof((directionPin===null)===(readDirection===null),"direction_binding_missing");
    requireProof(directionPin===null||exchange.mode==="SIMULATION","direction_orders_disabled");
    this.#readDirection=readDirection;
    this.#directionPin=directionPin===null?null:Object.freeze({...directionPin});
  }
  /** Set only for an owned user account. The legacy singleton leaves this null. */
  accountOwnerUserId: string | null = null;
  timingObserver: TimingObserver | null = null;
  startTiming(stage:ExecutionStage,context:Partial<StageContext>={}) {
    return beginExecutionStage(this.timingObserver,stage,{...context,
      accountId:this.ledger.accountId,mode:this.exchange.mode});
  }

  /** Server-owned hooks; snapshot acquisition alone must never renew authority. */
  afterReconcile: ((snapshot: Snapshot, subtimings?:ExecutionSubtimings, scheduling?:ReconcileSchedulingContext) => Promise<ReconcileSchedulingResult>) | null = null;
  /** Sticky same-session recovery. Server-owned closure always uses native held
   * ledger reconciliation; presence suppresses authority renewal permanently. */
  heldReconcile: ((snapshot:Snapshot,revision:string)=>Promise<ReconciliationReceipt>)|null=null;
  /** Public-only optional scheduling hook. Never fee/account/order authority. */
  prefetchCommittedPublicMetadata: ((hint:CommittedForwardSourceHint)=>{
    source:CommittedForwardSourceHint;pause?():void;discard(reason?:string):void;drained:Promise<void>;
  }|null)|null=null;
  prefetchDirectPublicMetadata:((hint:DirectCommittedMetadataSource)=>ReturnType<NonNullable<ProductionExecutor["prefetchCommittedPublicMetadata"]>>)|null=null;
  finalPublicMetadata:FinalPublicMetadataHooks|null=null;
  // One bounded handoff of public source coordinates for a newly committed ENTRY.
  #preparedPublic:PreparedPublicHandoff|null=null;
  /** Discard public evidence when the owner worker stops before dispatch.
   * Does not alter the committed intent or settlement and cannot be recalled by
   * the next invocation. The authoritative STOP fences still apply. */
  abandonPreparedPublic(id:string):void {
    const prepared=this.#preparedPublic;
    if(!prepared||prepared.id!==id)return;
    this.#preparedPublic=null;
    if(prepared.invocation)this.finalPublicMetadata?.finish(id,prepared.invocation);
  }
  /** Internal opt-in scheduling only; no client or authority input. */
  overlapFinalAccountSnapshot = false;
  /** Off by default. Changes public GET scheduling only, never order authority. */
  earlyDirectPublicMetadataPrefetch = false;
  overlapInitialMarketRead = false;
  private phaseContext(i:Intent,invocation:symbol|undefined):FinalPublicMetadataContext|null {
    if(!invocation)return null;
    const source=i.decision?.source as Record<string,any>|undefined;
    if(!source||typeof source!=="object")return null;
    try{return {intentId:i.id,invocation,policyHash:i.policy_hash,source:{evaluationId:(i.direct_source_id??i.evaluation_id)!,marketTicker:i.market,
      evaluatedAtMs:new Date(source.evaluated_at).getTime(),btcProviderAgeMs:source.btc_provider_age_ms,
      btcReceiveAgeMs:source.btc_receive_age_ms,marketAgeMs:source.market_age_ms}};}catch{return null;}
  }
  authorizeFinalEntry: ((tx: PoolClient) => Promise<void>) | null = null;

  private async assertEntryPolicyWindow(tx: PoolClient, source: {
    market_ticker: string; target: number; crossing_key: string;
  }): Promise<void> {
    const w = (await tx.query(`SELECT entry_policy_version,target,crossing_key,
      crossing_consumed,starts_at,ends_at FROM forward_test_windows
      WHERE ticker=$1 FOR SHARE`, [source.market_ticker])).rows[0];
    requireProof(w && w.entry_policy_version === V13_ENTRY_POLICY_VERSION &&
      w.target === source.target && w.crossing_key === source.crossing_key &&
      w.crossing_consumed === true &&
      w.starts_at instanceof Date && w.starts_at.getTime() <= this.now() &&
      w.ends_at instanceof Date && w.ends_at.getTime() > this.now(),
      "production_entry_window_or_claim_not_current");
  }

  private async readConfiguredStake(tx: PoolClient): Promise<{ cents: number; revision: number; presetId:string|null; presetRevision:number|null; capitalCents:number|null }> {
    const row = this.accountOwnerUserId
      ? (await tx.query(ownedStakeLock("$2"), [this.ledger.accountId, this.accountOwnerUserId])).rows[0]
      : (await tx.query(`SELECT configured_stake_cents, revision
      FROM strata_configured_stake WHERE id='production' FOR UPDATE`)).rows[0];
    return this.checkedStake(row);
  }
  private checkedStake(row:Record<string,unknown>){
    const cents = Number(row?.configured_stake_cents);
    const revision = Number(row?.revision);
    requireProof(Number.isSafeInteger(cents) && cents >= 1 &&
      Number.isSafeInteger(revision) && revision >= 1, "configured_stake_missing");
    return { cents, revision, presetId:typeof row?.risk_preset_id==="string"?row.risk_preset_id:null, presetRevision:Number.isSafeInteger(row?.risk_preset_revision)?Number(row.risk_preset_revision):null,capitalCents:Number.isSafeInteger(row?.risk_capital_cents)?Number(row.risk_capital_cents):null };
  }

  /**
   * The only two explicit owner-approved modes that omit daily and lifetime
   * realized-loss cutoffs. No caller flag alone can grant this exemption.
   * It is bound to the persisted preset, owner, stake, capital, immutable
   * policy hash and single-position safety at BOTH PREPARE and FINAL.
   *
   * Existing percentage-based and absolute-dollar risk policies continue
   * to use their normal loss limits. No realized loss is erased, and the
   * signed exchange cash/reservation check never changes.
   */
  private isNoLossCapStake(
    stake:Awaited<ReturnType<ProductionExecutor["readConfiguredStake"]>>,
    p:V13ApprovedLiveMoneyPolicy,
  ):boolean {
    if(!isNoHistoricalLossLimitPresetId(stake.presetId))return false;
    const common=!!this.accountOwnerUserId && this.exchange.mode==="LIVE" &&
      stake.presetRevision===1 && stake.capitalCents===p.capitalLimitCents &&
      p.state==="APPROVED" && p.maxOpenPositions===1 &&
      p.maxDailyLossCents===p.capitalLimitCents &&
      p.maxTotalLossCents===p.capitalLimitCents &&
      p.policyHash===computeV13LiveMoneyPolicyHash(p);
    const dollars=stake.presetId===FIXED_FIFTEEN_NO_LOSS_CAP_PRESET_ID &&
      stake.cents===1500 && p.maxEntryStakeCents===1500 && p.maxEntryAllInCents===1500;
    // The existing $5 / $25 baseline is 20% allocated gross and 25% all-in
    // risk reserve on stake. All values are integer cents, so $990 -> $4,950
    // approved capital and $1,237.50 fee-inclusive entry ceiling.
    const proportional=stake.presetId===PROPORTIONAL_TWENTY_NO_LOSS_CAP_PRESET_ID &&
      Number.isSafeInteger(stake.cents) && stake.cents>=500 && stake.cents<=2500000 &&
      p.capitalLimitCents===stake.cents*5 &&
      p.maxEntryStakeCents===stake.cents &&
      p.maxEntryAllInCents===Math.floor(stake.cents*5/4);
    // The all-in amount is EXACTLY the approved gross-plus-fees-and-exit
    // reserve ceiling. The stored capital value is the selected amount,
    // never a separate 5x bankroll requirement or historical loss cutoff.
    const pct=cashAllocationPercentFromPresetId(stake.presetId);
    const selectedCash=pct!==null &&
      Number.isSafeInteger(stake.cents)&&stake.cents>=1 &&
      p.capitalLimitCents>=500&&p.capitalLimitCents<=2_500_000 &&
      stake.cents===Math.floor(p.capitalLimitCents*pct/100) &&
      p.maxEntryStakeCents===stake.cents &&
      p.maxEntryAllInCents===stake.cents;
    requireProof(common && (dollars||proportional||selectedCash),
      "no_loss_cap_owner_policy_mismatch");
    return true;
  }

  #economicReconciledSnapshot:Snapshot|null=null;
  captureEconomicProtectiveEvidence(clientId:string):object|undefined{
    if(!economicExitFinalityEnabled()||!this.#economicReconciledSnapshot||!this.accountOwnerUserId||this.exchange.mode!=="LIVE")return undefined;
    return captureEconomicProtectiveEvidence({ownerId:this.accountOwnerUserId,accountId:this.ledger.accountId,clientId},this.#economicReconciledSnapshot);
  }
  private async economicUnknownProof(tx:PoolClient,a:Account,currentIntentId:string|null,snapshot=this.#economicReconciledSnapshot,prepareReads?:PrepareReadCapture,batchCanonical=false){
    if(!economicExitFinalityEnabled()||!snapshot||!this.accountOwnerUserId||this.exchange.mode!=="LIVE")return null;
    return readEconomicRuntimeEvidence(tx,{account:a,ownerId:this.accountOwnerUserId,snapshot,nowMs:this.now(),currentIntentId},prepareReads,batchCanonical);
  }
  async gate(tx: PoolClient, a: Account, allowBlockedExit = false, ignoreIntentId: string | null = null, lifecycle = false, allowEconomicProof=true,prepareReads?:PrepareReadCapture,batchCanonical:boolean|"first-entry"=false): Promise<void> {
    requireProof(a.commissioned && !a.kill_switch && a.execution_enabled &&
      /^[0-9a-f]{64}$/.test(a.commissioning_digest ?? "") &&
      Number(a.subaccount) === 1 && Number(a.exchange_index) === 2, "production_authority_disabled_or_uncommissioned");
    requireProof(a.cash_precision_verified && /^[0-9a-f]{64}$/.test(a.fee_artifact_digest ?? ""),
      "production_fee_or_cash_precision_approval_missing");
    requireProof(!a.blocked_reason || allowBlockedExit || lifecycle, "production_account_frozen");
    requireProof(a.reconciled_at && a.reconciled_at.getTime() <= this.now() &&
      this.now() - a.reconciled_at.getTime() <= 15_000, "production_reconciliation_stale");
    // Preserve each gate boundary and refusal order. Only its independent
    // non-locking reads are batched; locked policy decoding remains separate.
    const signed=this.#economicReconciledSnapshot,owner=this.accountOwnerUserId;
    const joined=batchCanonical==="first-entry"&&!lifecycle&&allowEconomicProof&&owner&&signed&&
      this.exchange.mode==="LIVE"&&economicExitFinalityEnabled()
      ?await observePrepareRead(prepareReads,'initial_authority',()=>firstEntryGateRead(tx,a.id,ignoreIntentId,owner)):null;
    let ownedGate = joined?joined.facts:this.accountOwnerUserId ? (await observePrepareRead(prepareReads,'initial_authority',()=>tx.query(OWNED_GATE_READ_SQL,
      [a.id,ignoreIntentId,lifecycle,this.accountOwnerUserId]))).rows[0] : null;
    if(ownedGate?.has_uncertain_order===true&&!lifecycle&&allowEconomicProof){
      const proof=joined
        ?(joined.receipts.length?verifyEconomicRuntimeEvidence(joined.receipts,{
          account:a,ownerId:owner!,snapshot:signed!,currentIntentId:ignoreIntentId,nowMs:this.now()}):null)
        :await this.economicUnknownProof(tx,a,ignoreIntentId,undefined,prepareReads,!!batchCanonical);
      if(proof&&batchCanonical==="first-entry"){
        // Same projection as the sequential recheck. Only discharge IDs that
        // were just proven in THIS invocation. Unknown entries still block.
        const facts=(await observePrepareRead(prepareReads,'rechecked_authority',()=>
          tx.query(OWNED_RECHECK_WITH_IDS_SQL,[a.id,ignoreIntentId,true,this.accountOwnerUserId]))).rows[0];
        const ids:unknown=facts?.remaining_ids;
        if(facts?.has_uncertain_order===true&&Array.isArray(ids)&&ids.length>0&&ids.length<=1000&&
          ids.every(id=>typeof id==="string"&&proof.exitIds.includes(id))){
          ownedGate={...facts,has_uncertain_order:false};
        }
      }else if(proof){
        const remaining=(await observePrepareRead(prepareReads,'remaining_ids',()=>tx.query("SELECT id FROM v13_production_intent WHERE account_id=$1 AND state IN ('DISPATCHED','UNKNOWN') AND ($2::text IS NULL OR id<>$2)",[a.id,ignoreIntentId]))).rows;
        if(remaining.length>0&&remaining.every(r=>proof.exitIds.includes(r.id))){
          // lifecycle=true is only the original SQL projection here. The caller
          // remains a normal order gate and still enforces every authority below.
          const facts=(await observePrepareRead(prepareReads,'rechecked_authority',()=>tx.query(OWNED_GATE_READ_SQL,[a.id,ignoreIntentId,true,this.accountOwnerUserId]))).rows[0];
          if(facts)ownedGate={...facts,has_uncertain_order:false};
        }
      }
    }
    const unknown = ownedGate ? null : await tx.query(`SELECT id FROM v13_production_intent WHERE account_id=$1
      AND state IN ('DISPATCHED','UNKNOWN') AND ($2::text IS NULL OR id<>$2)`, [a.id, ignoreIntentId]);
    requireProof(lifecycle || (ownedGate ? ownedGate.has_uncertain_order === false : unknown!.rows.length === 0),
      "production_uncertain_order_blocks_mutation");
    if (this.accountOwnerUserId) {
      requireProof(ownedGate && ownedGate.owner_user_id === this.accountOwnerUserId,
        "foreign_execution_account");
      const master = {rows:Array.isArray(ownedGate.master_rows)?ownedGate.master_rows:[]};
      requireProof(master.rows.length === 1 && master.rows[0]?.manual_kill_switch === false &&
        master.rows[0]?.live_execution_enabled === true, "production_master_kill_switch_or_flag");
      const policy = {rows:Array.isArray(ownedGate.policy_rows)?ownedGate.policy_rows:[]};
      requireProof(policy.rows.length === 1 && /^[0-9a-f]{64}$/.test(String(policy.rows[0]?.policy_hash ?? "")),
        "production_policy_missing");
      return;
    }
    if (this.exchange.mode === "SIMULATION") {
      const target = await tx.query("SELECT current_database() AS db,host(inet_server_addr()) AS host");
      requireProof(process.env.NODE_ENV === "test" &&
        /^v13_disposable_[a-z0-9_]+$/.test(target.rows[0].db) &&
        ["127.0.0.1", "::1"].includes(target.rows[0].host), "simulation_requires_disposable_postgres");
    } else {
      requireProof(process.env.NODE_ENV === "production" &&
        process.env.LIVE_EXECUTION_ENABLED === "true" &&
        process.env.V13_PRODUCTION_EXECUTION_ENABLED === "true" &&
        process.env.MICRO_LIVE_ACCOUNT_MODE === "exclusive" &&
        process.env.KALSHI_BOT_SUBACCOUNT === "1", "production_runtime_binding_or_flags_disabled");
      const master = await tx.query("SELECT manual_kill_switch,live_execution_enabled FROM live_execution_config FOR SHARE");
      requireProof(master.rows.length === 1 && master.rows[0].manual_kill_switch === false &&
        master.rows[0].live_execution_enabled === true, "production_master_kill_switch_or_flag");
      const boundary = await tx.query(`SELECT * FROM micro_live_pair_boundary WHERE subaccount_number=1
        AND exchange_index=2 FOR SHARE`);
      const b = boundary.rows[0];
      requireProof(boundary.rows.length === 1 && b.state === "initialized" && b.initialized_run_id &&
        b.restricted_key_fingerprint === a.key_fingerprint &&
        b.activity_checkpoint_digest === a.commissioning_digest, "production_commissioning_linkage_missing");
    }
  }

  async reconcile(): Promise<void>;
  async reconcile(scheduling:ReconcileSchedulingContext): Promise<WorkerReconcileResult>;
  async reconcile(scheduling:ReconcileSchedulingContext = Object.freeze({origin:"normal",allowEarlyTechnicalLeaseReuse:false})): Promise<WorkerReconcileResult> {
    const done=this.startTiming("reconciliation");
    let schedulingResult:ReconcileSchedulingResult=undefined;
    try {
      this.#economicReconciledSnapshot=null;
      const { account: a, earliest: floor } = await this.ledger.readReconcileAccount();
      if (a.owner_held_policy != null) await this.ledger.verifyOwnerHeldPolicy(a);
      const signed=this.startTiming("signed_snapshot"),feedTiming=new OwnedFeedTimingCapture();
      let snapshot:Snapshot;
      try {snapshot=await feedTiming.run(()=>this.exchange.snapshot(identity(a), floor ? new Date(floor).getTime() : this.now()));signed("completed",{signedFeedReads:feedTiming.snapshot(),signedSnapshotPhases:feedTiming.snapshotPhases()});}
      catch(error){signed("rejected",{error,signedFeedReads:feedTiming.snapshot(),signedSnapshotPhases:feedTiming.snapshotPhases()});throw error;}
      const commit=this.startTiming("ledger_reconcile_commit");
      let reconciliationReceipt: ReconciliationReceipt;
      try {reconciliationReceipt=this.heldReconcile
          ?await this.heldReconcile(snapshot,a.revision)
          :await this.ledger.reconcile(snapshot,a.revision,this.now());
        if(!this.heldReconcile&&this.accountOwnerUserId&&this.exchange.mode==="LIVE"&&economicExitFinalityEnabled())
          this.#economicReconciledSnapshot=structuredClone(snapshot);
        commit("completed",{reconciliationReceipt});}
      catch(error){commit("rejected",{error});throw error;}
      if(this.afterReconcile&&!this.heldReconcile){
        const after=this.startTiming("after_reconcile"),subtimings=new ExecutionSubtimings();
        try{schedulingResult=await this.afterReconcile(snapshot,subtimings,scheduling);after("completed",{substageTimings:subtimings.snapshot(true)});}
        catch(error){after("rejected",{error,substageTimings:subtimings.snapshot(false)});throw error;}
      }
      if(this.#nativeZero&&!this.heldReconcile)this.#nativeZero.observe(reconciliationReceipt,snapshot,this.now());
      done("completed");
      if (reconciliationReceipt.holdOwnedPositionToSettlement) {
        return { ...schedulingResult, holdOwnedPositionToSettlement: true };
      }
      return schedulingResult;
    }catch(error){this.#nativeZero?.reset();this.#economicReconciledSnapshot=null;done("rejected",{error});throw error;}
  }

  async prepareEntry(evaluationId: string, invocationActive?:()=>boolean): Promise<string> {
    this.assertEntrySourceAvailable();
    const done=this.startTiming("prepare_entry",{evaluationId});
    const diagnostics: {price?: EntryPriceDiagnostics;sizing?:EntrySizingDiagnostics;subtimings:ExecutionSubtimings;prepareReads?:PrepareReadCapture} = {subtimings:new ExecutionSubtimings(),
      prepareReads:this.timingObserver&&this.#directSource&&this.accountOwnerUserId&&this.exchange.mode==="LIVE"?new PrepareReadCapture():undefined};
    try{const id=await this.prepareEntryMeasured(evaluationId, diagnostics, invocationActive);done("completed",{entryPrice:diagnostics.price,entrySizing:diagnostics.sizing,substageTimings:diagnostics.subtimings.snapshot(true),prepareReadTiming:diagnostics.prepareReads?.snapshot(false)});return id;}
    catch(error){
      recordPrepareEntryPriceFacts(error,diagnostics.price);
      done("rejected",{error,entryPrice:diagnostics.price,entrySizing:diagnostics.sizing,substageTimings:diagnostics.subtimings.snapshot(false),prepareReadTiming:diagnostics.prepareReads?.snapshot(true)});throw error;}
  }
  private async prepareEntryMeasured(evaluationId: string, diagnostics: {price?: EntryPriceDiagnostics;sizing?:EntrySizingDiagnostics;subtimings:ExecutionSubtimings;prepareReads?:PrepareReadCapture}, invocationActive?:()=>boolean): Promise<string> {
    const subtimings=diagnostics.subtimings;subtimings.mark("source_read_and_validation");
    const direct=this.#directSource;
    if(direct)this.assertDirectBinding(direct);
    const pending=direct&&this.#nativeZero?direct.pendingNative(evaluationId,this.now()):null;
    const source = direct?(pending??await direct.readExact(this.ledger.pool,evaluationId,this.now())):
      (await this.ledger.pool.query("SELECT * FROM forward_test_evaluations WHERE id=$1", [evaluationId])).rows[0];
    requireProof(source && source.evaluation_source === (direct?(direct.environment==="SIMULATION"?"direct_simulation_v1":"direct_live_v1"):"paper") &&
      source.strategy_parameter_set_id === V13_CHAMPION_PARAMETER_SET.id &&
      source.strategy_parameter_hash === V13_CHAMPION_PARAMETER_HASH &&
      source.qualifying_trigger && (source.fresh_cross || (direct && source.bot_strategy_id===WARREN_BOT)) && !source.position_was_open &&
      source.crossing_key && source.feed_freshness === "current" &&
      ["SCOUT", "CONFIRM"].includes(source.signal) && ["UP", "DOWN"].includes(source.direction),
    "production_source_not_qualifying_champion");
    // A committed recross is spent, even after expiry. It cannot re-enter via
    // the ordinary duplicate shortcut or a cold worker with a different seal.
    if(direct&&source.native_zero)requireProof(pending&&invocationActive?.(),"native_recross_requires_new_worker_observation");
    assertChampionSourceReference(source);
    // Reuse the existing canonical-evidence clock sample; never refresh a source
    // timestamp. This only avoids provider work for an already-expired LIVE feed.
    let feedAlreadyExpired = false;
    let initialSourceElapsed: number | null = null;
    if(this.exchange.mode==="LIVE") {
      const sampledNow = this.now();
      if(direct)assertDirectEntryQuoteEvidence(source,sampledNow);else assertCanonicalEntryQuoteEvidence(source,sampledNow);
      const elapsed = sampledNow - new Date(source.evaluated_at).getTime();
      initialSourceElapsed = elapsed;
      const ages = [source.btc_provider_age_ms,source.btc_receive_age_ms,source.market_age_ms];
      feedAlreadyExpired = ages.every(age => typeof age === "number" && Number.isFinite(age) && age >= 0) &&
        ages.some(age => age + elapsed > 5000);
    }
    const pin=this.#directionPin;
    const choice=pin?selectEntry(pin,source,this.now()):null;
    if(pin)requireProof(direct&&source.id===evaluationId&&this.accountOwnerUserId===pin.ownerId&&
      this.ledger.accountId===pin.accountId,"direction_requires_direct_owner");
    const side = choice?.side??(source.direction === "UP" ? "YES" : "NO");
    subtimings.mark("market_evidence");
    const readBook = () => this.exchange.market(source.market_ticker, side, {
      stage:"prepare",evaluationId,marketTicker:source.market_ticker,
      ...(direct?.environment==='LIVE_OBSERVATION'?{directSourceSha256:DirectEntrySource.validatedSourceDigest(source),directOldestMs:source.original_oldest_ms}:{}),
      evaluatedAtMs:new Date(source.evaluated_at).getTime(),
      btcProviderAgeMs:source.btc_provider_age_ms,btcReceiveAgeMs:source.btc_receive_age_ms,marketAgeMs:source.market_age_ms,
    });
    const invocationOpen=()=>invocationActive?.()??true;
    const readInitialBook=async()=>{
    try{return feedAlreadyExpired?null:this.batchFirstEntryProofs(source,evaluationId)
      ?await withFirstEntryReads(this.accountOwnerUserId!,this.ledger.accountId,readBook):await readBook();}
    catch(error){
      // Only this await is before transaction acquisition. The later
      // compatibility read and FINAL/dispatch must never mark this proof.
      const failureStage=getOwnedFeeFailureStage(error);
      const sourceSha256=direct&&failureStage?DirectEntrySource.validatedSourceDigest(source):undefined;
      if(invocationOpen()&&error!==null&&typeof error==="object"&&failureStage&&sourceSha256){
        const seen=ProductionExecutor.#seenFirstReadErrors;
        if(seen.has(error)){
          ProductionExecutor.#ambiguousFirstReadErrors.add(error);
          ProductionExecutor.#simulationFirstRead.delete(error);
          this.#liveFirstRead.delete(error);
        }else{
          seen.add(error);
          const receipt=Object.freeze({accountId:this.ledger.accountId,sourceId:evaluationId,
            crossingKey:source.crossing_key,sourceSha256,failureStage});
          // A LIVE diagnostic never escapes through the simulation accessor.
          if(this.exchange.mode==="SIMULATION")ProductionExecutor.#simulationFirstRead.set(error,receipt);
          else if(this.#firstReadWriter)this.#liveFirstRead.set(error,receipt);
        }
      }
      throw error;
    }
    };
    // Start the existing read in the outer worker context. The order transaction
    // may only consume a settled result; it is never blocked on this promise.
    const overlap=this.overlapInitialMarketRead&&direct?.environment==='LIVE_OBSERVATION'&&
      this.accountOwnerUserId!==null&&this.exchange.mode==='LIVE'&&!feedAlreadyExpired&&invocationActive!==undefined&&invocationOpen()&&
      /^KXBTC15M-[A-Z0-9-]+$/.test(source.market_ticker);
    let finished:{ok:true;book:MarketEvidence|null}|{ok:false;error:unknown}|undefined;
    const readPending=overlap?readInitialBook().then(
      book=>{finished={ok:true,book};}, error=>{finished={ok:false,error};}):null;
    let book:MarketEvidence|null=readPending?null:await readInitialBook();
    const collectReadyBook=()=>{if(!finished)return;
      if(!finished.ok)throw finished.error;
      book=finished.book;
      if(book)diagnostics.price=captureEntryPriceDiagnostics(source,book);};
    if(book)diagnostics.price=captureEntryPriceDiagnostics(source,book);
    subtimings.mark("transaction_acquire");
    const prepare = async () => {
      let handoff:PreparedPublicHandoff|null=null;
      const speculative=this.earlyDirectPublicMetadataPrefetch&&book&&!feedAlreadyExpired&&direct?.environment==='LIVE_OBSERVATION'&&
        this.finalPublicMetadata&&this.overlapFinalAccountSnapshot&&this.accountOwnerUserId&&this.authorizeFinalEntry
        ?{intentId:randomUUID(),invocation:Symbol("early-final-read-only"),source:Object.freeze({
          evaluationId,marketTicker:source.market_ticker,evaluatedAtMs:new Date(source.evaluated_at).getTime(),
          btcProviderAgeMs:source.btc_provider_age_ms,btcReceiveAgeMs:source.btc_receive_age_ms,marketAgeMs:source.market_age_ms})}:null;
      if(speculative)this.finalPublicMetadata?.start("FINAL_MARKET",speculative);
      let retained=false;
      try {
      const first=this.batchFirstEntryProofs(source,evaluationId);
      const duplicate:{rows?:Intent[]}={};
      const result=await this.ledger.transaction(async (tx, a) => {
      if(readPending)requireProof(invocationOpen(),"production_prepare_invocation_closed");
      subtimings.mark("duplicate_and_authority");
      const prior = duplicate.rows?{rows:duplicate.rows}:await observePrepareRead(diagnostics.prepareReads,'duplicate_lookup',()=>tx.query<Intent>(direct?"SELECT * FROM v13_production_intent WHERE account_id=$1 AND (direct_source_id=$2 OR crossing_key=$3)":"SELECT * FROM v13_production_intent WHERE account_id=$1 AND (evaluation_id=$2 OR crossing_key=$3)", [a.id, evaluationId, source.crossing_key]));
      if (prior.rows.length) {
        requireProof(!pending,"native_recross_slot_spent");
        if(source.class_refusal_of)requireProof(prior.rows.length===1&&prior.rows[0]!.direct_source_id===source.id,
          "class_fresh_cross_slot_spent");
        // On a duplicate, preserve a pending first-read failure/refresh and
        // release this transaction before waiting for the result. Never reserve twice.
        if(readPending){if(!finished)return null;collectReadyBook();}
        this.assertIntentSourceKind(prior.rows[0]!);return prior.rows[0]!.id;
      }
      await observePrepareRead(diagnostics.prepareReads,'authority_gate',()=>this.gate(tx,a,false,null,false,true,diagnostics.prepareReads,
        first?"first-entry":direct?.environment==="LIVE_OBSERVATION"));
      subtimings.mark("policy_and_window");
      const firstPolicy=first?await this.ledger.firstEntryPolicy(tx,a):null;
      const p=firstPolicy?firstPolicy.p:await this.ledger.policy(tx,a);
      rejectUnapprovedFlex(p.entryLimitSource);
      requireProof(pin ? p.championDirectionMode===pin.mode&&p.championDirectionRevision===pin.directionRevision&&p.policyHash===pin.policyHash&&
        p.entryLimitSource===CLASS_IOC_V2 : p.championDirectionMode==null&&p.championDirectionRevision==null,"direction_policy_changed");
      // Only the persisted owner-scoped policy, validated under this same
      // account/policy lock, may remove the routine exit reserve.
      let holdPolicyHash:string|undefined;
      if(a.owner_held_policy!=null){
        if(!first)await this.ledger.verifyOwnerHeldPolicy(a,tx);
        requireProof(typeof p.policyHash==="string","production_hold_policy_hash_missing");
        holdPolicyHash=p.policyHash;
      }
      if(direct&&direct.environment==='LIVE_OBSERVATION'&&this.accountOwnerUserId&&this.exchange.mode==='LIVE'){
        const sha=process.env.RAILWAY_GIT_COMMIT_SHA??'';
        if(firstPolicy?.selection){
          const selected=verifiedBotChoice(firstPolicy.selection,this.accountOwnerUserId,p.policyHash!,sha);
          requireProof(selected===direct.strategyId,"bot_selection_changed_before_order");
        }else await assertOwnedBotAtOrder(tx,this.accountOwnerUserId,a.id,p.policyHash!,sha,direct.strategyId);
      }
      const sourcePolicy = source.entry_policy_version ?? V13_LEGACY_ENTRY_POLICY;
      requireProof(
        (sourcePolicy === V13_ENTRY_POLICY_VERSION || sourcePolicy === V13_LEGACY_ENTRY_POLICY) &&
        sourcePolicy === (p.entryPolicyVersion ?? V13_LEGACY_ENTRY_POLICY),
        "production_entry_policy_revision_not_approved",
      );
      if (sourcePolicy === V13_ENTRY_POLICY_VERSION) {
        requireProof(source.crossing_consumed &&
          source.crossing_key === (pending?nativeKey(source.market_ticker):`${source.market_ticker}:first`),
          "production_entry_policy_claim_not_proven");
        if(!direct)await this.assertEntryPolicyWindow(tx, source);
      }
      subtimings.mark("source_pin_and_classification");
      const sourceAge = this.now() - new Date(source.evaluated_at).getTime();
      const admission=this.startTiming("evaluation_age_admission",{evaluationId});
      const sourceCurrent=sourceAge >= 0 && sourceAge <= p.maxQuoteAgeMs;
      admission(sourceCurrent?"eligible":"rejected",{sourceAgeMs:sourceAge,
        ...(sourceCurrent?{}:{error:"production_evaluation_stale"})});
      requireProof(sourceCurrent, "production_evaluation_stale");
      const pinnedSource = direct?(pending?direct.pendingNative(evaluationId,this.now()):await direct.readExact(tx,evaluationId,this.now(),undefined,first)):(await tx.query("SELECT * FROM forward_test_evaluations WHERE id=$1 FOR SHARE", [evaluationId])).rows[0];
      // Preserve prior-intent replay and all authority/policy/window checks above.
      // An expired observation cannot become eligible after a wall-clock rollback.
      // Provider-error precedence is intentionally omitted on this stale-only path.
      requireProof(canonical(pinnedSource) === canonical(source) &&
        ["btc_provider_age_ms", "btc_receive_age_ms", "market_age_ms"].every(k =>
          typeof source[k] === "number" && Number.isFinite(source[k]) && source[k] >= 0 &&
          source[k] + sourceAge <= p.maxQuoteAgeMs &&
          (!feedAlreadyExpired || source[k] + initialSourceElapsed! <= p.maxQuoteAgeMs)), "production_source_feed_stale_or_changed");
      // Wider legacy policies may still admit this observation. Release locks
      // before real provider reads, then repeat all authoritative checks below.
      if(book === null&&readPending)collectReadyBook();
      if(book === null) return null;
      const classified = assertChampionSourceReference(source);
      requireProof(classified.signal === source.signal && classified.direction === source.direction &&
        classified.qualifyingTrigger && (classified.freshCross || (direct && source.bot_strategy_id===WARREN_BOT)) &&
        Math.abs(source.signed_buffer - (source.btc_price - source.target)) < 0.00001,
      "production_source_classification_mismatch");
      assertChampionSourceReference(source);
      this.assertLiveSourceQuote(source);
      subtimings.mark("exposure_and_stake");
      // Preserve original fail-closed capacity read precedence before owner
      // policy decisions, especially the freshness/replay recovery boundary.
      const dayStart=new Date(new Date(this.now()).toISOString().slice(0,10));
      const recrossReads=!!pending&&p.entryLimitSource===CLASS_IOC_V2&&this.batchNativeReads(source,evaluationId);
      const locked=(first||recrossReads)&&this.accountOwnerUserId
        ?await readFirstEntryCapacity((sql,params)=>tx.query(sql,params),a.id,dayStart,this.accountOwnerUserId):null;
      const b=locked?locked.capacity:await readPrepareEntryCapacity((sql,params)=>tx.query(sql,params),a.id,dayStart);
      const stake=locked?this.checkedStake(locked.stake):await this.readConfiguredStake(tx);
      let flexShadow:string|undefined;
      if(flexShadowRequested()){
        requireProof(this.independentSimulationBound&&this.accountOwnerUserId&&a.owner_user_id===this.accountOwnerUserId&&
          !source.bot_strategy_id&&!pending,"flex_shadow_requires_champion_simulation");
        flexShadow=await readFlexShadowEntry(tx,"PREPARE",a.id,this.accountOwnerUserId,stake);
      }else if(this.independentSimulationBound&&this.accountOwnerUserId)await refuseUnpinnedShadow(tx,a.id);
      const noLossCap=this.isNoLossCapStake(stake,p);
      // The selected stake itself must be funded BEFORE selecting any entry,
      // even if allocation=1% and an isolated single contract looks cheap.
      // Do not silently shrink the owner's saved $50 stake to $0.77 after a
      // near-total loss. The owner can explicitly reduce their stake or fund.
      requireProof(selectedAllInCashBudgetFunded({
        presetId:stake.presetId,
        selectedBudgetCents:stake.capitalCents,
        cashMicros:money(a.cash_micros),
        otherReservedMicros:money(a.reserved_micros),
      }),"production_selected_stake_budget_unfunded");
      // Prior realized losses remain in history but do not deplete the
      // opt-in risk capital ceiling. Exchange cash, exposure and reservations
      // are unchanged and still cap actual orders.
      const capital = BigInt(p.capitalLimitCents) * 10_000n - money(b.basis) - money(a.reserved_micros) -
        (noLossCap?0n:money(b.total_loss));
      requireProof(capital >= 0n, "production_capital_exhausted");
      requireProof(stake.cents <= p.maxEntryStakeCents, "configured_stake_above_approved_maximum");
      // The recross must independently qualify under the same run and class.
      // A batched native read never selects the first-only financial branch.
      const classEntry=p.entryLimitSource===CLASS_IOC_V2;
      let executionCeiling:ClassExecutionCeiling|undefined;
      if(classEntry){
        requireProof(((first&&!pending&&this.batchFirstEntryProofs(source,evaluationId))||
          (!first&&pending===source&&this.classRecross(source,evaluationId)))&&source.fresh_cross===true&&
          holdPolicyHash===p.policyHash&&!!holdPolicyHash&&book.fee.cashRisk?.version===DIRECT_ENTRY_CASH_RISK_VERSION&&
          !!this.accountOwnerUserId&&a.owner_user_id===this.accountOwnerUserId,
          "direct_class_release_unproven");
        const terms=bindClassCeiling(p,a.id,a.owner_user_id,source,book.fee.cashRisk);
        requireProof(terms,"direct_class_authority_unproven");
        executionCeiling=terms;
      }
      if(source.class_refusal_of)requireProof(first&&!pending&&direct&&executionCeiling&&invocationActive?.()&&
        direct.validClassContinuation(source as DirectEvaluation,executionCeiling),"class_fresh_cross_authority_changed");
      if(pin){
        requireProof(choice&&executionCeiling&&holdPolicyHash&&stake.presetId,"direction_terms_missing");
        const live=await this.#readDirection!(tx);
        requireProof(invocationOpen()&&live.stakeRevision===stake.revision&&live.stakeCents===stake.cents&&
          live.presetId===stake.presetId&&live.holdPolicyHash===holdPolicyHash,"direction_stake_changed");
        assertSelectedBook(pin,{...live,policy:p,terms:executionCeiling},source,choice,book,this.now());
      }
      const preflightInput = {
        ...(executionCeiling?{sealQualifiedCeiling:true,executionCeiling}:{}),
        policy: p, strategyParameterSetId: source.strategy_parameter_set_id, strategyParameterHash: source.strategy_parameter_hash,
        // The original reference remains the classifier evidence. The cash model needs the purchased side.
        signal: source.signal, direction: choice?.executionDirection??source.direction, referenceOffer: source.entry_offer,
        bestAskDollars: book.bestAskDollars, askLevels: book.asks,
        quoteAgeMs: this.now() - book.observedAtMs, nowMs: this.now(), feeEvidence: book.fee,
        availableCashCents: cents(money(a.cash_micros) - money(a.reserved_micros)),
        capitalRemainingCents: cents(capital), openPositions: Number(b.open),
        realizedDailyLossCents: Math.ceil(Number(money(b.daily_loss)) / 10_000),
        realizedTotalLossCents: Math.ceil(Number(money(b.total_loss)) / 10_000),
        noLossCap,
        configuredStakeCents: stake.cents, requireCashRisk:this.exchange.mode==="LIVE",holdPolicyHash,
        retainQualifiedReference:direct?.environment==='LIVE_OBSERVATION'&&this.exchange.mode==='LIVE',
      };
      const pf=preflightV13LiveMoneyEntry(preflightInput);
      diagnostics.sizing=captureEntrySizingDiagnostics(preflightInput,pf);
      // No direction successor may reserve, claim, write a refusal or send during this review.
      requireProof(!pin,"direction_orders_disabled");
      // Telemetry only, after a definitive refusal. No extra book or authority read.
      if(executionCeiling&&!pf.ok&&pf.reason==='live_money_best_ask_above_signal_ceiling')
        diagnostics.price=captureEntryPriceDiagnostics(source,book,executionCeiling);
      if(classEntry&&first&&!pending&&executionCeiling&&direct?.classRefusalPermitted()&&
         !pf.ok&&pf.reason==='live_money_best_ask_above_signal_ceiling'&&invocationActive?.()&&
         source.brti&&isCurrentDecisionBrti(source.brti)&&validEntryCashRisk(book.fee)&&
         book.fee.cashRisk.marketTicker===source.market_ticker&&book.fee.cashRisk.side===side&&
         book.fee.cashRisk.policyHash===p.policyHash&&money(a.reserved_micros)===0n&&
         Number(b.open)===0&&money(b.basis)===0n&&capital>=BigInt(stake.cents)*10000n&&stake.cents===championBudget(executionCeiling)){
        const ask=refusedAskMicros(book,executionCeiling,p,this.now());
        if(ask!==null){
          // Nothing has been reserved or submitted. Speculative public metadata
          // is discarded by finally. Install the pointer only after COMMIT.
          const committed=await direct.recordClassRefusal(tx,source as DirectEvaluation,executionCeiling,ask);
          requireProof(invocationActive()&&isCurrentDecisionBrti(source.brti),"class_price_refusal_stopped");
          return {priceRefusalRecorded:true as const,committed};
        }
      }
      if(!classEntry&&!pf.ok&&pf.reason==='live_money_best_ask_above_signal_ceiling'&&direct&&!pending&&direct.priceRetryPermitted()){
        // This branch is BEFORE UUID creation, position/intent INSERT or reserve
        // mutation. Commit only an immutable no-order receipt; never send or
        // retry transport here. A later capture needs a genuinely fresh cross.
        const recorded=await direct.recordPriceRefusal(tx,source as DirectEvaluation,p.policyHash!,book.bestAskDollars);
        if(recorded)return {priceRefusalRecorded:true as const};
      }
      requireProof(pf.ok, pf.ok ? "" : pf.reason);
      if(pf.cashRisk)requireProof(book.fee.cashRisk&&book.fee.cashRisk.marketTicker===source.market_ticker&&book.fee.cashRisk.side===side&&
        book.fee.cashRisk.policyHash===p.policyHash,"production_cash_risk_identity_invalid");
      if(pending){
        requireProof(this.#nativeZero&&direct&&this.authorizeFinalEntry&&invocationActive?.()&&
          holdPolicyHash===p.policyHash&&
          (executionCeiling?.approvedCashCents===undefined
            ? p.capitalLimitCents===4500&&stake.cents===1500
            : stake.presetId===CASH_ALL_IN_NO_LOSS_CAP_PRESET_ID&&p.capitalLimitCents===stake.cents)&&
          p.maxEntryAllInCents===stake.cents&&
          p.maxEntryStakeCents===stake.cents&&stake.cents===championBudget(executionCeiling)&&pf.plannedAllInCents<=stake.cents&&
          pf.cashRisk?.holdPolicyHash===p.policyHash&&pf.cashRisk?.reservedExitFeeCents===0,
          "native_recross_risk_or_activation_changed");
        await this.#nativeZero.assertLocked(tx,a,pending,p.policyHash!,this.now(),undefined,executionCeiling);
        await direct.registerNative(tx,pending,this.now());
        requireProof(invocationActive?.(),"native_recross_worker_stopped");
      }
      const id = speculative?.intentId??randomUUID(), clientOrderId = `v13p-${id}`;
      const request: Request = { market: source.market_ticker, side, action: "BUY", contracts: pf.plan.contracts,
        limitMicros: Math.round(pf.plan.limitPrice * 1_000_000), timeInForce: "IOC", reduceOnly: false, clientOrderId };
      const preparedBook=pf.selectedFeeEvidence?{...book,fee:pf.selectedFeeEvidence}:book;
      // The V1 request and reserve are unchanged. V2 remains a sealed, non-authoritative assessment.
      const warrenV2Assessment=direct?.environment==='LIVE_OBSERVATION'&&source.bot_strategy_id===WARREN_BOT
        &&DirectEntrySource.validatedSourceDigest(source)
        ?assessWarrenV2Entry(source as DirectEvaluation,preflightInput,pf,preparedBook):undefined;
      const decision = {
        source, book:preparedBook, preflight: pf, policy: p, identity: identity(a),
        ...(choice?{directionChoice:choice}:{}),
        ...(flexShadow?{flexShadow}:{}),
        ...(executionCeiling?{executionCeiling}:{}),
        ...(warrenV2Assessment?{warrenV2Assessment}:{}),
        configuredStakeCents: stake.cents, stakeRevision: stake.revision,
        riskPresetId:stake.presetId,noLossCap,
      };
      const cap = digest({ id, request, decision, policyHash: pf.policyHash, fee: pf.feeEvidenceFingerprint });
      const reservation = BigInt(pf.plannedAllInCents) * 10_000n;
      a.reserved_micros = String(money(a.reserved_micros) + reservation);
      subtimings.mark("reservation_and_conservation");
      // Fixed server-side column choice. Existing paper-linked records remain intact.
      await tx.query(`INSERT INTO v13_production_intent(id,account_id,${direct?"direct_source_id":"evaluation_id"},crossing_key,kind,market,side,
        request,decision,policy_hash,fee_fingerprint,capability_digest,client_order_id,reserved_micros,exit_fee_micros)
        VALUES($1,$2,$3,$4,'ENTRY',$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [id, a.id, evaluationId, source.crossing_key, request.market, side, JSON.stringify(request), JSON.stringify(decision),
        pf.policyHash, pf.feeEvidenceFingerprint, cap, clientOrderId, String(reservation), String(BigInt(pf.cashRisk?.reservedExitFeeCents??book.fee.reservedExitFeeCents) * 10_000n)]);
      await tx.query("INSERT INTO v13_production_position(id,account_id,market,side) VALUES($1,$2,$3,$4)", [id, a.id, request.market, side]);
      this.fault("after_reservation");
      if(first&&classEntry&&executionCeiling&&!pending){
        await this.ledger.persistFirstClassEntry(tx,a);
      }else{
        await this.ledger.persist(tx, a);
        await this.ledger.assertConservation(tx, a);
      }
      if(direct&&this.finalPublicMetadata&&this.overlapFinalAccountSnapshot&&this.exchange.mode==="LIVE"&&this.accountOwnerUserId&&this.authorizeFinalEntry){
        handoff={id,first,...(recrossReads?{recrossReads:true}:{}),...(first&&classEntry?{classPolicy:pf.policyHash}:{}),invocation:speculative?.invocation,capability:cap,policyHash:pf.policyHash,source:Object.freeze({evaluationId,marketTicker:request.market,
          evaluatedAtMs:new Date(source.evaluated_at).getTime(),btcProviderAgeMs:source.btc_provider_age_ms,
          btcReceiveAgeMs:source.btc_receive_age_ms,marketAgeMs:source.market_age_ms})};
      }
      return id;
      },{prepareReads:diagnostics.prepareReads,initialIntent:first?{
        id:evaluationId,crossing:source.crossing_key,receive:rows=>{duplicate.rows=rows;}}:undefined});
      if(result&&typeof result==="object"&&"committed" in result&&typeof result.committed==="function")
        result.committed();
      if(handoff){
        const old=this.#preparedPublic;
        if(old?.invocation)this.finalPublicMetadata?.finish(old.id,old.invocation);
        this.#preparedPublic=handoff;
        retained=true;
      }
      return result;
      } finally {
        if(speculative&&!retained)this.finalPublicMetadata?.finish(speculative.intentId,speculative.invocation);
      }
    };
    try {
    const prepared = await prepare();
    if(prepared !== null){
      if(typeof prepared!=="string")throw Error("live_money_best_ask_above_signal_ceiling");
      return prepared;
    }
    subtimings.mark("market_evidence");
    if(readPending){await readPending;collectReadyBook();}
    else book = await readBook();
    if(book)diagnostics.price = captureEntryPriceDiagnostics(source,book);
    subtimings.mark("transaction_acquire");
    if(readPending)requireProof(invocationOpen(),"production_prepare_invocation_closed");
    const retried = await prepare();
    requireProof(retried !== null, "production_source_feed_stale_or_changed");
    if(typeof retried!=="string")throw Error("live_money_best_ask_above_signal_ceiling");
    return retried;
    } finally {
      // No detached fee/market work after refusals; all order locks are released.
      if(readPending)await readPending;
    }
  }

  async prepareExit(parentId: string, minimumExitPrice: number, directHeldId?:string,
      options?:Readonly<{refreshHeldBeforeIntent:true;deadline?:ProtectivePreparationDeadline}>): Promise<string> {
    return (await this.prepareExitWithCommittedRequest(parentId,minimumExitPrice,directHeldId,options)).id;
  }

  // The ledger transaction resolves only after COMMIT. The immutable request
  // returned here is the exact request written by that transaction, not an
  // authority token. The signed dispatcher still locks and verifies the row.
  async prepareExitWithCommittedRequest(parentId: string, minimumExitPrice: number, directHeldId?:string,
      options?:Readonly<{refreshHeldBeforeIntent:true;deadline?:ProtectivePreparationDeadline}>): Promise<Readonly<{id:string;request:Readonly<Request>;sealFreshness?:ProtectiveSealFreshness}>> {
    const direct=this.#directSource;
    requireProof((direct!==null)=== (directHeldId!==undefined),"direct_held_intent_source_mismatch");
    if(direct)this.assertDirectBinding(direct);
    const deadline=options?.deadline;
    deadline?.check();
    const lookup=deadline?boundedProtectiveFeeReadDatabase(deadline,this.ledger.pool):this.ledger.pool;
    const parent = (await lookup.query(`SELECT i.*, (to_jsonb(a)->>'owner_held_policy') IS NOT NULL AS hold_exit
      FROM v13_production_intent i JOIN v13_production_account a ON a.id=i.account_id
      WHERE i.id=$1 AND i.account_id=$2`, [parentId,this.ledger.accountId])).rows[0] as (Intent & {hold_exit:boolean})|undefined;
    requireProof(parent?.kind === "ENTRY", "production_exit_parent_missing");
    requireProof(!parent.hold_exit, "owner_hold_to_settlement");
    if(options?.refreshHeldBeforeIntent)
      requireProof(direct&&direct.environment==="LIVE_OBSERVATION"&&this.exchange.mode==="LIVE"&&directHeldId,
        "direct_held_intent_source_mismatch");
    let book:MarketEvidence;
    let intentHeldId=directHeldId;
    if(options?.refreshHeldBeforeIntent){
      requireProof(direct,"direct_held_intent_source_mismatch");
      // Complete signed account reconciliation first, then obtain the exact
      // SELL price and fees. Sample the held thesis only after that provider
      // wait; its immutable evidence must remain fresh through the wire.
      // The independently timestamped SELL quote and fee keep their own,
      // unchanged checks below. No existing held receipt is refreshed.
      await this.reconcile();
      deadline?.check();
      const [market]=await Promise.allSettled([
        this.exchange.market(parent.market, parent.side, undefined, "EXIT"),
      ]);
      if(market.status==="rejected"&&market.reason instanceof ProtectivePreparationInterrupted)throw market.reason;
      deadline?.check();
      const captureDb=deadline?boundedProtectiveHeldObservationDatabase(deadline,this.ledger.pool) as never:this.ledger.pool;
      const [held]=await Promise.allSettled([
        direct.captureHeld(captureDb,parentId,deadline?.signal),
      ]);
      deadline?.check();
      // An independently verified no-longer-qualifying held signal is a
      // temporary hold even if the overlapping, now-unneeded bid read failed.
      if(held.status==="fulfilled"&&!held.value)throw new FreshHeldExitNoLongerQualifies();
      if(market.status==="rejected")throw market.reason;
      if(held.status==="rejected")throw held.reason;
      if(!held.value)throw new FreshHeldExitNoLongerQualifies();
      requireProof(held.value!==directHeldId,"direct_held_refresh_id_reused");
      book=market.value;
      intentHeldId=held.value;
    }else book=await this.exchange.market(parent.market, parent.side, undefined, "EXIT");
    deadline?.check();
    return this.ledger.transaction(async (tx, a) => {
      deadline?.check();
      requireProof(a.owner_held_policy == null, "owner_hold_to_settlement");
      await this.gate(tx, a, true);
      const p = await this.ledger.policy(tx, a);
      requireProof(a.minimum_exit_micros === Math.round(minimumExitPrice * 1_000_000), "production_exit_floor_not_approved");
      requireProof(parent.terminal, "production_entry_not_terminal");
      // Keep the hot no-child path unchanged. Only an actual singleton
      // pending child needs the more expensive locked custody inspection.
      const active=await tx.query("SELECT id FROM v13_production_intent WHERE parent_id=$1 AND state NOT IN ('TERMINAL','BLOCKED')",[parentId]);
      if(direct?.environment==="LIVE_OBSERVATION"&&active.rows.length===1){
        const verified=await tx.query<Intent&{marker_exists:boolean}>(
          "SELECT i.*,EXISTS(SELECT 1 FROM private.strata_emergency_exit_reservations r WHERE r.client_order_id=i.client_order_id) AS marker_exists "+
          "FROM v13_production_intent i WHERE i.id=$1 AND i.parent_id=$2 AND i.account_id=$3 FOR SHARE OF i",
          [active.rows[0].id,parentId,a.id]);
        if(verified.rows.length===1&&isLockedExactPreparedExit(verified.rows[0]!,{accountId:a.id,parentId,market:parent.market,side:parent.side}))
          throw new ExactPreparedExitPending();
      }
      requireProof(active.rows.length===0,"production_exit_already_pending");
      const pos = (await tx.query("SELECT * FROM v13_production_position WHERE id=$1 FOR UPDATE", [parentId])).rows[0];
      requireProof(pos && money(pos.quantity_hundredths) > 0n, "production_exit_not_owned");
      const source = direct?await direct.readHeldExact(tx,intentHeldId!,parentId,this.now()):(await tx.query(`SELECT * FROM forward_test_evaluations WHERE evaluation_source='paper'
        AND market_ticker=$1 ORDER BY evaluated_at DESC,id DESC LIMIT 1 FOR SHARE`, [parent.market])).rows[0];
      const age = source ? this.now() - new Date(source.evaluated_at).getTime() : Infinity;
      requireProof(source && source.strategy_parameter_set_id === V13_CHAMPION_PARAMETER_SET.id &&
        source.strategy_parameter_hash === V13_CHAMPION_PARAMETER_HASH &&
        source.feed_freshness === "current" && age >= 0 && age <= p.maxQuoteAgeMs &&
        ["btc_provider_age_ms", "btc_receive_age_ms", "market_age_ms"].every(k =>
          typeof source[k] === "number" && Number.isFinite(source[k]) && source[k] >= 0 &&
          source[k] + age <= p.maxQuoteAgeMs) &&
        Math.abs(source.signed_buffer - (source.btc_price - source.target)) < 0.00001,
      "production_exit_feed_unproven");
      const ownedDecision = evaluateV13Strategy({ marketTicker: pos.market, btcPrice: source.btc_price,
        target: source.target, previousBuffer: null, velocity: source.velocity,
        upOffer: source.up_offer, downOffer: source.down_offer, freshness: "current",
        position: { status: "open", direction: pos.side === "YES" ? "up" : "down" } });
      requireProof(ownedDecision.signal === "EXIT" && ownedDecision.positionExitReason, "production_owned_exit_not_eligible");
      const qty = money(pos.quantity_hundredths);
      // Exact hundredths protect partial fills without increasing entry sizing.
      const plan = planFractionalIocExit({ ownedHundredths:qty.toString(),bestBidDollars:book.bestBidDollars,
        bidLevels:book.bids,minimumExitMicros:Math.round(minimumExitPrice*1_000_000) });
      requireProof(plan.ok, plan.ok ? "" : plan.reason);
      requireProof(this.now() - book.observedAtMs >= 0 && this.now() - book.observedAtMs <= p.maxQuoteAgeMs &&
        this.now() - book.fee.verifiedAtMs >= 0 && this.now() - book.fee.verifiedAtMs <= p.maxFeeEvidenceAgeMs &&
        book.fee.policyVersion === p.feePolicyVersion && book.fee.formulaVersion === p.feeFormulaVersion &&
        book.fee.sourceUrl === p.feeSourceUrl && book.fee.fingerprint.length >= 16 &&
        Number.isSafeInteger(book.fee.reservedExitFeeCents) && book.fee.reservedExitFeeCents >= 0 &&
        conservativeExitFeeMicros(book.fee,plan.plan.plannedHundredths) <= money(parent.reserved_micros), "production_exit_fee_or_quote_unproven");
      const id = randomUUID();
      const request: Request = { market: parent.market, side: parent.side, action: "SELL",
        quantityVersion:EXIT_QUANTITY_VERSION,quantityHundredths:plan.plan.plannedHundredths,limitMicros:plan.plan.limitMicros,
        timeInForce: "IOC", reduceOnly: true, clientOrderId: `v13p-${id}` };
      const decision = { book, plan: plan.plan, minimumExitPrice, policy: p, identity: identity(a), parentId,
        ownedEvaluation: { position: pos, source, ...(direct?{sourceDirectHeldId:source.id}:{sourcePaperEvaluationId:source.id}), decision: ownedDecision } };
      // Once this INSERT is entered, no cancellation hook or new check
      // touches the financial transaction or a possible COMMIT ambiguity.
      deadline?.check();
      await tx.query(`INSERT INTO v13_production_intent(id,account_id,parent_id,kind,market,side,request,decision,
        policy_hash,fee_fingerprint,capability_digest,client_order_id,reserved_micros,exit_fee_micros)
        VALUES($1,$2,$3,'EXIT',$4,$5,$6,$7,$8,$9,$10,$11,0,0)`,
      [id, a.id, parentId, parent.market, parent.side, JSON.stringify(request), JSON.stringify(decision),
        p.policyHash, book.fee.fingerprint, digest({ id, request, decision, policyHash: p.policyHash, fee: book.fee.fingerprint }), request.clientOrderId]);
      await this.ledger.persist(tx, a);
      return Object.freeze({id, request:Object.freeze(request), ...(direct?{
        sealFreshness:Object.freeze({originalOldestMs:source.original_oldest_ms,marketCloseMs:source.market_close_ms,
          maxQuoteAgeMs:p.maxQuoteAgeMs}),
      }:{})});
    },deadline?{lockTimeoutMs:deadline.remaining()}:undefined);
  }

  dispatch(id: string): Promise<void> {
    // A nested dispatch must not contribute pre-submit authorization to its parent.
    // Scope exit is synchronous and returns the exact existing promise.
    return withoutFeeAuthorityTiming(()=>{
    if(!this.finalPublicMetadata)return this.dispatchWithPhases(id);
    const prepared=this.#preparedPublic?.id===id?this.#preparedPublic:null;
    const invocation=prepared?.invocation??Symbol("dispatch-metadata");
    if(prepared)this.#preparedPublic=null;
    const operation=()=>{
      if(prepared)this.finalPublicMetadata?.start("FINAL_MARKET",{intentId:id,invocation,source:prepared.source,policyHash:prepared.policyHash});
      const execute=()=>this.dispatchWithPhases(id,invocation,prepared);
      return (prepared?.first||prepared?.recrossReads)&&this.accountOwnerUserId
        ?withFirstEntryReads(this.accountOwnerUserId,this.ledger.accountId,execute,prepared.classPolicy):execute();
    };
    return (this.finalPublicMetadata.dispatch?this.finalPublicMetadata.dispatch(id,invocation,operation):operation()).finally(()=>this.finalPublicMetadata?.finish(id,invocation));
    });
  }
  /** This schedules reads only. Selection and all financial proofs still run.
   * Explicitly exclude Warren, price recovery, native recross and exits. */
  private batchFirstEntryProofs(source:Partial<DirectEvaluation>|undefined,id:string|null):boolean {
    const sha=process.env.RAILWAY_GIT_COMMIT_SHA;
    return this.exchange.mode==="LIVE"&&this.#directSource?.environment==="LIVE_OBSERVATION"&&
      !!this.#nativeZero&&!!this.accountOwnerUserId&&!!this.authorizeFinalEntry&&!!id&&
      !!sha&&process.env.STRATA_DIRECT_FIRST_READ_BATCH_SHA===sha&&directRunPinned(sha)&&
      source?.id===id&&source.account_id===this.ledger.accountId&&source.owner_user_id===this.accountOwnerUserId&&
      source.worker_pin?.releaseSha===sha&&source.evaluation_source==="direct_live_v1"&&
      !!source.brti&&!source.native_zero&&!source.price_retry_of&&source.bot_strategy_id===undefined&&
      source.crossing_key===source.market_ticker+":first";
  }
  // Classification only. Reconciliation deliberately suspends technical
  // entry permission while the signed snapshot is loading. assertLocked
  // independently requires active admission at PREPARE, CLAIM and after the
  // final authorization, and assertClock repeats it after the fee checks.
  private classRecross(s:Partial<DirectEvaluation>,id:string|null) {
    const sha=process.env.RAILWAY_GIT_COMMIT_SHA;
    return !!sha&&!!id&&this.exchange.mode==="LIVE"&&this.#directSource?.environment==="LIVE_OBSERVATION"&&
      !!this.#nativeZero&&nativeRecrossSelected(sha)&&!!this.authorizeFinalEntry&&directRunPinned(sha)&&
      !!this.accountOwnerUserId&&s.owner_user_id===this.accountOwnerUserId&&s.account_id===this.ledger.accountId&&
      s.id===id&&s.worker_pin?.releaseSha===sha&&s.evaluation_source==="direct_live_v1"&&s.fresh_cross===true&&
      !!s.brti&&!s.price_retry_of&&s.bot_strategy_id===undefined&&!!s.market_ticker&&
      s.native_zero?.kind==="NATIVE_BRTI_ZERO_V1"&&s.crossing_key===nativeKey(s.market_ticker);
  }
  // Reuse bounded, transaction-local reads only after locked class-policy
  // admission. Never mark a native intent as a first entry. No prior proof,
  // clock or permission is reused, and all three native locks still run.
  private batchNativeReads(source:Partial<DirectEvaluation>,id:string|null):boolean {
    const sha=process.env.RAILWAY_GIT_COMMIT_SHA;
    return !!sha && process.env.STRATA_CHAMPION_RECROSS_READ_BATCH_ENABLED==="true" &&
      process.env.STRATA_DIRECT_FIRST_READ_BATCH_SHA===sha &&
      process.env.STRATA_DIRECT_CHAMPION_IOC_V2_SHA===sha && !source.class_refusal_of &&
      this.classRecross(source,id);
  }
  private nativeReadHandoff(i:Intent,p?:PreparedPublicHandoff|null):boolean {
    if(!p?.recrossReads)return false;
    const source=i.decision.source as DirectEvaluation;
    requireProof(!p.first&&i.kind==="ENTRY"&&p.id===i.id&&p.policyHash===i.policy_hash&&
      p.capability===i.capability_digest&&i.decision.executionCeiling&&source?.native_zero&&
      this.batchNativeReads(source,i.direct_source_id??null),"native_recross_read_binding_changed");
    return true;
  }
  private batchIntent(i:Intent):boolean {
    return i.kind==="ENTRY"&&this.batchFirstEntryProofs(i.decision?.source as Partial<DirectEvaluation>,i.direct_source_id??null);
  }
  private async dispatchWithPhases(id:string,invocation?:symbol,prepared?:PreparedPublicHandoff|null):Promise<void> {
    // Precommit dispatch identity BEFORE any network side effect. A crash in
    // the gap is indistinguishable from an uncertain POST, so NEVER replay it.
    const claim:{rows?:Intent[]}={};
    const claimed = await this.ledger.transaction(async (tx, a) => {
      const i = (claim.rows??(await tx.query<Intent>("SELECT * FROM v13_production_intent WHERE id=$1 AND account_id=$2 FOR UPDATE", [id, a.id])).rows)[0];
      requireProof(i, "production_intent_missing");
      // Rehearsal V2 intents never acquire a dispatch claim, even PREPARED.
      // The independent database shape also makes every wire state invalid.
      if ((i as Intent&{recross_v2_source_id?:string|null}).recross_v2_source_id!=null) return false;
      if (i.state !== "PREPARED") return false;
      if(i.kind==="ENTRY")requireProof(!this.#directionPin&&!("directionChoice" in i.decision)&&
        (i.decision.policy as V13ApprovedLiveMoneyPolicy|undefined)?.championDirectionMode==null&&
        (i.decision.policy as V13ApprovedLiveMoneyPolicy|undefined)?.championDirectionRevision==null,
        "direction_orders_disabled");
      if(i.kind==="ENTRY"&&("flexShadow" in i.decision||flexShadowRequested()))
        requireProof(this.independentSimulationBound&&flexShadowRequested()&&typeof i.decision.flexShadow==="string",
          "flex_shadow_dispatch_unavailable");
      requireProof(i.kind !== "EXIT" || a.owner_held_policy == null, "owner_hold_to_settlement");
      requireProof(!(this.#directSource&&this.exchange.mode==="LIVE"&&i.kind==="EXIT"),"direct_live_exit_requires_signed_protective_dispatch");
      this.assertIntentSourceKind(i);
      if(i.kind==="ENTRY")this.assertEntrySourceAvailable();
      if(prepared){
        const locked=this.phaseContext(i,invocation);
        requireProof(i.kind==="ENTRY"&&locked&&i.policy_hash===prepared.policyHash&&i.capability_digest===prepared.capability&&
          canonical(locked.source)===canonical(prepared.source),"production_prepared_public_source_changed");
      }else if(i.kind==="ENTRY"&&this.finalPublicMetadata){const context=this.phaseContext(i,invocation);if(context)this.finalPublicMetadata.start("FINAL_MARKET",context);}
      const groupNative=this.nativeReadHandoff(i,prepared);
      await this.gate(tx,a,i.kind==="EXIT",null,false,true,undefined,(this.batchIntent(i)||groupNative)?"first-entry":false);
      const staged=i.kind==="ENTRY" ? i.decision.source as DirectEvaluation : undefined;
      if(staged?.native_zero){
        requireProof(this.#nativeZero&&this.#directSource&&i.direct_source_id&&this.authorizeFinalEntry&&
          canonical(await this.#directSource.readExact(tx,i.direct_source_id,this.now(),undefined,groupNative))===canonical(staged),
          "native_recross_dispatch_custody");
        await this.#nativeZero.assertLocked(tx,a,staged,i.policy_hash,this.now(),
          {id:i.id,reserved:i.reserved_micros,state:"PREPARED"},i.decision.executionCeiling as ClassExecutionCeiling|undefined);
      }
      if(prepared?.first&&prepared.classPolicy&&prepared.classPolicy===i.policy_hash&&
        i.decision.executionCeiling&&this.batchIntent(i)&&!staged?.native_zero){
        await this.ledger.persistFirstClassEntry(tx,a,{id,at:new Date(this.now())});
      }else{
        await tx.query("UPDATE v13_production_intent SET state='DISPATCHED',dispatch_at=$2 WHERE id=$1", [id, new Date(this.now())]);
        await this.ledger.persist(tx, a);
      }
      return true;
    },(prepared?.first||prepared?.recrossReads)?{initialIntent:{id,receive:rows=>{claim.rows=rows;}}}:undefined);
    if (!claimed) {
      this.startTiming("dispatch",{intentId:id})("noop_not_prepared");
      return;
    }
    this.fault("after_dispatch_commit");
    const dispatchTiming=this.startTiming("dispatch",{intentId:id});
    let preFinalOriginalSourceAgeMs:number|undefined;
    const feeAuthorityTiming={capture:null as FeeAuthorityTimingCapture|null};
    let invoked = false;
    let finalComparison:FinalComparisonDiagnostics|undefined;
    let finalBlockGate:EntryRefusalAuditCode|undefined;
    const auditGate=(accepted:boolean,failed:EntryRefusalAuditCode):boolean=>{
      if(!accepted)finalBlockGate=failed;
      return accepted;
    };
    let wireEvidenceTiming:{originalEvidenceAgeMs:number;finalBookAgeMs:number;preSendBestAskMicros?:number;localWireAdmissionAtMs:number}|undefined;
    let wireAdmissionMonotonicMs:number|undefined;
    let wireScope:Readonly<object>|null=null;
    try {
      // Never carry a PREPARED row into FINAL. Reacquire both locks after
      // the committed claim and require the exact DISPATCHED row.
      const finalLock:{rows?:Intent[]}={};
      await this.ledger.transaction(async (tx, a) => {
        const i = (finalLock.rows??(await tx.query<Intent>("SELECT * FROM v13_production_intent WHERE id=$1 FOR UPDATE", [id])).rows)[0]!;
        const groupNative=!!i&&this.nativeReadHandoff(i,prepared);
        if(prepared?.first||prepared?.recrossReads)requireProof(i?.id===id&&i.account_id===a.id&&i.state==="DISPATCHED"&&
          !i.terminal&&i.exchange_order_id==null&&money(i.filled_hundredths)===0n&&
          i.capability_digest===prepared.capability&&(this.batchIntent(i)||groupNative),"production_prepared_public_source_changed");
        requireProof(i.kind !== "EXIT" || a.owner_held_policy == null, "owner_hold_to_settlement");
        if(i?.kind==="ENTRY"&&this.timingObserver)feeAuthorityTiming.capture=new FeeAuthorityTimingCapture();
        // Lock and recheck the durable capability/authorization before entering
        // the transport. Network quote/account proof belongs at its final
        // pre-sign boundary; doing it here as well duplicates signed reads.
        const batchEntry=this.batchIntent(i);
        const boundedReads=batchEntry||groupNative;
        await this.gate(tx,a,i.kind==="EXIT",id,false,true,undefined,boundedReads?"first-entry":false);
        const lockedPolicy = await this.ledger.policy(tx, a);
        const shadow=i.kind==="ENTRY"&&("flexShadow" in i.decision||flexShadowRequested());
        if(i.kind==="ENTRY")rejectUnapprovedFlex(lockedPolicy.entryLimitSource);
        requireProof(lockedPolicy.policyHash === i.policy_hash &&
          canonical(identity(a)) === canonical(i.decision.identity) &&
          i.capability_digest === digest({ id: i.id, request: i.request,
            decision: i.decision, policyHash: i.policy_hash, fee: i.fee_fingerprint }),
          "production_capability_or_policy_changed");
        if (i.kind === "ENTRY") {
          if(this.exchange.mode==="LIVE")requireProof((i.decision.preflight as {cashRisk?:unknown}|undefined)?.cashRisk&&
            (i.decision.book as MarketEvidence).fee.cashRisk,"production_cash_risk_unproven");
          assertChampionSourceReference(i.decision.source);
          // This is the first post-claim quote check. Capture the guard's own
          // clock sample only if it refuses, before final reads or transport.
          this.assertLiveSourceQuote(i.decision.source,this.timingObserver?
            age=>{preFinalOriginalSourceAgeMs=age;}:undefined);
        }
        if (i.kind === "ENTRY" && this.authorizeFinalEntry)
          await this.authorizeFinalEntry(tx);
        const final = async () => {
          const finalTiming=this.startTiming("final_preparation",{intentId:id,evaluationId:i.direct_source_id??i.evaluation_id});
          let finalMarketReads:MarketEvidenceReadTiming|undefined;
          let finalSourceGate:FinalSourceGate|undefined;
          let pendingSnapshot:Promise<{ok:true;snapshot:Snapshot}|{ok:false;error:unknown}>|undefined;
          let snapshotHistoryFloor:Date|null|undefined;
          const readFinalSnapshot=async(oldest:Date|null)=>{
            const snapshotTiming=this.startTiming("final_signed_snapshot",{intentId:id,evaluationId:i.direct_source_id??i.evaluation_id}),feedTiming=new OwnedFeedTimingCapture();
            try{const snapshot=await feedTiming.run(()=>this.ledger.withFinalAccountSnapshot(i.kind === "ENTRY" ? i.id : null,
              () => this.exchange.snapshot(identity(a), new Date(oldest as Date).getTime())));
              snapshotTiming("completed",{signedFeedReads:feedTiming.snapshot(),signedSnapshotPhases:feedTiming.snapshotPhases()});return snapshot;}
            catch(error){snapshotTiming("rejected",{error,signedFeedReads:feedTiming.snapshot(),signedSnapshotPhases:feedTiming.snapshotPhases()});throw error;}
          };
          const phaseContext=i.kind==="ENTRY"&&this.finalPublicMetadata?this.phaseContext(i,invocation):null;
          const readFinalMarket=async()=>phaseContext&&this.finalPublicMetadata
            ?this.finalPublicMetadata.finalMarket(phaseContext,()=>this.exchange.market(i.market,i.side,undefined,i.kind))
            :this.exchange.market(i.market, i.side,undefined,i.kind);
          let earlyMarket:{ok:true;book:MarketEvidence}|{ok:false;error:unknown}|undefined;
          const directFinalReads=phaseContext!==null&&this.#directSource!==null&&this.exchange.mode==="LIVE"&&
            this.accountOwnerUserId!==null&&this.authorizeFinalEntry!==null&&this.overlapFinalAccountSnapshot;
          const startFinalSnapshot=async()=>{
            if(snapshotHistoryFloor===undefined)
              snapshotHistoryFloor=(await tx.query("SELECT min(created_at) earliest FROM v13_production_intent WHERE account_id=$1",[a.id])).rows[0].earliest;
            // Only fresh read-only proof is overlapped. The child snapshot ALS
            // exemption never reaches the market sibling. Attach both handlers
            // immediately; every exit below drains before this transaction ends.
            pendingSnapshot=readFinalSnapshot(snapshotHistoryFloor!).then(snapshot=>({ok:true as const,snapshot}),error=>({ok:false as const,error}));
          };
          try {
          if(i.kind==="ENTRY")this.assertEntrySourceAvailable();
          // This intent itself is the ONLY allowed dispatched identity.
          // The current claim is already committed. Read the entire account's
          // history floor alongside its other uncertain ids under the same
          // account and intent locks. No signed read may start before proof.
          let others:{rows:Array<{id:string}>};
          const priorSigned=this.#economicReconciledSnapshot;
          const combined=boundedReads&&directFinalReads&&priorSigned&&this.accountOwnerUserId&&economicExitFinalityEnabled();
          let projected:Record<string,unknown>[]|undefined;
          if(combined){
            const {rows}=await tx.query(`${BOUNDED_ECONOMIC_CTE}, scope AS MATERIALIZED (SELECT
              (SELECT min(created_at) FROM v13_production_intent WHERE account_id=$1) AS earliest,
              ARRAY(SELECT id::text FROM v13_production_intent WHERE account_id=$1
                AND state IN ('DISPATCHED','UNKNOWN') AND id<>$2 LIMIT 1001) AS ids)
              SELECT scope.*,CASE WHEN cardinality(ids)>0 THEN ${ECONOMIC_RECEIPTS_JSON} ELSE '[]'::json END AS receipts
              FROM scope`,[a.id,id]);
            requireProof(rows.length===1&&rows[0].earliest instanceof Date&&Number.isFinite(rows[0].earliest.getTime())&&
              Array.isArray(rows[0].ids)&&rows[0].ids.length<=1000&&rows[0].ids.every((x:unknown)=>typeof x==="string"),
              "production_other_uncertain_order");
            snapshotHistoryFloor=rows[0].earliest;
            projected=verifiedReceiptArray(a.id,rows[0].receipts);
            others={rows:rows[0].ids.map((id:string)=>({id}))};
          }else others=await tx.query("SELECT id FROM v13_production_intent WHERE account_id=$1 AND state IN ('DISPATCHED','UNKNOWN') AND id<>$2", [a.id, id]);
          const economicProof=others.rows.length===0?null:projected
            ?(projected.length?verifyEconomicRuntimeEvidence(projected,{account:a,ownerId:this.accountOwnerUserId!,
              snapshot:priorSigned!,nowMs:this.now(),currentIntentId:id}):null)
            :await this.economicUnknownProof(tx,a,id,undefined,undefined,boundedReads);
          requireProof(others.rows.length===0||economicProof!==null&&others.rows.every(r=>economicProof.exitIds.includes(r.id)),
            "production_other_uncertain_order");
          // The committed claim, account/intent locks, policy SHARE lock and first final
          // authorization already exist in this transaction. The remaining gate rereads
          // authority and the same policy. The snapshot port checks uncertainty and its
          // lease before starting signed GETs. Drain it even when a sibling gate refuses.
          if(directFinalReads&&phaseContext){
            await startFinalSnapshot();
            try{earlyMarket={ok:true,book:await readFinalMarket()};}
            catch(error){earlyMarket={ok:false,error};}
            // The public WIRE observation has its own clock and body captures.
            // Start it after FINAL verifies, before another SQL gate can occupy
            // the transaction connection. Its authorization runs at the wire.
            if(earlyMarket.ok)this.finalPublicMetadata?.start("WIRE_FEE",phaseContext);
          }
          await this.gate(tx,a,i.kind==="EXIT",id,false,true,undefined,boundedReads?"first-entry":false);
          const p = await this.ledger.policy(tx, a);
          requireProof(p.policyHash === i.policy_hash && canonical(identity(a)) === canonical(i.decision.identity) &&
            i.capability_digest === digest({ id: i.id, request: i.request, decision: i.decision, policyHash: i.policy_hash, fee: i.fee_fingerprint }),
          "production_capability_or_policy_changed");
          if(i.kind==="ENTRY"&&this.overlapFinalAccountSnapshot&&!earlyMarket)await startFinalSnapshot();
          if(earlyMarket&&!earlyMarket.ok)throw earlyMarket.error;
          const book=earlyMarket?earlyMarket.book:await readFinalMarket();
          finalMarketReads=getMarketEvidenceReadTiming(book);
          const stored = i.decision.book as MarketEvidence;
          const pinnedCash=(i.decision.preflight as {cashRisk?:V13EntryCashProof}|undefined)?.cashRisk;
          if(i.kind==="ENTRY"&&this.exchange.mode==="LIVE")requireProof(pinnedCash,"production_cash_risk_unproven");
          const cashEntry=i.kind==="ENTRY"&&pinnedCash!==undefined;
          const classEntry=i.kind==="ENTRY"&&p.entryLimitSource===CLASS_IOC_V2;
          const terms=i.decision.executionCeiling as ClassExecutionCeiling|undefined;
          const direction=i.decision.directionChoice as EntryChoice|undefined;
          const scope=i.kind==="ENTRY"?this.#directionPin:null;
          const live=scope?await this.#readDirection!(tx):null;
          const checkCeiling=(wire=false)=>{
            if(i.kind==="ENTRY"){
              requireProof(scope?!!direction&&p.championDirectionMode===scope.mode&&p.championDirectionRevision===scope.directionRevision:
                direction===undefined&&p.championDirectionMode==null&&p.championDirectionRevision==null,"direction_commitment_missing");
              if(scope){
                requireProof(terms&&direction&&pinnedCash&&pinnedCash.holdPolicyHash&&
                  i.side===direction.side&&i.account_id===scope.accountId&&a.owner_user_id===scope.ownerId,
                  "direction_final_scope");
                requireProof(live&&live.holdPolicyHash===pinnedCash.holdPolicyHash&&live.stakeCents===i.decision.configuredStakeCents&&
                  live.stakeRevision===i.decision.stakeRevision&&live.presetId===i.decision.riskPresetId,"direction_final_stake");
                const locked:LockedView={...live,policy:p,terms};
                assertDirectionFinal(scope,locked,i.decision.source as DirectEvaluation,direction,stored,book,
                  i.request,pinnedCash,i.reserved_micros,this.now());
              }
            }
            if(!classEntry){
              requireProof(terms===undefined&&i.decision.directCeilingRelease===undefined,"direct_class_not_authorized");
              return;
            }
            const origin=i.decision.source as DirectEvaluation;
            requireProof(terms&&cashEntry&&origin.fresh_cross===true&&
              (batchEntry?this.batchIntent(i):this.classRecross(origin,i.direct_source_id??null)),
              "direct_class_source_changed");
            requireProof(!!a.owner_user_id&&a.owner_user_id===this.accountOwnerUserId&&i.account_id===a.id&&
              pinnedCash?.version===DIRECT_ENTRY_CASH_RISK_VERSION&&pinnedCash.holdPolicyHash===p.policyHash,
              "direct_class_owner_changed");
            requireProof(i.decision.noLossCap===true&&i.decision.configuredStakeCents===championBudget(terms)&&
              i.decision.riskPresetId===(terms.approvedCashCents===undefined?FIXED_FIFTEEN_NO_LOSS_CAP_PRESET_ID:CASH_ALL_IN_NO_LOSS_CAP_PRESET_ID)&&
              i.request.limitMicros===terms.executionCeilingMicros,"direct_class_plan_changed");
            requireProof(canonical(bindClassCeiling(p,a.id,a.owner_user_id,origin,stored.fee.cashRisk))===canonical(terms),
              "direct_class_scope_changed");
            if(wire){
              const n=i.request.contracts;
              requireProof(typeof n==="number"&&n===pinnedCash.contracts&&
                canonical(bindClassCeiling(p,a.id,a.owner_user_id,origin,book.fee.cashRisk))===canonical(terms)&&
                i.capability_digest===digest({id:i.id,request:i.request,decision:i.decision,policyHash:i.policy_hash,fee:i.fee_fingerprint})&&
                ProductionExecutor.#wireCashAndDepth(stored,book,n,pinnedCash,i.reserved_micros,i.request.limitMicros,championBudget(terms)),
                "direct_class_wire_terms_changed");
            }
          };
          checkCeiling();
          if(cashEntry){
            if(pinnedCash.holdPolicyHash!==undefined){
              requireProof(a.owner_held_policy!=null&&pinnedCash.holdPolicyHash===p.policyHash&&money(i.exit_fee_micros)===0n,
                "production_pinned_hold_policy_changed");
              await this.ledger.verifyOwnerHeldPolicy(a,tx);
            }
            const source=i.decision.source as {market_ticker:string;signal:"SCOUT"|"CONFIRM";direction:"UP"|"DOWN";entry_offer:number};
            const preparedPlan=(i.decision.preflight as {plan:{contracts:number;limitPrice:number}}).plan;
            // Admissibility is not reoptimization. Pin the originally approved
            // request, while independently retaining its source price ceiling.
            requireProof(i.request.action==="BUY"&&!i.request.reduceOnly&&i.request.timeInForce==="IOC"&&
              i.request.market===source.market_ticker&&i.request.side===(direction?.side??(source.direction==="UP"?"YES":"NO"))&&
              (classEntry?i.request.limitMicros===terms?.executionCeilingMicros:
               i.request.limitMicros<=Math.round(Math.min(signalCap(source.signal),source.entry_offer)*1_000_000))&&
              preparedPlan?.contracts===i.request.contracts&&Math.round(preparedPlan.limitPrice*1_000_000)===i.request.limitMicros,
              "production_pinned_entry_request_changed");
            requireProof(validEntryCashRisk(stored.fee)&&stored.fee.cashRisk.marketTicker===i.market&&stored.fee.cashRisk.side===i.side&&
              stored.fee.cashRisk.policyHash===p.policyHash&&typeof i.request.contracts==="number"&&
              canonical(entryCashProof(stored.fee,i.request.contracts,pinnedCash.budgetCents,pinnedCash.holdPolicyHash))===canonical(pinnedCash)&&
              pinnedCash.limitMicros===i.request.limitMicros&&pinnedCash.feeFingerprint===i.fee_fingerprint&&
              BigInt(pinnedCash.plannedAllInCents)*10000n===money(i.reserved_micros),"production_pinned_cash_bound_changed");
          }
          try {
          requireProof(auditGate(cashEntry?samePinnedCashModel(stored.fee,book.fee):book.fee.fingerprint === i.fee_fingerprint &&
            canonical({ ...book.fee, verifiedAtMs: 0 }) === canonical({ ...stored.fee, verifiedAtMs: 0 }),"fee_comparison_refused") &&
            auditGate(this.now() - book.observedAtMs >= 0 && this.now() - book.observedAtMs <= p.maxQuoteAgeMs,"quote_stale_or_invalid") &&
            auditGate(this.now() - book.fee.verifiedAtMs >= 0 && this.now() - book.fee.verifiedAtMs <= p.maxFeeEvidenceAgeMs,"fee_evidence_stale_or_invalid"),
          "production_final_fee_or_quote_changed");
          }catch(error){
            // Diagnostics follow the unchanged short-circuit guard. No extra
            // this.now() call, changed timestamp, provider read or authority.
            try{finalComparison=captureFinalComparison({cashEntry,stored,fresh:book,
              pinnedFingerprint:i.fee_fingerprint,requestContracts:i.request.contracts,
              pinnedLimitMicros:i.request.limitMicros,source:i.decision.source,
              maxQuoteAgeMs:p.maxQuoteAgeMs,maxFeeEvidenceAgeMs:p.maxFeeEvidenceAgeMs,sampledAtMs:Date.now()});}catch{/* Optional evidence only. */}
            throw error;
          }
          let entryStake = p.maxEntryStakeCents;
          let projectFinalBasis=false;
          if (i.kind === "ENTRY") {
            const pinnedStake = i.decision.configuredStakeCents;
            const pinnedRevision = i.decision.stakeRevision;
            const stake = await this.readConfiguredStake(tx);
            ProductionExecutor.#assertPinnedStake(pinnedStake,pinnedRevision,stake,p.maxEntryStakeCents);
            if(shadow){
              requireProof(this.independentSimulationBound&&this.accountOwnerUserId&&a.owner_user_id===this.accountOwnerUserId,
                "flex_shadow_requires_champion_simulation");
              await readFlexShadowEntry(tx,"FINAL",a.id,this.accountOwnerUserId,stake,i.decision.flexShadow);
            }
            const noLossCap=this.isNoLossCapStake(stake,p);
            requireProof(noLossCap===(i.decision.noLossCap===true) &&
              (!("riskPresetId" in i.decision)||stake.presetId===(i.decision.riskPresetId??null)),
              "production_final_loss_policy_changed");
            // This only selects where we read position basis. The locked stake,
            // policy hash, decision digest and held receipt have all been
            // checked above. All other plans retain the full loss query.
            projectFinalBasis=!!combined && cashEntry && noLossCap && i.decision.noLossCap===true &&
              stake.presetId===FIXED_FIFTEEN_NO_LOSS_CAP_PRESET_ID && i.decision.riskPresetId===stake.presetId &&
              p.capitalLimitCents===4500 && pinnedCash.version===DIRECT_ENTRY_CASH_RISK_VERSION &&
              pinnedCash.holdPolicyHash!==undefined && pinnedCash.holdPolicyHash===p.policyHash &&
              pinnedCash.budgetCents===1500 && a.owner_held_policy!=null;
            entryStake = pinnedStake;
          }
          const plan = i.kind === "ENTRY" ? (cashEntry?{ok:true as const,plan:{contracts:i.request.contracts!,limitPrice:i.request.limitMicros/1_000_000}}:planV13IocEntry({
            signal: (i.decision.source as { signal: "SCOUT" | "CONFIRM" }).signal,
            direction: i.side === "YES" ? "UP" : "DOWN", referenceOffer: (i.decision.source as { entry_offer: number }).entry_offer,
            maxStakeCents: entryStake, bestAskDollars: book.bestAskDollars, askLevels: book.asks,
          })) : planFractionalIocExit({ownedHundredths:requestQuantityHundredths(i.request).toString(),
            bestBidDollars:book.bestBidDollars,bidLevels:book.bids,
            minimumExitMicros:Math.round((i.decision.minimumExitPrice as number)*1_000_000)});
          if(cashEntry)requireProof(pinnedEntryDepthAvailable(book.bestAskDollars,book.asks,i.request.contracts!,i.request.limitMicros),"production_final_depth_changed");
          requireProof(plan.ok && (i.kind === "ENTRY" ? ("contracts" in plan.plan && plan.plan.contracts === i.request.contracts) :
            ("plannedHundredths" in plan.plan && BigInt(plan.plan.plannedHundredths) === requestQuantityHundredths(i.request))) &&
            ("limitMicros" in plan.plan?plan.plan.limitMicros:Math.round(plan.plan.limitPrice * 1_000_000)) === i.request.limitMicros, "production_final_depth_changed");
          if (i.kind === "EXIT") {
            const feeParent=(await tx.query("SELECT reserved_micros FROM v13_production_intent WHERE id=$1 AND account_id=$2 FOR SHARE",[i.parent_id,a.id])).rows[0];
            requireProof(feeParent&&conservativeExitFeeMicros(book.fee,requestQuantityHundredths(i.request).toString())<=money(feeParent.reserved_micros),"production_exit_fee_reservation_insufficient");
            requireProof(a.minimum_exit_micros === Math.round((i.decision.minimumExitPrice as number) * 1_000_000),
              "production_exit_floor_changed");
            const pos = (await tx.query("SELECT quantity_hundredths FROM v13_production_position WHERE id=$1 FOR UPDATE", [i.parent_id])).rows[0];
            requireProof(pos && money(pos.quantity_hundredths) >= requestQuantityHundredths(i.request) && i.request.reduceOnly,
              "production_exit_ownership_changed");
            const owned = i.decision.ownedEvaluation as { source: Record<string, unknown>; position: Record<string, unknown>; sourceDirectHeldId?:string };
            this.assertIntentSourceKind(i);
            const direct=this.#directSource;
            const source = direct?await direct.readHeldExact(tx,owned.sourceDirectHeldId!,i.parent_id!,this.now()):(await tx.query("SELECT * FROM forward_test_evaluations WHERE id=$1 FOR SHARE", [owned.source.id])).rows[0];
            const age = this.now() - new Date(source?.evaluated_at ?? 0).getTime();
            requireProof(source && canonical(source) === canonical(owned.source) &&
              age >= 0 && age <= p.maxQuoteAgeMs &&
              ["btc_provider_age_ms", "btc_receive_age_ms", "market_age_ms"].every(k => source[k] + age <= p.maxQuoteAgeMs),
            "production_final_owned_feed_changed_or_stale");
          }
          const oldest = pendingSnapshot ? snapshotHistoryFloor! : (await tx.query("SELECT min(created_at) earliest FROM v13_production_intent WHERE account_id=$1", [a.id])).rows[0].earliest;
          if(!earlyMarket&&i.kind==="ENTRY"&&this.finalPublicMetadata){const context=this.phaseContext(i,invocation);if(context)this.finalPublicMetadata.start("WIRE_FEE",context);}
          let snapshot:Snapshot;
          if(pendingSnapshot){const outcome=await pendingSnapshot;if(!outcome.ok)throw outcome.error;snapshot=outcome.snapshot;}
          else snapshot=await readFinalSnapshot(oldest);
          let verifiedBasis:bigint|undefined;
          await this.ledger.finalAccountProof(tx,a,snapshot,this.now(),boundedReads?"bounded-prepare":false,
            projectFinalBasis?basis=>{verifiedBasis=basis;}:undefined);
          if(economicProof){
            const fresh=await this.economicUnknownProof(tx,a,id,snapshot,undefined,boundedReads);
            requireProof(fresh?.receiptDigest===economicProof.receiptDigest,"economic_discharge_final_receipt_changed");
          }
          // Network reads above can consume the evidence lifetime. Recheck all
          // clocks immediately before returning to the synchronous signer.
          requireProof(auditGate(this.now() - book.observedAtMs <= p.maxQuoteAgeMs,"quote_stale_or_invalid") &&
            auditGate(this.now() - book.fee.verifiedAtMs <= p.maxFeeEvidenceAgeMs,"fee_evidence_stale_or_invalid") &&
            auditGate(this.now() - a.reconciled_at!.getTime() <= 15_000,"reconciliation_stale_or_invalid"), "production_final_evidence_expired");
          if (i.kind === "ENTRY") {
            this.assertIntentSourceKind(i);
            const direct=this.#directSource;
            const source = direct?await direct.readExact(tx,i.direct_source_id!,this.now(),
              gate=>{finalSourceGate=gate;},boundedReads):(await tx.query("SELECT * FROM forward_test_evaluations WHERE id=$1 FOR SHARE", [i.evaluation_id])).rows[0];
            const sourceMatches=canonical(source)===canonical(i.decision.source);
            if(direct&&!sourceMatches)finalSourceGate??=source==null?"direct_read_unavailable":"canonical_mismatch";
            requireProof(auditGate(sourceMatches,"source_changed") &&
              auditGate(this.now() - new Date(source.evaluated_at).getTime() <= p.maxQuoteAgeMs &&
              ["btc_provider_age_ms", "btc_receive_age_ms", "market_age_ms"].every(k =>
                source[k] + this.now() - new Date(source.evaluated_at).getTime() <= p.maxQuoteAgeMs),"source_stale_or_invalid"),
            "production_final_source_changed_or_expired");
            assertChampionSourceReference(source);
            this.assertLiveSourceQuote(source);
            if (source.entry_policy_version === V13_ENTRY_POLICY_VERSION) {
              if(!direct)await this.assertEntryPolicyWindow(tx, source);
            }
            // Only this invocation's fresh post-snapshot projection is usable.
            // No PREPARE amount, stale read or default zero can cover a missing basis.
            if(projectFinalBasis)requireProof(verifiedBasis!==undefined && i.decision.noLossCap===true,
              "production_final_position_basis_unverified");
            const losses = projectFinalBasis?undefined:(await tx.query(`SELECT
              (SELECT coalesce(sum(basis_micros),0)::text FROM v13_production_position WHERE account_id=$1) AS basis,
              (SELECT coalesce(sum(-least(pnl_micros,0)),0)::text FROM v13_production_event WHERE account_id=$1) AS total_loss,
              (SELECT coalesce(sum(-least(pnl_micros,0)),0)::text FROM v13_production_event WHERE account_id=$1
                AND occurred_at >= $2) AS daily_loss`,
            [a.id, new Date(new Date(this.now()).toISOString().slice(0, 10))])).rows[0];
            const plannedAllInCents = Number(
              (i.decision.preflight as { plannedAllInCents?: unknown } | undefined)?.plannedAllInCents,
            );
            if(cashEntry){
              const otherReserved=money(a.reserved_micros)-money(i.reserved_micros);
              requireProof(selectedAllInCashBudgetFunded({
                presetId:(i.decision.riskPresetId as string|null|undefined),
                selectedBudgetCents:p.capitalLimitCents,
                cashMicros:money(a.cash_micros),
                otherReservedMicros:otherReserved,
              }),"production_final_selected_stake_budget_unfunded");
              requireProof(otherReserved>=0n&&plannedAllInCents===pinnedCash.plannedAllInCents&&
                plannedAllInCents<=p.maxEntryAllInCents&&i.request.contracts!*i.request.limitMicros<=entryStake*10000&&
                money(a.cash_micros)-otherReserved>=BigInt(plannedAllInCents)*10000n&&
                BigInt(p.capitalLimitCents)*10000n-(verifiedBasis??money(losses.basis))-otherReserved-
                 (i.decision.noLossCap===true?0n:money(losses.total_loss))>=BigInt(plannedAllInCents)*10000n,
                "production_final_cash_bound_unaffordable");
            }
             // Only this exact, pinned owner-approved no-loss policy waives
             // realized-loss admission; all other last-wire checks remain.
             requireProof(i.decision.noLossCap===true || remainingLossBudgetAllowsEntry(
              plannedAllInCents,
              p.maxDailyLossCents,
              Math.ceil(Number(money(losses.daily_loss)) / 10_000),
              p.maxTotalLossCents,
              Math.ceil(Number(money(losses.total_loss)) / 10_000),
            ), "live_money_entry_exceeds_remaining_loss_budget");
            if(p.feePolicyVersion===DYNAMIC_FEE_POLICY_VERSION_V4){
              requireProof(this.accountOwnerUserId, "wallet_v4_final_owner_required");
              const result=await verifyWalletV4FinalSignedAdmission(tx,{
                ownerId:this.accountOwnerUserId,accountId:a.id,
                policyHash:p.policyHash,stakeRevision:stakeRevisionFromDecision(i.decision),
                request:i.request,
                reservedExitFeeCents:Number(book.fee.reservedExitFeeCents),
                availableCashMicros:String(a.cash_micros),
                reservedCashMicros:String(a.reserved_micros),
                nowMs:this.now(),
              });
              requireProof(result.ok,result.ok?"wallet_v4_final_guard_unexpected":result.reason);
            }
            // Run after every asynchronous quote/account proof, on the SAME
            // transaction held through signing and sending. No cached grant.
            if (this.authorizeFinalEntry) await this.authorizeFinalEntry(tx);
            // Signed snapshot acquisition closes the technical entry latch.
            // Revalidate after the existing fresh release decision restores it.
            if(direct&&source.native_zero){
              requireProof(this.#nativeZero,"native_recross_final_authority_missing");
              await this.#nativeZero.assertLocked(tx,a,source,i.policy_hash,this.now(),
                {id:i.id,reserved:i.reserved_micros,state:"DISPATCHED",snapshot},terms);
            }
            // Fee transports perform additional asynchronous verification.
            // Recheck the already pinned evidence synchronously at the actual
            // HTTP send, without repeating network proof or extending its age.
            this.ledger.setFinalWireClock(()=>{
              checkCeiling(true);
              const now=this.now(),age=now-new Date(source.evaluated_at).getTime();
              if(economicProof)requireProof(now>=snapshot.observedAtMs&&now-snapshot.observedAtMs<=5000,
                "economic_discharge_final_wire_evidence_expired");
              const wireAdmission=this.startTiming("wire_source_admission",{intentId:id,evaluationId:i.direct_source_id??i.evaluation_id});
              try {
              assertChampionSourceReference(source);
              if(direct&&source.native_zero){
                requireProof(this.#nativeZero&&now>=snapshot.observedAtMs&&now-snapshot.observedAtMs<=5000,
                  "native_recross_final_history_expired");
                this.#nativeZero.assertClock(source,now);
              }
              if(batchEntry||classEntry){
                // Async authorization after readExact also spends the original
                // 3 s budget. Never promote another event or extend this one.
                const status=source.brti?decisionBrtiStatus(source.brti):"missing";
                if(status!=="current"){
                  finalSourceGate=status==="expired"?"brti_expired":status==="invalid"?"brti_invalid":"brti_missing";
                  throw Error("production_final_wire_source_expired");
                }
              }
              if(source.class_refusal_of)requireProof(direct&&i.decision?.executionCeiling&&
                direct.validClassContinuation(source as DirectEvaluation,i.decision.executionCeiling as ClassExecutionCeiling),
                "class_fresh_cross_wire_unproven");
              if(direct)assertWarrenWindowAtSend(source as DirectEvaluation,now);
              if(direct)requireProof(Number.isSafeInteger(source.original_oldest_ms)&&now>=source.original_oldest_ms&&now-source.original_oldest_ms<=5000&&now<source.market_close_ms,"direct_entry_original_source_expired");
              this.assertLiveSourceQuote(source);
              requireProof(age>=0&&age<=p.maxQuoteAgeMs&&
                ["btc_provider_age_ms","btc_receive_age_ms","market_age_ms"].every(k=>
                  typeof source[k]==="number"&&source[k]>=0&&source[k]+age<=p.maxQuoteAgeMs),
                "production_final_wire_source_expired");
              requireProof(auditGate(now-book.observedAtMs>=0&&now-book.observedAtMs<=p.maxQuoteAgeMs,"quote_stale_or_invalid")&&
                auditGate(now-book.fee.verifiedAtMs>=0&&now-book.fee.verifiedAtMs<=p.maxFeeEvidenceAgeMs,"fee_evidence_stale_or_invalid")&&
                auditGate(!!a.reconciled_at&&now-a.reconciled_at.getTime()>=0&&now-a.reconciled_at.getTime()<=15000,"reconciliation_stale_or_invalid"),
                "production_final_wire_evidence_expired");
              const finalAsk=book.bestAskDollars;
              const finalAskMicros=typeof finalAsk==="string"&&/^0\.[0-9]{4}$/.test(finalAsk)?Math.round(Number(finalAsk)*1_000_000):undefined;
              if(direct&&this.exchange.mode==="LIVE"){
                wireAdmissionMonotonicMs=performance.now();
                wireEvidenceTiming={
                  originalEvidenceAgeMs:now-(source as DirectEvaluation).original_oldest_ms,
                  finalBookAgeMs:now-book.observedAtMs,
                  preSendBestAskMicros:finalAskMicros,
                  localWireAdmissionAtMs:now,
                };
              }
              wireAdmission("eligible",{sourceAgeMs:age,
                originalEvidenceAgeMs:direct?now-(source as DirectEvaluation).original_oldest_ms:undefined,
                finalBookAgeMs:now-book.observedAtMs,
                finalAskMicros,
                pinnedLimitMicros:i.request.limitMicros,sourceToDecisionAgeMs:
                Math.max(...["btc_provider_age_ms","btc_receive_age_ms","market_age_ms"].map(k=>source[k]+age))});
              }catch(error){wireAdmission("rejected",{error,finalSourceGate,sourceAgeMs:age,sourceToDecisionAgeMs:
                Math.max(...["btc_provider_age_ms","btc_receive_age_ms","market_age_ms"].map(k=>source[k]+age))});throw error;}
            });
            if(direct&&this.exchange.mode==="LIVE"){
              requireProof(this.authorizeFinalEntry&&this.accountOwnerUserId,"direct_live_final_release_authority_missing");
              this.ledger.pinIndependentEntryWire(a,i,source as DirectEvaluation,encodeProductionOrder(i.request));
            }
          }
          // Trusted transports cannot send before this callback succeeds.
          // Earlier local failures therefore prove that no POST was attempted;
          // failures after success remain UNKNOWN unless an exact, private
          // downstream refusal proves its transport was never invoked.
          if(i.kind==="ENTRY"&&this.#directSource){
            const s=i.decision.source as DirectEvaluation;
            const now=this.now();
            assertWarrenWindowAtSend(s,now);
            requireProof(Number.isSafeInteger(s.original_oldest_ms)&&now>=s.original_oldest_ms&&now-s.original_oldest_ms<=Math.min(5000,p.maxQuoteAgeMs)&&now<s.market_close_ms,"direct_entry_original_source_expired");
          }
          if(i.kind==="EXIT"&&this.#directSource){
            const s=(i.decision.ownedEvaluation as {source:{original_oldest_ms:number;market_close_ms:number}}).source;
            const now=this.now();
            requireProof(Number.isSafeInteger(s.original_oldest_ms)&&now>=s.original_oldest_ms&&now-s.original_oldest_ms<=Math.min(5000,p.maxQuoteAgeMs)&&now<s.market_close_ms,"direct_held_original_source_expired");
          }
          if(economicProof){const now=this.now();requireProof(now>=snapshot.observedAtMs&&now-snapshot.observedAtMs<=5000,
            "economic_discharge_final_wire_evidence_expired");}
          if(shadow){
            this.ledger.assertFinalWireClock();
            throw Error("flex_shadow_locked_final_no_transport");
          }
          if(i.kind==="ENTRY")wireScope=this.ledger.currentWireScopeToken();
          invoked = true;
          finalTiming("completed",{finalMarketReads});
          }catch(error){if(pendingSnapshot)await pendingSnapshot;finalTiming("rejected",{error,finalSourceGate,finalComparison,finalMarketReads:finalMarketReads??getMarketEvidenceReadTiming(error)});throw error;}
          finally{if(pendingSnapshot)await pendingSnapshot;}
        };
        // Do not even enter a simulated submit adapter with an inert receipt.
        if(shadow){await final();throw Error("flex_shadow_transport_forbidden");}
        ProductionExecutor.#fences.add(final);
        // One full fresh proof at the transport's last asynchronous boundary.
        // Durable authorization locks remain held through signing and sending.
        const response = await (i.kind==="ENTRY"&&feeAuthorityTiming.capture?feeAuthorityTiming.capture.run(()=>withFeeAuthorityTimingPurpose("FINAL_MARKET",()=>this.exchange.submit(i.request,final))):withoutFeeAuthorityTiming(()=>this.exchange.submit(i.request, final)));
        const acknowledgedOrderId = response?.orderId;
        // Starts after final freshness admission in the adapter, following
        // signing and fee verification. Includes remaining synchronous checks,
        // transport and bounded acknowledgment parse. Not venue or HTTP latency.
        const finalAdmissionToAckElapsedMs=wireAdmissionMonotonicMs!==undefined&&typeof acknowledgedOrderId==="string"&&/^[A-Za-z0-9._:-]{1,128}$/.test(acknowledgedOrderId)
          ?Math.max(0,Math.round(performance.now()-wireAdmissionMonotonicMs)):undefined;
        this.fault("after_post_before_commit");
        await tx.query("UPDATE v13_production_intent SET state='UNKNOWN' WHERE id=$1", [id]);
        await this.ledger.observe(tx, "POST_ATTEMPT", { id, clientOrderId: i.client_order_id,
          outcome: "GET_RECONCILIATION_REQUIRED",
          ...(wireEvidenceTiming?{wireEvidenceTiming:{
            ...wireEvidenceTiming,finalAdmissionToAckElapsedMs,
            venueAckTimestampMs:finalAdmissionToAckElapsedMs!==undefined?response.venueAckTimestampMs:undefined,
          }}:{}),
          ...(this.exchange.mode === "LIVE" && this.accountOwnerUserId &&
            typeof acknowledgedOrderId === "string" && /^[A-Za-z0-9._:-]{1,128}$/.test(acknowledgedOrderId)
            ? { acknowledgedOrderId } : {}),
        });
        await this.ledger.persist(tx, a);
      },(prepared?.first||prepared?.recrossReads)?{initialIntent:{id,receive:rows=>{finalLock.rows=rows;}}}:undefined);
      dispatchTiming("reconciliation_required",{feeAuthorityReads:feeAuthorityTiming.capture?.snapshot()});
    } catch (error) {
      let refusalAudit:EntryRefusalAuditCode|undefined;
      // Even a rejected/timeout response is not terminal account evidence.
      await this.ledger.transaction(async (tx, a) => {
        const failed = (await tx.query<Intent>("SELECT * FROM v13_production_intent WHERE id=$1 FOR UPDATE", [id])).rows[0]!;
        if (!invoked || isEntryWireClockRefusal(error,failed.client_order_id) ||
            isReviewedApiFeeWireRefusal(error,failed.client_order_id)||isDurableFeePreTransportRefusal(wireScope,error,failed.client_order_id)) {
          dispatchTiming("proven_not_posted",{error,preFinalOriginalSourceAgeMs,feeAuthorityReads:feeAuthorityTiming.capture?.snapshot()});
          const i = failed;
          requireProof(i.state === "DISPATCHED" && money(i.filled_hundredths) === 0n, "production_local_abort_identity_changed");
          a.reserved_micros = String(money(a.reserved_micros) - money(i.reserved_micros));
          await tx.query("UPDATE v13_production_intent SET state='BLOCKED',terminal=true,reserved_micros=0 WHERE id=$1", [id]);
          const reason=(error as Error).message;
          const comparison=finalComparison;
          // Preserve the existing rejection reason for control and analytics consumers.
          // Store only numeric telemetry, and classify the sole observed price mismatch.
          const priceOnly=reason==='production_final_fee_or_quote_changed'&&i.kind==='ENTRY'&&finalAskAboveSealedLimit(comparison);
          if(i.kind==="ENTRY")refusalAudit=priceOnly?"final_ask_above_sealed_limit":finalBlockGate??
            (reason==="production_final_wire_source_expired"||reason==="direct_entry_original_source_expired"
              ?"source_stale_or_invalid":undefined);
          await this.ledger.observe(tx, "PROVEN_NOT_POSTED", { id, reason,
            ...(refusalAudit?{entryRefusalAudit:refusalAudit}:{}),
            // Persist only the existing bounded scalar allowlist, not provider
            // bodies or keys. No accounting authority is derived from this.
            ...(isFinalComparisonDiagnostics(comparison)?{finalComparison:comparison}:{}),
            ...(priceOnly&&comparison&&comparison.freshBestAsk!==null?{diagnostic:{
              code:"final_ask_above_sealed_limit", finalAskMicros:Math.round(comparison.freshBestAsk*1_000_000),
              pinnedLimitMicros:comparison.pinnedLimitMicros,
            }}:{}),
          });
        } else {
          dispatchTiming("post_uncertain",{error,feeAuthorityReads:feeAuthorityTiming.capture?.snapshot()});
          await tx.query("UPDATE v13_production_intent SET state='UNKNOWN' WHERE id=$1 AND state='DISPATCHED'", [id]);
          await this.ledger.observe(tx, "POST_UNCERTAIN", { id, reason: (error as Error).message });
        }
        await this.ledger.persist(tx, a);
        await this.ledger.assertConservation(tx, a);
      });
      if(refusalAudit)recordEntryRefusalAudit(error,refusalAudit);
      throw error;
    }
  }

  async cancel(id: string): Promise<void> {
    // Cancellation is at most one LOCAL attempt; no claim of exchange exactly-once.
    const order = await this.ledger.transaction(async (tx, a) => {
      const i = (await tx.query<Intent>("SELECT * FROM v13_production_intent WHERE id=$1 AND account_id=$2 FOR UPDATE", [id, a.id])).rows[0];
      requireProof(i && i.exchange_order_id && !i.terminal, "production_cancel_identity_unproven");
      if (i.cancel_attempted) return null;
      // Cancellation of a known uncertain order is allowed, but all OTHER
      // uncertainty, ownership, approval and kill-switch barriers still apply.
      await this.gate(tx, a, i.kind === "EXIT", id, false, false);
      await this.ledger.policy(tx, a);
      await tx.query("UPDATE v13_production_intent SET cancel_attempted=true,state='UNKNOWN' WHERE id=$1", [id]);
      await this.ledger.persist(tx, a);
      return i;
    });
    if (!order) return;
    this.fault("after_cancel_commit");
    await this.ledger.transaction(async (tx, a) => {
      const final = async () => {
        await this.gate(tx, a, order.kind === "EXIT", id, false, false);
        requireProof(a.execution_enabled && !a.kill_switch && a.commissioned &&
          identity(a).keyFingerprint === (order.decision.identity as { keyFingerprint: string }).keyFingerprint,
        "production_cancel_gate_changed");
        const p = await this.ledger.policy(tx, a);
        requireProof(p.policyHash === order.policy_hash, "production_cancel_policy_changed");
        if (this.exchange.mode === "LIVE" && this.accountOwnerUserId) {
          const master = await tx.query("SELECT manual_kill_switch, live_execution_enabled FROM live_execution_config");
          requireProof(master.rows.length === 1 && master.rows[0].manual_kill_switch === false &&
            master.rows[0].live_execution_enabled === true, "production_cancel_runtime_disabled");
        } else if (this.exchange.mode === "LIVE") requireProof(process.env.LIVE_EXECUTION_ENABLED === "true" &&
          process.env.V13_PRODUCTION_EXECUTION_ENABLED === "true", "production_cancel_runtime_disabled");
      };
      ProductionExecutor.#fences.add(final);
      await this.exchange.cancel(order.exchange_order_id!, final);
      await this.ledger.observe(tx, "CANCEL_ATTEMPT", { id, exchangeOrderId: order.exchange_order_id, outcome: "GET_RECONCILIATION_REQUIRED" });
      await this.ledger.persist(tx, a);
    });
  }
}
