import {independentClassCross,renewedClassScope,type ClassRefusal} from "./championPriceRefusal";
import type {ClassExecutionCeiling} from "../v13ClassIocTerms";
import {currentCross,nativeKey,nativeRecrossSelected,type NativeOrigin} from "./nativeTerminalZero";
import {directBookDepthAudit} from "./directBookDepthAudit";
import {seedAskReturn,observeChampionMarket} from "./askReturnObservation";
import type {CommittedForwardSourceHint} from '../forwardTestSignalWake';
import {directTargetReadiness} from "./directTargetReadiness";
import {createHash,createHmac,randomBytes,randomUUID,timingSafeEqual} from "node:crypto";
import type {Pool,PoolClient} from "@workspace/db";
import {evaluateV13Strategy,needsV13EntryPrice,V13_CHAMPION_PARAMETER_HASH,V13_CHAMPION_PARAMETER_SET,V13_ENTRY_POLICY_VERSION} from "@workspace/v13-strategy";
import {createPublicForwardTestFeeds,type ForwardTestFeeds} from "../forwardTestFeeds";
import {createDecisionBrtiReader} from "../strata/brtiDecisionFeed";
import {decisionBrtiStatus,isCurrentDecisionBrti,type DecisionBrtiEvent} from "../brtiDecisionEvents";
import {liveBrtiMode} from "../strata/liveBrtiRelease";
import {createCurrentMarketSingleFlight} from "../currentMarketSingleFlight";
import {createPublicBookReader,type ReadonlyResearchBook} from "../forwardTestOrderbookDepth";
import {emitDirectEntryRolloverGap,publishHeldRolloverDiagnostics} from "../rolloverStrikeDiagnostics";
import {joinAbortableProtectiveRead} from "../strata/protectivePreparationDeadline";
import {ExactMarketExpiredDuringRead,readForwardCycleFeeds,type ForwardReadFailure} from "../forwardFeedReadScope";
import {assertAuthorizedEntrySourceReference} from "./sourceReference";
import {WarrenBuffettResearch,warrenQuoteAudit,type WarrenCandidate} from '../strategies/warrenBuffett';
import {readKalshiBrtiShadowStatus} from "../kalshiBrtiShadowStream";
import {WarrenSettlementTracker,type WarrenValuation} from '../strategies/warrenSettlementV2';
import {WARREN_BOT,WARREN_BOT_HASH} from '../strategies/warrenBotIdentity';
import {canonical,requireProof} from "./types";
import {enqueueLiveDecision,liveAnalyticsFailure,type LiveDecisionPolicy,type LiveDecisionInput} from "./liveDecisionAnalytics";

const AGE=5000;
const TICKER=/^KXBTC15M-[A-Z0-9-]{5,90}$/;
const HASH=/^[a-f0-9]{64}$/;
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const finite=(n:unknown):n is number=>typeof n==="number"&&Number.isFinite(n);
const time=(n:unknown):n is number=>typeof n==="number"&&Number.isSafeInteger(n)&&n>=0;
const sha=(s:string)=>createHash("sha256").update(s,"utf8").digest("hex");
const simulationEnvironment=()=>process.env.NODE_ENV==="test"&&!process.env.RAILWAY_ENVIRONMENT_ID&&
 !process.env.RAILWAY_SERVICE_ID&&!process.env.RAILWAY_PROJECT_ID&&
 /^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/.test(process.env.V13_DISPOSABLE_DATABASE_URL??"");
export type DirectWorkerPin=Readonly<{holderId:string;fencingToken:string;credentialFingerprint:string;releaseSha:string}>;
export type DirectScope=Readonly<{accountId:string;ownerId:string|null;worker?:DirectWorkerPin}>;
// Opt-in review hook. There is no production caller or transport path.
export type V2RecrossProducerWitness=Readonly<{kind:"V2_RECROSS_READ_ONLY"}>;
const recrossProducerWitnesses=new WeakMap<V2RecrossProducerWitness,{sourceJson:string;prevProviderMs:number;prevReceivedMs:number}>();
export function readRecrossProducerWitness(witness:V2RecrossProducerWitness){
 const evidence=recrossProducerWitnesses.get(witness);
 return evidence?{source:JSON.parse(evidence.sourceJson) as DirectEvaluation,
   prevProviderMs:evidence.prevProviderMs,prevReceivedMs:evidence.prevReceivedMs}:null;
}

type TransferredPosition=Readonly<{
 positionId:string;credentialId:string;financialAccountId:string;providerConnectionId:string;
 vaultSecretId:string;feeDigest:string;policyHash:string;
 assertRelease:()=>void;
}>;
type Environment="LIVE_OBSERVATION"|"SIMULATION";
export type DirectEvaluation={
  /** Bound authenticated Kalshi BRTI event, never copied from browser data. */
  brti?:DecisionBrtiEvent;
 id:string;evaluation_source:"direct_live_v1"|"direct_simulation_v1";execution_environment:Environment;
 market_ticker:string;crossing_key:string;entry_policy_version:string;strategy_parameter_set_id:string;strategy_parameter_hash:string;
 evaluated_at:string;original_oldest_ms:number;market_open_ms:number;market_close_ms:number;
 btc_price:number;target:number;signed_buffer:number;velocity:number;previous_side:"UP"|"DOWN"|"AT";
 up_offer:number;down_offer:number;entry_offer:number;signal:"SCOUT"|"CONFIRM";direction:"UP"|"DOWN";
 qualifying_trigger:true;fresh_cross:boolean;crossing_consumed:true;position_was_open:false;feed_freshness:"current";
 bot_strategy_id?:typeof WARREN_BOT;bot_spec_hash?:string;warren_crossing?:WarrenCandidate['crossing'];warren_settlement_v2?:WarrenValuation;
 btc_provider_age_ms:number;btc_receive_age_ms:number;market_age_ms:number;
 account_id:string;owner_user_id:string|null;worker_pin:DirectWorkerPin|null;
 direct_quote_evidence:Quote;
 /** A fresh observation after one committed pre-order price refusal, never a wire replay. */
 price_retry_of?:string;
 /** A distinct qualifying crossing following a durable, pre-intent class refusal. */
 class_refusal_of?:string;
 class_previous?:DecisionBrtiEvent;
 /** Issued only by the current BRTI producer, sealed and read back on PREPARE. */
 native_zero?:NativeOrigin;
};
type Point={price:number;provider:number;received:number};
type Prior={brti?:DecisionBrtiEvent;ticker:string;target:number;open:number;close:number;point:Point};
// Match champion research's 30-second receipt-time velocity, using only
// this producer's own validated, consecutive observations.
function observedVelocity(points:Point[]):number|null{
 const first=points[0],last=points.at(-1);
 if(!first||!last||last.received<=first.received)return null;
 const velocity=(last.price-first.price)/((last.received-first.received)/60000);
 return finite(velocity)?velocity:null;
}
type Quote={timestampAuthority:"LOCAL_RECEIPT_ONLY";started:number;headers:number;completed:number;
 digest:string;normalizedBookDigest:string;yesBid:number;noBid:number};
type Unsigned={version:1;account:string;owner:string|null;ticker:string;evaluation:string;oldest:number;observed:number;closesAt:number;
 environment:Environment;source:DirectEvaluation;quote:Quote;priceRetryProtocol?:"PRICE_REFUSAL_V1";classRefusalProtocol?:"CLASS_PRICE_REFUSAL_V2";};
type Receipt=Unsigned&{producerSeal:string};
type Query=Pick<Pool|PoolClient,"query">;
/** A held position has its own market and quantity; current-window discovery
 * cannot substitute for that contract, including during rollover. */
export type DirectHeldEvaluation={
  brti?:DecisionBrtiEvent;
 id:string;evaluation_source:"direct_held_simulation_v1"|"direct_held_live_v1";execution_environment:Environment;
 position_id:string;account_id:string;owner_user_id:string|null;worker_pin:DirectWorkerPin|null;
 market_ticker:string;side:"YES"|"NO";quantity_hundredths:string;
 strategy_parameter_set_id:string;strategy_parameter_hash:string;
 evaluated_at:string;original_oldest_ms:number;market_close_ms:number;
 btc_price:number;target:number;signed_buffer:number;velocity:number|null;up_offer:number|null;down_offer:number|null;
 feed_freshness:"current";btc_provider_age_ms:number;btc_receive_age_ms:number;market_age_ms:number;
};
type HeldReceipt={version:1;account:string;owner:string|null;source:DirectHeldEvaluation;quote:Quote;producerSeal:string};

function top(book:ReadonlyResearchBook,market:string,cycle:number,now:number,heldSide?:"YES"|"NO"):Quote {
 requireProof(book.ticker===market&&book.source==="KALSHI_PUBLIC_REST"&&book.timestampAuthority==="LOCAL_RECEIPT_ONLY"&&
  time(book.requestStartedAtMs)&&time(book.receivedAtMs)&&time(book.bodyCompletedAtMs)&&
  cycle<=book.requestStartedAtMs&&book.requestStartedAtMs<=book.receivedAtMs&&book.receivedAtMs<=book.bodyCompletedAtMs&&
  book.bodyCompletedAtMs<=now&&now-book.requestStartedAtMs<=AGE&&typeof book.rawResponseDigest==="string"&&HASH.test(book.rawResponseDigest),
  "direct_entry_book_provenance_invalid");
 const bid=(levels:ReadonlyResearchBook["yesBids"],required:boolean)=>{
  requireProof(Array.isArray(levels)&&(!required||levels.length>0)&&levels.length<=1000,"direct_entry_book_depth_invalid");
  const seen=new Set<number>();let best=0;
  for(const l of levels){
   requireProof(Number.isSafeInteger(l.priceTicks)&&l.priceTicks>0&&l.priceTicks<10000&&
    Number.isSafeInteger(l.contractsHundredths)&&l.contractsHundredths>0&&l.contractsHundredths<=1000000000&&
    !seen.has(l.priceTicks),"direct_entry_book_depth_invalid");
   seen.add(l.priceTicks);best=Math.max(best,l.priceTicks);
  }
  return best;
 };
 const yesBid=bid(book.yesBids,heldSide!=="NO"),noBid=bid(book.noBids,heldSide!=="YES");
 requireProof(yesBid+noBid<=10000,"direct_entry_book_crossed");
 return {timestampAuthority:"LOCAL_RECEIPT_ONLY",started:book.requestStartedAtMs,headers:book.receivedAtMs,
  completed:book.bodyCompletedAtMs,digest:book.rawResponseDigest,
  normalizedBookDigest:sha(canonical({ticker:book.ticker,yes:[...book.yesBids].sort((a,b)=>b.priceTicks-a.priceTicks),
    no:[...book.noBids].sort((a,b)=>b.priceTicks-a.priceTicks)})),yesBid,noBid};
}
/** Independent public depth and top-of-book identity. Actual signed depth,
 * stake and cash-risk checks remain mandatory. No modeled paper quantity or
 * fill is execution evidence. HMAC custody is checked separately by readExact.
 */
/** Check the original confirmation deadline against the send clock, even
 * when the newer book and the latest BTC sample are still under five seconds.
 * Keep the existing typed pre-transport expiry path for safe cancellation. */
export function assertWarrenWindowAtSend(source:Pick<DirectEvaluation,'bot_strategy_id'|'warren_crossing'>,now:number):void{
 if(source.bot_strategy_id!==WARREN_BOT)return;
 const cross=source.warren_crossing;
 requireProof(cross&&time(now)&&time(cross.crossedAtMs)&&time(cross.expiresAtMs)&&
  cross.crossedAtMs<=now&&now<cross.expiresAtMs,"direct_entry_original_source_expired");
}
export function assertDirectEntryQuoteEvidence(value:unknown,now:number):void{
 const fail="direct_entry_quote_evidence_invalid";
 requireProof(value!==null&&typeof value==="object"&&!Array.isArray(value),fail);
 const v=value as DirectEvaluation,q=v.direct_quote_evidence;
 requireProof(q&&typeof q==="object"&&q.timestampAuthority==="LOCAL_RECEIPT_ONLY"&&
  (v.evaluation_source==="direct_live_v1"&&v.execution_environment==="LIVE_OBSERVATION"||
   v.evaluation_source==="direct_simulation_v1"&&v.execution_environment==="SIMULATION")&&
  TICKER.test(v.market_ticker)&&typeof q.digest==="string"&&HASH.test(q.digest)&&
  typeof q.normalizedBookDigest==="string"&&HASH.test(q.normalizedBookDigest)&&
  time(q.started)&&time(q.headers)&&time(q.completed)&&
  Number.isSafeInteger(q.yesBid)&&q.yesBid>0&&q.yesBid<10000&&
  Number.isSafeInteger(q.noBid)&&q.noBid>0&&q.noBid<10000&&q.yesBid+q.noBid<=10000&&
  v.up_offer===(10000-q.noBid)/10000&&v.down_offer===(10000-q.yesBid)/10000&&
  (v.direction==="UP"||v.direction==="DOWN")&&v.entry_offer===(v.direction==="UP"?v.up_offer:v.down_offer),fail);
 const evaluated=Date.parse(v.evaluated_at);
 requireProof(time(now)&&time(evaluated)&&time(v.original_oldest_ms)&&time(v.market_open_ms)&&time(v.market_close_ms)&&
  v.market_close_ms-v.market_open_ms===900000&&v.market_open_ms<=v.original_oldest_ms&&
  v.original_oldest_ms<=q.started&&q.started<=q.headers&&q.headers<=q.completed&&q.completed<=evaluated&&evaluated<=now&&
  now-v.original_oldest_ms<=AGE&&now<v.market_close_ms&&
  [v.btc_provider_age_ms,v.btc_receive_age_ms,v.market_age_ms].every(a=>time(a)&&a+now-evaluated<=AGE),
  "direct_entry_original_source_expired");
 assertAuthorizedEntrySourceReference(v);
 assertWarrenWindowAtSend(v,now);
}

export type DirectCommittedMetadataSource=CommittedForwardSourceHint & Readonly<{
 directSourceSha256:string;directOldestMs:number;
}>;

/**
 * Independent producer and exact committed-source reader for the existing
 * executor. Public provider observations only; no paper ledger, positions,
 * fills, notifications or simulation stake.
 *
 * The seal is process-local custody, NOT an exchange signature. Restart or
 * another producer instance cannot adopt a receipt. Financial entry remains
 * durably unique per market. One separately sealed fresh observation is possible
 * only after a committed pre-intent price refusal; uncertain orders never retry.
 * The live factory pins the actual owner-worker lease. It never restores custody after restart.
 */
// Only the direct-live current-market lane shares this public GET and
// provider cooldown within a process. Paper and order transport are separate.
const directCurrentMarketFeeds=createPublicForwardTestFeeds((...args)=>fetch(...args),()=>new Date(),()=>performance.now(),event=>{
 emitDirectEntryRolloverGap(event);
 queueMicrotask(()=>publishHeldRolloverDiagnostics(event));
});
const readSharedDirectCurrentMarket=createCurrentMarketSingleFlight(signal=>directCurrentMarketFeeds.market(undefined,signal));

export class DirectEntrySource{
 readonly #committedMetadata=new WeakSet<DirectCommittedMetadataSource>();
 ownsCommittedMetadata(hint:DirectCommittedMetadataSource):boolean{return this.#committedMetadata.has(hint);}
 static readonly #validatedDigests=new WeakMap<object,string>();
 static validatedSourceDigest(source:unknown):string|undefined{
  return source!==null&&typeof source==="object"?this.#validatedDigests.get(source):undefined;
 }
 readonly #secret=randomBytes(32);
 readonly #scope:DirectScope;
 readonly #environment:Environment;
 #pendingNative:{id:string;bytes:string}|null=null;
 #prior:Prior|null=null;#points:Point[]=[];#running=false;#lastClock=-1;
 #retryRehearsal=false;
 #selectedBot:string=V13_CHAMPION_PARAMETER_SET.id;#warren:WarrenBuffettResearch|null=null;
 #warrenSettlementV2:WarrenSettlementTracker|null=null;
 get strategyId():string{return this.#selectedBot;}
 #priceRetryStorage=false;
 #classRefusalStorage=false;
 #lastRefusal:ClassRefusal|null=null;
 #lastReadyMarket:string|null=null;
 #heldPrior:(Prior&{positionId:string})|null=null;#heldPoints:Point[]=[];
 #transferredPosition:TransferredPosition|null=null;
 #usesBrti=false;#lastBrti:DecisionBrtiEvent|undefined;
 #observeBrti(event:DecisionBrtiEvent|undefined){
  if(!this.#usesBrti)return;
  requireProof(event&&isCurrentDecisionBrti(event),"brti_decision_unavailable");
  if(this.#lastBrti?.generation!==event.generation||this.#lastBrti.continuity!==event.continuity){
   this.#prior=null;this.#points=[];this.#clearHeld();this.#warren?.invalidate();this.#warrenSettlementV2?.reset();
  }
  this.#lastBrti=event;
 }
 /** Advisory receipt from THIS worker source only, after the genuine reader
  * and current-event check. It is not an order capability or a fresh price API. */
 readConsumedBrtiDiagnostic(){
  const e=this.#lastBrti;if(!this.#usesBrti||!e)return null;
  return Object.freeze({channel:'cfbenchmarks_value_5hz' as const,indexId:'BRTI' as const,
   generation:e.generation,continuity:e.continuity,sid:e.sid,seq:e.seq,
   providerAtMs:e.sourceTimestampMs,upstreamAtMs:e.upstreamReceivedAtMs,receivedAtMs:e.receivedAtMs,
   checkedAtMs:Date.now(),current:isCurrentDecisionBrti(e),tradingAuthority:false as const});
 }
 #clearHeld(){this.#heldPrior=null;this.#heldPoints=[];}
 private constructor(scope:DirectScope,environment:Environment,private readonly feeds:ForwardTestFeeds,private readonly clock:()=>number,private readonly auditPolicy:LiveDecisionPolicy={}){
  requireProof(typeof scope.accountId==="string"&&scope.accountId.length>0&&scope.accountId.length<=128&&
   (scope.ownerId===null||UUID.test(scope.ownerId)),"direct_entry_scope_invalid");
  this.#scope=Object.freeze({...scope,...(scope.worker?{worker:Object.freeze({...scope.worker})}:{})});this.#environment=environment;
 }
 get environment(){return this.#environment;}
 matches(scope:DirectScope){return this.#scope.accountId===scope.accountId&&this.#scope.ownerId===scope.ownerId;}
 static marketObservation(scope:DirectScope,auditPolicy:LiveDecisionPolicy={},botId:string=V13_CHAMPION_PARAMETER_SET.id){
  requireProof(botId===V13_CHAMPION_PARAMETER_SET.id||botId===WARREN_BOT,'direct_bot_identity_not_qualified');
  requireProof(scope.ownerId&&scope.worker&&/^[A-Za-z0-9._:-]{1,128}$/.test(scope.worker.holderId)&&
   /^[1-9]\d*$/.test(scope.worker.fencingToken)&&HASH.test(scope.worker.credentialFingerprint)&&
   /^[a-f0-9]{40}$/.test(scope.worker.releaseSha)&&scope.worker.releaseSha===process.env.RAILWAY_GIT_COMMIT_SHA,
   "direct_live_worker_scope_invalid");
  // Keep BTC and explicitly pinned held/settling reads out of the shared
  // current-market observation. They still have each worker's own deadline.
  const feeds=createPublicForwardTestFeeds(fetch,()=>new Date(),()=>performance.now(),undefined,undefined,
   process.env.STRATA_DIRECT_BTC_READ_TIMING_ENABLED==="true"
    ?{observeDirectBtcTiming:event=>console.info(JSON.stringify(event))}:undefined);
  // An explicitly enabled BRTI release must never fall back to another
  // exchange. The gate pins the exact deployed SHA and authenticated socket.
  const useBrti=liveBrtiMode(scope.worker.releaseSha)==="kalshi_authenticated_5hz";
  const source=new DirectEntrySource(scope,"LIVE_OBSERVATION",{...feeds,
   btc:useBrti?createDecisionBrtiReader():feeds.btc,
   market:(ticker,signal)=>ticker===undefined?readSharedDirectCurrentMarket(signal):feeds.market(ticker,signal),
   book:createPublicBookReader()},Date.now,auditPolicy);
  source.#usesBrti=useBrti;
  source.#selectedBot=botId;source.#warren=botId===WARREN_BOT?new WarrenBuffettResearch():null;
  source.#warrenSettlementV2=botId===WARREN_BOT&&useBrti?new WarrenSettlementTracker():null;
  source.#classRefusalStorage=source.#usesBrti&&!source.#warren&&
   process.env.STRATA_CHAMPION_FRESH_AFTER_REFUSAL_ENABLED==="true";
  source.#priceRetryStorage=process.env.STRATA_DIRECT_PRICE_RETRY_V1_SHA===scope.worker.releaseSha;
  return source;
 }
 static heldMarketObservation(scope:DirectScope,position:TransferredPosition){
  position.assertRelease();
  const source=this.marketObservation(scope);
  source.#transferredPosition=Object.freeze({...position});
  source.#priceRetryStorage=false;
  source.#classRefusalStorage=false;
  return source;
 }
 static isolatedSimulation(scope:DirectScope,feeds:ForwardTestFeeds,clock:()=>number){
  requireProof(simulationEnvironment(),"direct_entry_simulation_requires_disposable");
  return new DirectEntrySource(scope,"SIMULATION",feeds,clock);
 }
 /** Independent native tests still require the canonical disposable boundary. */
 static isolatedPriceRetrySimulation(scope:DirectScope,feeds:ForwardTestFeeds,clock:()=>number){
  const source=this.isolatedSimulation(scope,feeds,clock);
  requireProof(scope.ownerId&&scope.worker,'direct_price_retry_owned_scope_required');
  source.#priceRetryStorage=true;return source;
 }
 /** Isolated strategy qualification has no order/transport capabilities. */
 static isolatedWarrenSimulation(scope:DirectScope,feeds:ForwardTestFeeds,clock:()=>number){
  const source=this.isolatedSimulation(scope,feeds,clock);source.#selectedBot=WARREN_BOT;
  source.#warren=new WarrenBuffettResearch();return source;
 }
 classRefusalPermitted():boolean{
  const sha=this.#scope.worker?.releaseSha;
  return this.#classRefusalStorage&&!!sha&&this.#usesBrti&&!this.#warren&&!this.#transferredPosition&&
   this.#environment==="LIVE_OBSERVATION"&&process.env.NODE_ENV==="production"&&
   process.env.STRATA_CHAMPION_FRESH_AFTER_REFUSAL_ENABLED==="true"&&
   process.env.RAILWAY_GIT_COMMIT_SHA===sha&&process.env.STRATA_DIRECT_CHAMPION_IOC_V2_SHA===sha&&
   process.env.STRATA_DIRECT_FIRST_READ_BATCH_SHA===sha&&nativeRecrossSelected(sha);
 }
 validClassContinuation(s:DirectEvaluation,terms?:ClassExecutionCeiling):boolean{
  const previous=s.class_previous,r=this.#lastRefusal;
  return !!r&&!!previous&&s.class_refusal_of===r.id&&this.classRefusalPermitted()&&
   currentCross(s,previous)&&independentClassCross(r,s,previous)&&
   (!terms||renewedClassScope(r.terms,terms));
 }
 /** Return a commit callback, never a transport capability. A failed or
  * ambiguous transaction cannot seed the next source, including on restart. */
 async recordClassRefusal(tx:Query,s:DirectEvaluation,c:ClassExecutionCeiling,ask:number){
  this.assertExecutorBinding("LIVE",this.#scope);
  const digest=DirectEntrySource.validatedSourceDigest(s),event=s.brti;
  requireProof(this.classRefusalPermitted()&&digest&&event&&isCurrentDecisionBrti(event)&&
   s.fresh_cross&&s.qualifying_trigger&&!s.native_zero&&!s.price_retry_of&&!s.bot_strategy_id&&
   s.account_id===this.#scope.accountId&&s.owner_user_id===this.#scope.ownerId&&
   c.accountId===s.account_id&&c.ownerId===s.owner_user_id&&c.releaseSha===this.#scope.worker?.releaseSha&&
   c.observedOffer===s.entry_offer&&c.signal===s.signal&&ask>c.executionCeilingMicros&&
   Number.isSafeInteger(ask)&&ask<1000000&&(!s.class_refusal_of||this.validClassContinuation(s,c)),
   "class_price_refusal_unproven");
  const result=await tx.query(
   "INSERT INTO private.strata_champion_price_refusal(source_id,account_id,crossing_key,owner_user_id,source_sha256,release_sha,policy_hash,class_ceiling,best_ask_micros) "+
   "VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9) ON CONFLICT DO NOTHING RETURNING source_id,recorded_at",
   [s.id,s.account_id,s.crossing_key,s.owner_user_id,digest,c.releaseSha,c.policyHash,JSON.stringify(c),ask]);
  const at=new Date(result.rows[0]?.recorded_at).getTime();
  requireProof(result.rows.length===1&&result.rows[0]?.source_id===s.id&&time(at),"class_refusal_missing");
  const r:ClassRefusal=Object.freeze({id:s.id,ticker:s.market_ticker,direction:s.direction,target:s.target,
    open:s.market_open_ms,close:s.market_close_ms,at,event:Object.freeze({...event}),terms:Object.freeze({...c})});
  return ()=>{
   if(!this.classRefusalPermitted()||(this.#lastRefusal&&this.#lastRefusal.at>=r.at))return;
   this.#lastRefusal=r;
   if(process.env.STRATA_CHAMPION_ASK_RETURN_TELEMETRY!=="true"||(s.direction!=="UP"&&s.direction!=="DOWN"))return;
   try {
    seedAskReturn({id:s.id,ticker:s.market_ticker,side:s.direction==="UP"?"YES":"NO",
     capTicks:c.executionCeilingMicros/100,refusedAt:at,committedAt:Date.now(),
     originalOldest:s.original_oldest_ms,brtiAt:event.sourceTimestampMs,closesAt:s.market_close_ms,
     current:()=>decisionBrtiStatus(event)==="current",
     report:proof=>enqueueLiveDecision({...this.auditPolicy,botId:this.#selectedBot,accountId:c.accountId,
      ownerId:c.ownerId,releaseSha:c.releaseSha,observedAtMs:proof.at,
      stage:"OBSERVATION",outcome:"PASS",reasonCode:proof.code,
      market:s.market_ticker,sourceId:s.id,direction:s.direction,signal:s.signal,facts:{
       askReturnAuthority:proof.executionAuthority,askReturnReason:proof.reason,askReturnCapTicks:c.executionCeilingMicros/100,
       askReturnRefusalAtMs:at,askReturnDeadlineMs:proof.deadline,
       askReturnVisibleQtyHundredths:proof.visibleWithinCap100??null,
       askReturnTicks:proof.askTicks??null,askReturnBestQtyHundredths:proof.bestAskQty100??null,
       askReturnSequence:proof.seq??null,askReturnSubscription:proof.sid??null,
       askReturnSendingAtMs:proof.sendingAt??null,askReturnActionClock:proof.actionClock??null,
       askReturnQuoteAtMs:proof.quoteAt??null,askReturnConfirmedClock:proof.confirmedClock??null,
       askReturnConfirmedSequence:proof.confirmedSeq??null}})});
   }catch{/* telemetry-only, never an input to class continuation */}
  };
 }
 priceRetryPermitted():boolean{
  if(!this.#priceRetryStorage)return false;
  if(this.#environment==='SIMULATION')return simulationEnvironment();
  return process.env.NODE_ENV==='production'&&process.env.STRATA_DIRECT_PRICE_RETRY_V1_SHA===this.#scope.worker?.releaseSha&&
   process.env.RAILWAY_GIT_COMMIT_SHA===this.#scope.worker?.releaseSha;
 }
 /** Record only a code-owned failed preflight inside its existing account transaction.
  * No intent or reservation has been created at this boundary. Database guards
  * independently refuse a changed owner, lease, policy, source or financial state. */
 async recordPriceRefusal(tx:Query,source:DirectEvaluation,policyHash:string,bestAsk:string):Promise<boolean>{
  if(!this.priceRetryPermitted()||source.price_retry_of||!this.#scope.ownerId||!this.#scope.worker)return false;
  this.assertExecutorBinding(this.#environment==='SIMULATION'?'SIMULATION':'LIVE',this.#scope);
  const sourceSha256=DirectEntrySource.validatedSourceDigest(source);
  requireProof(sourceSha256&&source.account_id===this.#scope.accountId&&source.owner_user_id===this.#scope.ownerId,'direct_price_refusal_source_unverified');
  const reference=Math.round(source.entry_offer*1000000),ask=Math.round(Number(bestAsk)*1000000);
  requireProof(Number.isSafeInteger(reference)&&Number.isSafeInteger(ask)&&ask>reference&&ask<1000000,'direct_price_refusal_not_price_change');
  const result=await tx.query('INSERT INTO private.strata_direct_price_refusal(source_id,account_id,crossing_key,owner_user_id,source_sha256,release_sha,policy_hash,reference_micros,best_ask_micros,reason) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT DO NOTHING RETURNING source_id',
   [source.id,this.#scope.accountId,source.crossing_key,this.#scope.ownerId,sourceSha256,this.#scope.worker.releaseSha,policyHash,reference,ask,'live_money_best_ask_above_signal_ceiling']);
  return result.rows.length===1;
 }
 /** This exercise cannot be reached from Railway startup or a LIVE worker. */
 static isolatedRetryRehearsal(scope:DirectScope,feeds:ForwardTestFeeds,clock:()=>number){
  const source=this.isolatedSimulation(scope,feeds,clock);
  source.#retryRehearsal=true;
  return source;
 }
 assertFirstReadReceiptWorkerPin(pin:Readonly<{
  ownerId:string;releaseSha:string;holderId:string;fencingToken:string;credentialFingerprint:string;
 }>):void{
  requireProof(this.#environment==="LIVE_OBSERVATION"&&this.#scope.worker,
   "direct_fee_refusal_requires_live_observation");
  this.assertExecutorBinding("LIVE",this.#scope);
  const own=this.#scope.worker;
  requireProof(this.#scope.ownerId===pin.ownerId&&own.releaseSha===pin.releaseSha&&
   own.holderId===pin.holderId&&own.fencingToken===pin.fencingToken&&
   own.credentialFingerprint===pin.credentialFingerprint,"direct_fee_refusal_worker_pin_mismatch");
 }
 assertSimulationBinding(scope:DirectScope){
  requireProof(this.#environment==="SIMULATION"&&simulationEnvironment()&&this.matches(scope),
   "direct_entry_simulation_binding_invalid");
 }
 /** Real LIVE adapters may be exercised with synthetic sources only in the
  * existing disposable environment. The real HTTP wrapper rejects them. */
 assertExecutorBinding(mode:"LIVE"|"SIMULATION",scope:DirectScope):void{
  requireProof(this.matches(scope),"direct_source_account_mismatch");
  this.#transferredPosition?.assertRelease();
  if(this.#retryRehearsal)requireProof(mode==="SIMULATION","direct_retry_rehearsal_requires_simulation");
  if(this.#environment==="SIMULATION"){this.assertSimulationBinding(scope);return;}
  requireProof(mode==="LIVE"&&this.#scope.ownerId!==null&&this.#scope.worker&&
    this.#scope.worker.releaseSha===process.env.RAILWAY_GIT_COMMIT_SHA,
    "direct_live_worker_scope_invalid");
 }
 #sourceSql(withCustody:boolean){
  return "SELECT s.*,a.owner_user_id::text AS owner_id FROM public.strata_direct_entry_source s "+
   "JOIN public.v13_production_account a ON a.id=s.account_id "+
   (withCustody?"WHERE s.id=$6 AND s.account_id=custody.execution_account_id AND a.owner_user_id IS NOT DISTINCT FROM $2::uuid ":
    "WHERE s.id=$1 AND s.account_id=$2 AND a.owner_user_id IS NOT DISTINCT FROM $3::uuid ")+
   (this.#classRefusalStorage?"AND NOT EXISTS(SELECT 1 FROM private.strata_champion_price_refusal r WHERE r.source_id=s.id) ":"")+
   (this.#priceRetryStorage?"AND NOT EXISTS(SELECT 1 FROM private.strata_direct_price_refusal price_refusal WHERE price_refusal.source_id=s.id) ":"")+
   (this.#retryRehearsal?"AND EXISTS(SELECT 1 FROM public.strata_direct_entry_current c WHERE c.source_id=s.id AND c.account_id=s.account_id AND c.crossing_key=s.crossing_key) AND NOT EXISTS(SELECT 1 FROM public.strata_direct_entry_refusal f WHERE f.source_id=s.id) ":"")+
   "FOR SHARE OF s";
 }
 async #readSource(db:Query,id:string,withCustody:boolean){
  if(withCustody){
   requireProof(this.#environment==="LIVE_OBSERVATION"&&!this.#transferredPosition,
    "direct_live_worker_lease_changed");
   const locked=await this.#assertDatabase(db,false,id);
   requireProof(locked,"direct_live_worker_lease_changed");
   return locked;
  }
  await this.#assertDatabase(db);
  return db.query(this.#sourceSql(false),[id,this.#scope.accountId,this.#scope.ownerId]);
 }
 async #assertDatabase(db:Query,lockedFinalHeldCustody=false,entryId?:string){
  if(this.#environment==="SIMULATION"){
   requireProof(simulationEnvironment(),"direct_entry_simulation_requires_disposable");
   const r=await db.query("SELECT current_database() AS db,host(inet_server_addr()) AS host");
   requireProof(r.rows.length===1&&r.rows[0].db===new URL(process.env.V13_DISPOSABLE_DATABASE_URL!).pathname.slice(1)&&
    r.rows[0].host==="127.0.0.1","direct_entry_simulation_requires_disposable");
  }else{
   this.assertExecutorBinding("LIVE",this.#scope);
   const pin=this.#scope.worker!;
   const held=this.#transferredPosition;
   // Same account, credential, holder and fence on every custody read.
   // STOP only closes entries; a still-owned non-killed lease can reduce.
   const sql="SELECT l.execution_account_id FROM private.kalshi_account_worker_lease l "+
    "JOIN public.v13_production_account a ON a.id=l.execution_account_id AND a.owner_user_id=l.owner_user_id "+
    "JOIN private.kalshi_connection_credentials c ON c.owner_user_id=a.owner_user_id AND c.financial_account_id=a.kalshi_connection_id "+
    "AND c.provider_connection_id=l.provider_connection_id AND c.vault_secret_id=l.vault_secret_id AND c.key_fingerprint=l.credential_fingerprint "+
    "WHERE a.id=$1 AND a.owner_user_id=$2::uuid AND l.holder_id=$3 AND l.fencing_token=$4::bigint "+
    "AND l.credential_fingerprint=$5 AND a.key_fingerprint=$5 AND l.state='owned' AND l.account_kill=false "+
    // The final sender already SHARE-locks this exact lease and samples its
    // database-clock age. It charges all elapsed time from before that read
    // until wire and cannot POST on expiry. A second freshness filter here
    // would instead throw while verifying custody, leaving a known pre-wire
    // expiry as UNKNOWN. Every other reader still requires a fresh heartbeat.
    "AND a.kill_switch=false AND a.execution_enabled=true "+
    (lockedFinalHeldCustody?"":"AND l.heartbeat_at BETWEEN clock_timestamp()-interval '5 seconds' AND clock_timestamp() ")+
    "AND c.role='restricted_execution' AND c.revoked_at IS NULL AND c.verified_at IS NOT NULL AND c.verification_reason='credential_verified' "+
    (held?"AND NOT l.arm_requested AND l.financial_account_id=$6::uuid AND c.id=$7::uuid AND a.fee_artifact_digest=$8 "+
     "AND l.provider_connection_id=$9::uuid AND l.vault_secret_id=$10::uuid "+
     "AND EXISTS (SELECT 1 FROM public.v13_live_money_policy p WHERE p.id=a.policy_id AND p.execution_account_id=a.id "+
     "AND p.state='APPROVED' AND p.policy_hash=$11) ":"")+
    "FOR SHARE OF l,c";
   const params=[this.#scope.accountId,this.#scope.ownerId,pin.holderId,pin.fencingToken,pin.credentialFingerprint,
     ...(held?[held.financialAccountId,held.credentialId,held.feeDigest,
      held.providerConnectionId,held.vaultSecretId,held.policyHash]:[])];
   if(entryId!==undefined){
    // Lock the worker and restricted credential before the correlated source
    // read. A missing source is still distinct from missing lease custody.
    const r=await db.query(`WITH custody AS MATERIALIZED (${sql})
      SELECT custody.execution_account_id AS verified_account,entry.*
      FROM custody LEFT JOIN LATERAL (${this.#sourceSql(true)}) entry ON true`,[...params,entryId]);
    requireProof(r.rows.length===1&&r.rows[0].verified_account===this.#scope.accountId,"direct_live_worker_lease_changed");
    return r;
   }
   const r=await db.query(sql,params);
   requireProof(r.rows.length===1&&r.rows[0].execution_account_id===this.#scope.accountId,"direct_live_worker_lease_changed");
  }
  return undefined;
 }
 #now(){const n=this.clock();requireProof(time(n)&&n>=this.#lastClock,"direct_entry_clock_regressed");this.#lastClock=n;return n;}
 #seal(bytes:string){return createHmac("sha256",this.#secret).update(bytes,"utf8").digest("hex");}
 async capture(db:Query,signal?:AbortSignal,afterCommit?:(hint:DirectCommittedMetadataSource)=>void,afterBlockedV2?:(witness:V2RecrossProducerWitness)=>void,
  nativeOrigin?:(s:DirectEvaluation,previous:DecisionBrtiEvent)=>NativeOrigin|null):Promise<string|null>{
  requireProof(!this.#transferredPosition,"held_only_worker_cannot_open_entries");
  if(this.#running)return null;this.#running=true;this.#pendingNative=null;
  const audit:Pick<LiveDecisionInput,"outcome"|"reasonCode"|"reasonDetail"|"market"|"direction"|"signal"|"sourceId"|"facts">={
   outcome:"ERROR",reasonCode:"live_evaluation_incomplete",facts:{}
  };
  const facts=audit.facts!;
  let observedBook:ReadonlyResearchBook|undefined;
  let auditAt=Date.now();
  let failureStage="database_scope";
  let feedFailure:ForwardReadFailure|undefined;
  try{
   await this.#assertDatabase(db);
   const cycle=this.#now(),deadline=AbortSignal.timeout(AGE);
   failureStage="feed_read";
   const {btc,market}=await readForwardCycleFeeds(this.feeds,undefined,signal,deadline,failure=>{feedFailure=failure;});
   this.#observeBrti(btc.brti);
   failureStage="evidence_validation";
   const now=this.#now(),provider=btc.providerAt.getTime(),received=btc.receivedAt.getTime(),
    fetched=market.fetchedAt.getTime(),open=market.startsAt?.getTime(),close=market.endsAt?.getTime();
   auditAt=now;
   audit.market=typeof market.ticker==="string"&&TICKER.test(market.ticker)?market.ticker:null;
   Object.assign(facts,{btcPrice:btc.price,target:market.target,
    distance:typeof btc.price==="number"&&typeof market.target==="number"?btc.price-market.target:null,
    marketOpenMs:open??null,marketCloseMs:close??null,btcProviderAgeMs:now-provider,
    btcReceiveAgeMs:now-received,marketAgeMs:now-fetched});
   requireProof(time(open)&&time(close)&&close-open===900000&&open<=cycle&&now<close&&
    TICKER.test(market.ticker)&&["open","active"].includes(market.status)&&market.result===null&&
    finite(btc.price)&&btc.price>0&&time(provider)&&time(received)&&
    provider<=received&&cycle<=received&&cycle<=fetched&&[cycle,provider,received,fetched].every(x=>time(x)&&x<=now&&now-x<=AGE),
    "direct_entry_market_or_feed_invalid");
   const targetReadiness=directTargetReadiness({target:market.target,status:market.targetStatus,openMs:open,nowMs:now,previouslyReady:this.#lastReadyMarket===market.ticker});
   facts.targetReadiness=targetReadiness;
   if(targetReadiness==='waiting'){
    // Never derive a crossing through a missing target. No quote, source claim,
    // fee request, order or clock extension occurs while initialization waits.
    this.#prior=null;this.#points=[];this.#warren?.invalidate();
    // A missing contract target prevents entry, not observation of authenticated
    // reference prices for the non-authoritative Warren volatility model.
    if(this.#warrenSettlementV2&&this.#usesBrti&&btc.brti){
     this.#warrenSettlementV2.observePublishedReference(readKalshiBrtiShadowStatus(now).lastIndex,now);
    }else this.#warrenSettlementV2?.reset();
    audit.outcome='PASS';audit.reasonCode='market_target_initializing';
    audit.reasonDetail='Exact market target not published yet; waiting without an order.';
    return null;
   }
   requireProof(targetReadiness==='ready',targetReadiness==='unavailable'?'direct_entry_target_unavailable':'direct_entry_target_invalid');
   requireProof(finite(market.target)&&market.target>0,'direct_entry_target_invalid');
   // Public ticker only, after validating the current market and target.
   // Never await, refresh, or consume book telemetry on the entry path.
   if(process.env.STRATA_TRIANGULATED_MARKET_RESEARCH_ENABLED==="true"&&
      process.env.STRATA_CHAMPION_ASK_RETURN_TELEMETRY==="true"&&
      process.env.STRATA_RESEARCH_KALSHI_ONLY==="true"&&this.classRefusalPermitted()&&
      btc.brti&&isCurrentDecisionBrti(btc.brti)){
    observeChampionMarket(market.ticker,open,close,fetched);
   }
   this.#lastReadyMarket=market.ticker;
   const point={price:btc.price,provider,received},prior=this.#prior,target=market.target;
   if(prior&&prior.ticker===market.ticker&&(prior.target!==target||prior.open!==open||prior.close!==close))
    throw Error("direct_entry_market_identity_changed");
   // No crossing across restart, rollover, repeated provider time or data gap.
   const continuous=!!prior&&prior.ticker===market.ticker&&provider>prior.point.provider&&
    received>prior.point.received&&provider-prior.point.provider<=AGE&&received-prior.point.received<=AGE;
   if(!continuous)this.#points=[];
   this.#points=[...this.#points.filter(p=>received-p.received<=30000),point].slice(-180);
   this.#prior={ticker:market.ticker,target,open,close,point,...(this.#usesBrti?{brti:btc.brti}:{})};
   const warren=this.#warren?.observe({market:market.ticker,target,btc:btc.price,openMs:open,closeMs:close,
    nowMs:now,providerAtMs:provider,receivedAtMs:received,marketObservedAtMs:fetched});
   let warrenValuation:WarrenValuation|undefined;
    // Attach independent, non-order-authoritative V2 valuation only to Warren
   // observations from the existing authenticated benchmark. No extra network,
   // database round trips, order admission changes or Champion signal changes.
   if(this.#warrenSettlementV2&&this.#usesBrti&&btc.brti){
    const published=readKalshiBrtiShadowStatus(now);
    const model=this.#warrenSettlementV2.observePublished(
     {ticker:market.ticker,target,openMs:open,closeMs:close},
     published.lastIndex,published.lastFrame,now);
    facts.warrenV2ValuationAvailable=model.ok;
    if(model.ok){
     const v=model.value;warrenValuation=v;
     Object.assign(facts,{warrenV2WindowSource:v.windowSource,warrenV2YesProbability:v.yesProbability,
      warrenV2ObservedClosingSamples:v.observedClosingSamples,
      warrenV2RemainingClosingSamples:v.remainingClosingSamples,
      warrenV2RequiredAverage:v.requiredRemainingAverage,
      warrenV2ForecastAverage:v.forecastClosingAverage,
      warrenV2Sigma:v.sigmaPerSqrtSecond,warrenV2SettlementStdDev:v.settlementStdDev,
      warrenV2ZScore:v.zScore,warrenV2NormalizedDistance:v.normalizedDistance});
    }else facts.warrenV2Refusal=model.reason;
   }
   facts.continuous=continuous;
   if(!continuous||!prior){
    audit.outcome="PASS";audit.reasonCode="continuous_crossing_history_required";
    audit.reasonDetail="No consecutive validated observations for this market; no fresh crossing can be established.";
    return null;
   }
   const velocity=observedVelocity(this.#points),previousBuffer=prior.point.price-target;
   Object.assign(facts,{velocity,previousBuffer});
   const input={marketTicker:market.ticker,btcPrice:btc.price,target,previousBuffer,velocity,
    freshness:"current" as const,position:null};
   const needsPrice=this.#warren?warren?.outcome==='QUOTE_REQUIRED':needsV13EntryPrice(input);
   facts.needsEntryPrice=needsPrice;
   if(this.#warren&&!needsPrice){
    audit.outcome=warren?.outcome==='ERROR'?'ERROR':'PASS';audit.reasonCode='warren_'+(warren?.reason??'no_candidate');
    audit.reasonDetail='Warren pending-cross rules did not authorize a fresh quote.';return null;
   }
   if(!needsPrice||velocity===null||!this.feeds.book){
    // Preserve the existing no-book-read prefilter. A missing quote is not
    // evidence of repricing or insufficient liquidity.
    const diagnostic=evaluateV13Strategy({...input,upOffer:null,downOffer:null});
    audit.direction=diagnostic.direction;audit.signal=diagnostic.signal;
    Object.assign(facts,{freshCross:diagnostic.freshCross,separation:diagnostic.separation,qualifyingTrigger:false});
    audit.outcome=!this.feeds.book&&needsPrice?"ERROR":"PASS";
    audit.reasonCode=velocity===null?"velocity_unavailable":!diagnostic.freshCross?"no_fresh_cross":
      !this.feeds.book&&needsPrice?"entry_book_reader_unavailable":"price_independent_entry_filter_not_met";
    audit.reasonDetail=audit.reasonCode==="price_independent_entry_filter_not_met"?
      "Observed crossing, separation or directional velocity did not meet the champion prefilter; no entry quote requested.":
      audit.reasonCode==="no_fresh_cross"?"No new directional crossing in consecutive observations.":
      audit.reasonCode==="velocity_unavailable"?"Directional velocity unavailable.":"Entry order-book reader unavailable.";
    return null;
   }
   failureStage="order_book_read";
   const book=await this.feeds.book(market.ticker,signal?AbortSignal.any([signal,deadline]):deadline);
   failureStage="order_book_validation";
   const observed=this.#now();deadline.throwIfAborted();signal?.throwIfAborted();
   // Retain enough context to distinguish an empty market at rollover from
   // malformed data, without trusting either shape for order admission.
   Object.assign(facts,directBookDepthAudit(book,close-observed));
   const quote=top(book,market.ticker,cycle,observed);
   observedBook=book;
   const oldest=Math.min(cycle,provider,received,fetched,quote.started);
   requireProof(observed-oldest<=AGE&&oldest>=open&&observed<close,"direct_entry_original_source_expired");
   const up=(10000-quote.noBid)/10000,down=(10000-quote.yesBid)/10000;
   // The quote stage lacks exact owner fee/rounding authority. Record only
   // GROSS probability-versus-offer differences; never label them net EV.
   if(this.#warren&&typeof facts.warrenV2YesProbability==='number'){
    facts.warrenV2GrossYesEdge=facts.warrenV2YesProbability-up;
    facts.warrenV2GrossNoEdge=1-facts.warrenV2YesProbability-down;
   }
   const baseDecision=evaluateV13Strategy({...input,upOffer:up,downOffer:down});
   const warrenPriced=this.#warren&&warren?.candidate?this.#warren.price(warren.candidate,
    {market:market.ticker,requestStartedAtMs:quote.started,receivedAtMs:quote.completed,upOffer:up,downOffer:down},observed):null;
   const warrenOk=warrenPriced?.outcome==='QUALIFIED'&&warren?.candidate;
   const decision=this.#warren&&warren?.candidate?{...baseDecision,
    signal:warrenOk?warren.candidate.signal:'PASS' as const,
    direction:warren.candidate.direction,qualifyingTrigger:Boolean(warrenOk),
    freshCross:warren.candidate.freshCrossAtObservation,
    entrySideOffer:warrenOk?warrenPriced!.referenceOffer??null:null,
    reason:warrenPriced?.reason??'warren_qualification_refused'}:baseDecision;
   auditAt=observed;audit.signal=decision.signal;audit.direction=decision.direction;
   audit.reasonDetail=decision.reason;
   // Priced observations use the post-book clock. Include the book wait in
   // every age, even when the price prevents a durable source being created.
   Object.assign(facts,{upOffer:up,downOffer:down,entryOffer:decision.entrySideOffer,candidateOffer:decision.candidateOffer,
    btcProviderAgeMs:observed-provider,btcReceiveAgeMs:observed-received,marketAgeMs:observed-fetched,
    freshCross:decision.freshCross,separation:decision.separation,qualifyingTrigger:decision.qualifyingTrigger});
   if(this.#warren&&warren?.candidate){
    const diagnostic=warrenQuoteAudit(warren.candidate,warrenPriced,up,down);
    // C52/C53's immediate-cross classifier can have no candidate here.
    // Record the actual delayed-cross side, even on a price refusal.
    facts.candidateOffer=diagnostic.candidateOffer;
    audit.outcome=diagnostic.outcome;audit.reasonCode=diagnostic.reasonCode;
   }else{
    audit.outcome="PASS";audit.reasonCode=decision.signal==="PASS"?"strategy_pass":"strategy_trigger_not_qualified";
   }
   if(!decision.qualifyingTrigger||(!this.#warren&&!decision.freshCross)||decision.entrySideOffer===null||
    (decision.signal!=="SCOUT"&&decision.signal!=="CONFIRM")||(decision.direction!=="UP"&&decision.direction!=="DOWN"))return null;
   const id=randomUUID(),account=this.#scope.accountId,ticker=market.ticker,crossing=ticker+":first";
   failureStage="source_claim";
   let priceRetryOf:string|undefined;
   if(this.priceRetryPermitted()){
    const previous=await db.query('SELECT s.id FROM public.strata_direct_entry_source s JOIN private.strata_direct_price_refusal r ON r.source_id=s.id AND r.account_id=s.account_id AND r.source_sha256=s.evidence_sha256 WHERE s.account_id=$1 AND s.crossing_key=$2 AND r.owner_user_id=$3::uuid AND r.release_sha=$4 LIMIT 2',
     [account,crossing,this.#scope.ownerId,this.#scope.worker!.releaseSha]);
    if(previous.rows.length===1)priceRetryOf=previous.rows[0].id;
   }
   const source:DirectEvaluation={id,...(priceRetryOf?{price_retry_of:priceRetryOf}:{}),evaluation_source:this.#environment==="SIMULATION"?"direct_simulation_v1":"direct_live_v1",
    execution_environment:this.#environment,market_ticker:ticker,crossing_key:crossing,
    entry_policy_version:V13_ENTRY_POLICY_VERSION,strategy_parameter_set_id:V13_CHAMPION_PARAMETER_SET.id,
    strategy_parameter_hash:V13_CHAMPION_PARAMETER_HASH,
    ...(warrenOk?{bot_strategy_id:WARREN_BOT,bot_spec_hash:WARREN_BOT_HASH,warren_crossing:warren.candidate.crossing,
      ...(warrenValuation?{warren_settlement_v2:warrenValuation}:{})}:{}),
    evaluated_at:new Date(observed).toISOString(),original_oldest_ms:oldest,market_open_ms:open,market_close_ms:close,
    ...(this.#usesBrti?{brti:btc.brti}:{}),
    btc_price:btc.price,target,signed_buffer:btc.price-target,velocity,previous_side:previousBuffer>0?"UP":previousBuffer<0?"DOWN":"AT",
    up_offer:up,down_offer:down,entry_offer:decision.entrySideOffer,signal:decision.signal,direction:decision.direction,
    qualifying_trigger:true,fresh_cross:decision.freshCross,crossing_consumed:true,position_was_open:false,feed_freshness:"current",
    btc_provider_age_ms:observed-provider,btc_receive_age_ms:observed-received,market_age_ms:observed-fetched,
    account_id:account,owner_user_id:this.#scope.ownerId,worker_pin:this.#scope.worker??null,direct_quote_evidence:quote};
   assertDirectEntryQuoteEvidence(source,observed);
   const receiptProtocol=this.classRefusalPermitted()&&!priceRetryOf;
   const last=this.#lastRefusal;
   if(receiptProtocol&&last&&last.ticker===ticker){
    // No lookup on the first-entry path. Only a prior successful COMMIT in
    // this same producer can provide the predecessor. A fresh source still
    // needs its own immutable INSERT and a new locked PREPARE.
    if(!continuous||!prior?.brti||!isCurrentDecisionBrti(prior.brti)||
       !currentCross(source,prior.brti)||!independentClassCross(last,source,prior.brti)){
     audit.outcome="BLOCKED";audit.reasonCode="crossing_already_consumed";
     audit.reasonDetail="A separate current crossing after the price refusal was not proven.";
     return null;
    }
    source.class_refusal_of=last.id;source.class_previous=prior.brti;
   }
   const unsigned:Unsigned={version:1,account,owner:this.#scope.ownerId,ticker,evaluation:id,oldest,observed,closesAt:close,
    ...(receiptProtocol?{classRefusalProtocol:"CLASS_PRICE_REFUSAL_V2" as const}:{}),
    environment:this.#environment,source,quote,...(!source.class_refusal_of&&this.priceRetryPermitted()?{priceRetryProtocol:"PRICE_REFUSAL_V1" as const}:{})};
   const receipt:Receipt={...unsigned,producerSeal:this.#seal(JSON.stringify(unsigned))};
   const bytes=JSON.stringify(receipt),sourceHash=sha(bytes);
   const r=await db.query(
    "INSERT INTO public.strata_direct_entry_source (id,account_id,market_ticker,crossing_key,observed_at,oldest_source_at,closes_at,evidence_bytes,evidence_sha256) "+
    "SELECT $1,a.id,$3,$4,$5,$6,$7,$8,$9 FROM public.v13_production_account a "+
    "WHERE a.id=$2 AND a.owner_user_id IS NOT DISTINCT FROM $10::uuid "+
    "ON CONFLICT DO NOTHING RETURNING id",
    [id,account,ticker,crossing,new Date(observed),new Date(oldest),new Date(close),bytes,sourceHash,this.#scope.ownerId]);
   if(r.rows.length!==1||r.rows[0].id!==id){
    // A duplicate V1 claim is never reused. Only the live, continuously
    // observed champion crossing can stage a different, worker-sealed key.
    // It has no durable effect until native PREPARE commits successfully.
    if(nativeOrigin&&this.#usesBrti&&this.#environment==="LIVE_OBSERVATION"&&
       !this.#warren&&!priceRetryOf&&!source.class_refusal_of&&prior.brti&&isCurrentDecisionBrti(prior.brti)&&currentCross(source,prior.brti)){
     const origin=nativeOrigin(source,prior.brti);
     if(origin){
      const successor:DirectEvaluation={...source,crossing_key:nativeKey(ticker),native_zero:origin};
      const next:Unsigned={version:1,account,owner:this.#scope.ownerId,ticker,evaluation:id,oldest,observed,
       closesAt:close,environment:this.#environment,source:successor,quote};
      this.#pendingNative={id,bytes:JSON.stringify({...next,producerSeal:this.#seal(JSON.stringify(next))})};
      audit.sourceId=id;audit.outcome="PASS";audit.reasonCode="native_terminal_zero_pending";
      return id;
     }
    }
    if(afterBlockedV2&&!source.class_refusal_of&&!source.price_retry_of&&source.fresh_cross&&continuous&&this.#scope.worker&&this.#scope.ownerId&&
      !process.env.RAILWAY_ENVIRONMENT_ID&&!process.env.RAILWAY_SERVICE_ID&&!process.env.RAILWAY_PROJECT_ID&&
      /^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/.test(process.env.V13_DISPOSABLE_DATABASE_URL??"")){
     const w=Object.freeze({kind:"V2_RECROSS_READ_ONLY"} as const);
     recrossProducerWitnesses.set(w,{sourceJson:JSON.stringify(source),prevProviderMs:prior.point.provider,prevReceivedMs:prior.point.received});
     try{afterBlockedV2(w);}catch{/* optional read-only observer cannot affect existing admission */}
    }
    audit.outcome="BLOCKED";audit.reasonCode="crossing_already_consumed";
    audit.reasonDetail="Existing immutable entry-source claim prevented a duplicate crossing.";
    return null;
   }
   audit.sourceId=id;
   const committedAt=this.#now();
   if(afterCommit&&this.#environment==='LIVE_OBSERVATION'){
    const hint:DirectCommittedMetadataSource=Object.freeze({evaluationId:id,marketTicker:ticker,evaluatedAtMs:observed,
     btcProviderAgeMs:source.btc_provider_age_ms,btcReceiveAgeMs:source.btc_receive_age_ms,marketAgeMs:source.market_age_ms,
     qualifyingTrigger:true,committedAtMs:committedAt,directSourceSha256:sourceHash,directOldestMs:oldest});
    // Only this source object can issue scheduling coordinates after its successful INSERT.
    // Public metadata cannot replace either subsequent exact custody/source read.
    this.#committedMetadata.add(hint);
    try{afterCommit(hint);}catch{/* optional scheduling cannot change the observation */}
   }
   failureStage="source_readback";
   const exact=await this.readExact(db,id,committedAt);
   audit.outcome=exact?"QUALIFIED":"BLOCKED";
   audit.reasonCode=exact?"qualifying_live_trigger":"direct_source_readback_unverified";
   if(!exact)audit.reasonDetail="The source did not pass exact readback.";
   return exact?id:null;
  }catch(e){
   audit.outcome="ERROR";audit.reasonCode=e instanceof ExactMarketExpiredDuringRead
    ?"direct_entry_exact_market_expired_during_read":liveAnalyticsFailure(e);audit.reasonDetail=null;
   Object.assign(facts,{failureStage,...(feedFailure?{
    failureFeedSource:feedFailure.source,failureFeedCause:feedFailure.cause,
    failureFeedBtcPending:feedFailure.btcPending,failureFeedMarketPending:feedFailure.marketPending,
    ...(feedFailure.throttle?{failureFeedProvider:feedFailure.throttle.provider,
     failureFeedEndpoint:feedFailure.throttle.endpoint,failureFeedThrottlePhase:feedFailure.throttle.phase,
     failureFeedCooldownRemainingMs:feedFailure.throttle.remainingMs}:{}),
   }:{} )});
   this.#prior=null;this.#points=[];this.#warren?.invalidate();this.#warrenSettlementV2?.reset();throw e;
  }finally{
   this.#running=false;
   if(this.#environment==="LIVE_OBSERVATION"&&this.#scope.ownerId&&this.#scope.worker)
    enqueueLiveDecision({...audit,...this.auditPolicy,observedBook,accountId:this.#scope.accountId,ownerId:this.#scope.ownerId,
     botId:this.#selectedBot,releaseSha:this.#scope.worker.releaseSha,observedAtMs:auditAt,stage:"OBSERVATION"});
  }
 }
 // This handoff is private to the producing process. A deserialized row
 // cannot populate it. FINAL always uses readExact and the durable FK.
 pendingNative(id:string,now:number):DirectEvaluation|null{
  const pending=this.#pendingNative;
  if(!pending||pending.id!==id)return null;
  const s=(JSON.parse(pending.bytes) as Receipt).source;
  requireProof(s.native_zero&&s.worker_pin&&nativeRecrossSelected(s.worker_pin.releaseSha)&&
    currentCross(s,s.native_zero.previous),"native_recross_staged_source_expired");
  assertDirectEntryQuoteEvidence(s,now);
  DirectEntrySource.#validatedDigests.set(s,sha(pending.bytes));
  return Object.freeze(s);
 }
 async registerNative(tx:PoolClient,source:DirectEvaluation,now:number) {
  const pending=this.#pendingNative;
  requireProof(pending&&canonical(this.pendingNative(source.id,now))===canonical(source),"native_recross_unowned_source");
  this.#pendingNative=null;
  await this.#assertDatabase(tx);
  const result=await tx.query(`INSERT INTO public.strata_direct_entry_source
    (id,account_id,market_ticker,crossing_key,observed_at,oldest_source_at,closes_at,evidence_bytes,evidence_sha256)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING RETURNING id`,
    [source.id,source.account_id,source.market_ticker,source.crossing_key,new Date(source.evaluated_at),
     new Date(source.original_oldest_ms),new Date(source.market_close_ms),pending.bytes,sha(pending.bytes)]);
  requireProof(result.rowCount===1&&canonical(await this.readExact(tx,source.id,this.#now()))===canonical(source),
    "native_recross_durable_source_mismatch");
 }
 async readExact(db:Query,id:string,now:number,
  onBrtiRefusal?:(reason:"brti_missing"|"brti_invalid"|"brti_expired")=>void,withCustody=false):Promise<DirectEvaluation|null>{
  if(!UUID.test(id)||!time(now))return null;
  const r=await this.#readSource(db,id,withCustody);
  if(r.rows.length!==1)return null;
  const row=r.rows[0],bytes=row.evidence_bytes;
  if(typeof bytes!=="string"||Buffer.byteLength(bytes)>65536||row.evidence_sha256!==sha(bytes))return null;
  try{
   const receipt=JSON.parse(bytes) as Receipt,{producerSeal,...unsigned}=receipt;
   if(typeof producerSeal!=="string"||!HASH.test(producerSeal)||!timingSafeEqual(Buffer.from(producerSeal,"hex"),Buffer.from(this.#seal(JSON.stringify(unsigned)),"hex")))return null;
   const s=receipt.source;
   if(s.class_refusal_of!==undefined||s.class_previous!==undefined){
    if(receipt.classRefusalProtocol!=="CLASS_PRICE_REFUSAL_V2"||receipt.priceRetryProtocol!==undefined||
       !this.validClassContinuation(s))return null;
   }
   if(s.price_retry_of&&(!UUID.test(s.price_retry_of)||!this.priceRetryPermitted()||receipt.priceRetryProtocol!=="PRICE_REFUSAL_V1"))return null;
   if(this.#usesBrti){
    // Take one publisher sample, exactly as isCurrentDecisionBrti does.
    // Re-querying after the abort could misclassify a gap as an expiry.
    const status=s.brti?decisionBrtiStatus(s.brti):"missing";
    if(status!=="current"){
     onBrtiRefusal?.(status==="expired"?"brti_expired":status==="invalid"?"brti_invalid":"brti_missing");
     return null;
    }
   }
   if(JSON.stringify(receipt)!==bytes||receipt.version!==1||receipt.environment!==this.#environment||
    receipt.account!==this.#scope.accountId||receipt.owner!==this.#scope.ownerId||row.owner_id!==this.#scope.ownerId||
    receipt.evaluation!==id||s.id!==id||s.execution_environment!==this.#environment||
    s.account_id!==this.#scope.accountId||s.owner_user_id!==this.#scope.ownerId||
    canonical(s.worker_pin)!==canonical(this.#scope.worker??null)||canonical(s.direct_quote_evidence)!==canonical(receipt.quote)||
    s.evaluation_source!==(this.#environment==="SIMULATION"?"direct_simulation_v1":"direct_live_v1")||
    receipt.ticker!==row.market_ticker||receipt.ticker!==s.market_ticker||s.crossing_key!==row.crossing_key||
    (s.native_zero!==undefined?
      (!s.native_zero||s.native_zero.kind!=="NATIVE_BRTI_ZERO_V1"||!this.#usesBrti||this.#environment!=="LIVE_OBSERVATION"||
       !s.worker_pin||!nativeRecrossSelected(s.worker_pin.releaseSha)||s.crossing_key!==nativeKey(s.market_ticker)||
       receipt.priceRetryProtocol!==undefined||!currentCross(s,s.native_zero.previous)):
      s.crossing_key!==s.market_ticker+":first")||!time(receipt.oldest)||!time(receipt.observed)||!time(receipt.closesAt)||
    receipt.oldest>receipt.observed||receipt.observed>now||now-receipt.oldest>AGE||now>=receipt.closesAt||
    new Date(row.oldest_source_at).getTime()!==receipt.oldest||new Date(row.observed_at).getTime()!==receipt.observed||
    new Date(row.closes_at).getTime()!==receipt.closesAt||Date.parse(s.evaluated_at)!==receipt.observed||
    s.original_oldest_ms!==receipt.oldest||s.market_close_ms!==receipt.closesAt||s.market_open_ms>receipt.oldest||s.entry_policy_version!==V13_ENTRY_POLICY_VERSION||
    s.strategy_parameter_hash!==V13_CHAMPION_PARAMETER_HASH||s.strategy_parameter_set_id!==V13_CHAMPION_PARAMETER_SET.id||
    (this.#selectedBot===WARREN_BOT?(s.bot_strategy_id!==WARREN_BOT||s.bot_spec_hash!==WARREN_BOT_HASH):s.bot_strategy_id!==undefined)||
    !s.qualifying_trigger||(!s.fresh_cross&&this.#selectedBot!==WARREN_BOT)||!s.crossing_consumed||s.position_was_open||s.feed_freshness!=="current")return null;
   assertDirectEntryQuoteEvidence(s,now);
   DirectEntrySource.#validatedDigests.set(s,row.evidence_sha256);
   return Object.freeze(s);
  }catch{return null;}
 }
 async #heldPosition(db:Query,id:string){
  const r=await db.query(
   "SELECT p.id,p.account_id,p.market,p.side,p.quantity_hundredths::text AS quantity_hundredths "+
   "FROM public.v13_production_position p JOIN public.v13_production_account a ON a.id=p.account_id "+
   "JOIN public.v13_production_intent i ON i.id=p.id AND i.account_id=p.account_id "+
   "WHERE p.id=$1 AND p.account_id=$2 AND a.owner_user_id IS NOT DISTINCT FROM $3::uuid "+
   "AND p.quantity_hundredths>0 AND i.kind='ENTRY' AND i.terminal IS TRUE",
   [id,this.#scope.accountId,this.#scope.ownerId]);
  return r.rows.length===1?r.rows[0]:null;
 }
 async captureHeld(db:Query,parentId:string,signal?:AbortSignal):Promise<string|null>{
  this.assertExecutorBinding(this.#environment==="SIMULATION"?"SIMULATION":"LIVE",this.#scope);
  requireProof(!this.#transferredPosition||parentId===this.#transferredPosition.positionId,"held_only_transferred_position_changed");
  if(this.#running)return null;this.#running=true;
  try{
   signal?.throwIfAborted();
   await this.#assertDatabase(db);
   signal?.throwIfAborted();
   const pos=await this.#heldPosition(db,parentId);
   signal?.throwIfAborted();
   if(!pos||!TICKER.test(pos.market)||!["YES","NO"].includes(pos.side)){this.#clearHeld();return null;}
   const cycle=this.#now(),deadline=AbortSignal.timeout(AGE);
   const {btc,market}=await readForwardCycleFeeds(this.feeds,pos.market,signal,deadline,undefined,!!signal);
   this.#observeBrti(btc.brti);
   signal?.throwIfAborted();
   const now=this.#now(),provider=btc.providerAt.getTime(),received=btc.receivedAt.getTime(),fetched=market.fetchedAt.getTime(),
    open=market.startsAt?.getTime(),close=market.endsAt?.getTime();
   requireProof(market.ticker===pos.market&&time(open)&&time(close)&&close-open===900000&&open<=cycle&&
    time(fetched)&&cycle<=fetched&&fetched<=now&&now-fetched<=AGE,"direct_held_market_or_feed_invalid");
   // Closure is not a strategy exit. Leave the held quantity intact for
   // authenticated settlement reconciliation; never switch to a new ticker.
   if(now>=close||market.result!==null){this.#clearHeld();return null;}
   requireProof(["open","active"].includes(market.status)&&finite(market.target)&&market.target>0&&
    finite(btc.price)&&btc.price>0&&time(provider)&&time(received)&&provider<=received&&cycle<=received&&
    [cycle,provider,received,fetched].every(x=>time(x)&&x<=now&&now-x<=AGE),"direct_held_market_or_feed_invalid");
   const point={price:btc.price,provider,received},prior=this.#heldPrior,target=market.target;
   if(prior&&prior.positionId===parentId&&prior.ticker===pos.market&&
     (prior.target!==target||prior.open!==open||prior.close!==close))throw Error("direct_held_market_identity_changed");
   const continuous=!!prior&&prior.positionId===parentId&&prior.ticker===pos.market&&
    provider>prior.point.provider&&received>prior.point.received&&
    provider-prior.point.provider<=AGE&&received-prior.point.received<=AGE;
   if(!continuous)this.#heldPoints=[];
   this.#heldPoints=[...this.#heldPoints.filter(p=>received-p.received<=30000),point].slice(-180);
   this.#heldPrior={positionId:parentId,ticker:pos.market,target,open,close,point};
   const velocity=observedVelocity(this.#heldPoints);
   requireProof(this.feeds.book,"direct_held_book_missing");
   const bookSignal=signal?AbortSignal.any([signal,deadline]):deadline;
   const book=signal?await joinAbortableProtectiveRead(bookSignal,()=>this.feeds.book!(pos.market,bookSignal)):
    await this.feeds.book(pos.market,bookSignal);
   const observed=this.#now();deadline.throwIfAborted();signal?.throwIfAborted();
   const quote=top(book,pos.market,cycle,observed,pos.side as "YES"|"NO"),oldest=Math.min(cycle,provider,received,fetched,quote.started);
   requireProof(observed-oldest<=AGE&&oldest>=open&&observed<close,"direct_held_original_source_expired");
   const up=quote.noBid?(10000-quote.noBid)/10000:null,down=quote.yesBid?(10000-quote.yesBid)/10000:null;
   // A first held observation cannot infer historical velocity. The approved
   // wrong-side recross rule remains eligible from current evidence alone.
   const input={marketTicker:pos.market,btcPrice:btc.price,target:market.target,previousBuffer:null,velocity,
    upOffer:up,downOffer:down,freshness:"current" as const,position:{status:"open" as const,direction:pos.side==="YES"?"up" as const:"down" as const}};
   const decision=evaluateV13Strategy(input);
   if(decision.signal!=="EXIT"||!decision.positionExitReason)return null;
   const id=randomUUID(),source:DirectHeldEvaluation={id,evaluation_source:this.#environment==="SIMULATION"?"direct_held_simulation_v1":"direct_held_live_v1",execution_environment:this.#environment,
    position_id:parentId,account_id:this.#scope.accountId,owner_user_id:this.#scope.ownerId,worker_pin:this.#scope.worker??null,
    market_ticker:pos.market,side:pos.side,quantity_hundredths:pos.quantity_hundredths,
    strategy_parameter_set_id:V13_CHAMPION_PARAMETER_SET.id,strategy_parameter_hash:V13_CHAMPION_PARAMETER_HASH,
    evaluated_at:new Date(observed).toISOString(),original_oldest_ms:oldest,market_close_ms:close,
    ...(this.#usesBrti?{brti:btc.brti}:{}),
    btc_price:btc.price,target:market.target,signed_buffer:btc.price-market.target,velocity,up_offer:up,down_offer:down,feed_freshness:"current",
    btc_provider_age_ms:observed-provider,btc_receive_age_ms:observed-received,market_age_ms:observed-fetched};
   const unsigned={version:1 as const,account:this.#scope.accountId,owner:this.#scope.ownerId,source,quote};
   const receipt:HeldReceipt={...unsigned,producerSeal:this.#seal(JSON.stringify(unsigned))};
   const bytes=JSON.stringify(receipt);
   // The existing financial audit journal holds the exact sealed bytes. JSONB
   // key reordering cannot change the receipt digest because bytes are a string.
   signal?.throwIfAborted();
   await db.query("INSERT INTO public.v13_production_observation(id,account_id,kind,payload,digest) "+
    "VALUES($1,$2,$3,$4,$5)",
    [id,this.#scope.accountId,this.#environment==="SIMULATION"?"DIRECT_HELD_SIMULATION_V1":"DIRECT_HELD_LIVE_V1",JSON.stringify({bytes}),sha(bytes)]);
   signal?.throwIfAborted();
   const result=await this.readHeldExact(db,id,parentId,this.#now());
   signal?.throwIfAborted();
   return result?id:null;
  }catch(e){this.#clearHeld();throw e;}finally{this.#running=false;}
 }
 async readHeldExact(db:Query,id:string,parentId:string,now:number):Promise<DirectHeldEvaluation|null>{
  return this.#readHeld(db,id,parentId,now,false);
 }
 /** Distinguish authentic expired evidence from corruption at the locked
  * signed-exit fence. Never grants send permission: the caller must enforce
  * the remaining lifetime at the actual transport boundary. */
 async verifyHeldForFinalFence(db:Query,id:string,parentId:string,now:number,expected:unknown):Promise<boolean|"brti_expired">{
  const source=await this.#readHeld(db,id,parentId,now,true);
  if(!source||canonical(source)!==canonical(expected))return false;
  // Expiry is a terminal local refusal, never an authorization to POST.
  if(this.#usesBrti){
   const status=source.brti?decisionBrtiStatus(source.brti):"invalid";
   return status==="expired"?"brti_expired":status==="current";
  }
  return true;
 }
 async #readHeld(db:Query,id:string,parentId:string,now:number,allowExpired:boolean):Promise<DirectHeldEvaluation|null>{
  this.assertExecutorBinding(this.#environment==="SIMULATION"?"SIMULATION":"LIVE",this.#scope);
  if(!UUID.test(id)||!time(now)||(this.#transferredPosition&&parentId!==this.#transferredPosition.positionId))return null;
  await this.#assertDatabase(db,allowExpired);
  const pos=await this.#heldPosition(db,parentId);
  if(!pos)return null;
  const r=await db.query("SELECT payload,digest FROM public.v13_production_observation WHERE id=$1 AND account_id=$2 "+
   "AND kind=$3 FOR SHARE",[id,this.#scope.accountId,this.#environment==="SIMULATION"?"DIRECT_HELD_SIMULATION_V1":"DIRECT_HELD_LIVE_V1"]);
  const row=r.rows[0],bytes=row?.payload?.bytes;
  if(r.rows.length!==1||typeof bytes!=="string"||Buffer.byteLength(bytes)>65536||sha(bytes)!==row.digest)return null;
  try{
   const receipt=JSON.parse(bytes) as HeldReceipt,{producerSeal,...unsigned}=receipt,s=receipt.source;
   if(!HASH.test(producerSeal)||!timingSafeEqual(Buffer.from(producerSeal,"hex"),Buffer.from(this.#seal(JSON.stringify(unsigned)),"hex")))return null;
   // The locked final fence may classify an authentic expired event as no-send.
   // Ordinary held reads still require a current event. Lost generation,
   // continuity, delivery identity or a mutated receipt always fails closed.
   if(this.#usesBrti&&(!s.brti||(allowExpired?decisionBrtiStatus(s.brti)==="invalid":!isCurrentDecisionBrti(s.brti))))return null;
   if(JSON.stringify(receipt)!==bytes||receipt.version!==1||receipt.account!==this.#scope.accountId||receipt.owner!==this.#scope.ownerId||
    s.id!==id||s.position_id!==parentId||s.account_id!==this.#scope.accountId||s.market_ticker!==pos.market||s.side!==pos.side||
    s.quantity_hundredths!==pos.quantity_hundredths||s.owner_user_id!==this.#scope.ownerId||
    canonical(s.worker_pin)!==canonical(this.#scope.worker??null)||
    s.evaluation_source!==(this.#environment==="SIMULATION"?"direct_held_simulation_v1":"direct_held_live_v1")||s.execution_environment!==this.#environment||
    s.strategy_parameter_hash!==V13_CHAMPION_PARAMETER_HASH||s.strategy_parameter_set_id!==V13_CHAMPION_PARAMETER_SET.id||
    s.feed_freshness!=="current"||!time(s.original_oldest_ms)||!time(s.market_close_ms)||!time(Date.parse(s.evaluated_at))||
    s.original_oldest_ms>Date.parse(s.evaluated_at)||Date.parse(s.evaluated_at)>now||Date.parse(s.evaluated_at)>=s.market_close_ms||
    (!allowExpired&&(now-s.original_oldest_ms>AGE||now>=s.market_close_ms)))return null;
   const decision=evaluateV13Strategy({marketTicker:s.market_ticker,btcPrice:s.btc_price,target:s.target,previousBuffer:null,
    velocity:s.velocity,upOffer:s.up_offer,downOffer:s.down_offer,freshness:"current",position:{status:"open",direction:s.side==="YES"?"up":"down"}});
   return decision.signal==="EXIT"&&decision.positionExitReason?Object.freeze(s):null;
  }catch{return null;}
 }

}
