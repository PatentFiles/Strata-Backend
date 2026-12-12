/** Streaming counterfactual replay. No HTTP, signer, database or order imports. */
import {compareStudyCohort} from './cohort';
import {evaluateV13Strategy} from '@workspace/v13-strategy';
import {marketStrikeEvidence} from '../../rolloverStrikeDiagnostics';
import {ChampionWarrenResearch,type ResearchResult} from '../championWarrenResearch';
import type {WarrenObservation} from '../warrenBuffett';
import {OrderBooks,copyBook,freshBook,offers,visible,bestBid,type Book} from './book';
import {VARIANTS,WINDOW_MS,SOURCE_MAX_AGE_MS,parseExperiment,parseEvent,parseFees,feesCurrent,fillCash,
 digest,integer,label,object,money,reject,TICKER,type CaptureEvent,type Experiment,type FeeTerms,type FeeMode,type Side,type Variant} from './schema';

type Market={ticker:string;target:number|null;openMs:number;closeMs:number;observedAtMs:number;
 firstMetadataAtMs:number;firstBtcAtMs:number|null;lastBtcAtMs:number|null;firstSnapshotAtMs:number|null;lastBookSourceMs:number|null;
 invalid:Set<string>;feeInvalid:Map<FeeMode,Set<string>>;result?:Side;settledAtMs?:number};
type Btc={price:number;providerAtMs:number;receivedAtMs:number;availableAtMs:number};
type Position={market:string;side:Side;quantity:number;lane:'C52_C53'|'WARREN_DELAYED';entryAtMs:number;exitIntent:boolean};
type Intent={action:'BUY'|'SELL';market:string;side:Side;quantity:number;limitTick:number;dueMs:number;
 decisionAtMs:number;observation:WarrenObservation;book:Book;fee:FeeTerms;feeVersion:string;
 lane:'C52_C53'|'WARREN_DELAYED';signal?:'SCOUT'|'CONFIRM';expiresAtMs:number};
type MarketResult={market:string;lane:string|null;signalAtMs:number|null;entryAtMs:number|null;entrySide:Side|null;
 attempted:number;zeroFills:number;partialFills:number;entryHundredths:number;exitHundredths:number;
 cashDelta:bigint;fees:bigint;rounding:bigint;reasons:Map<string,number>;lastExitAtMs:number|null};
type PrepareProbe={at:number;planned:Intent};
type PriceWatch={refusedAt:number;original:Intent;refusedBook:Book};
type Lane={id:string;variant:Variant;mode:FeeMode;latencyMs:number;cash:bigint;
 preparePolicy:'BASELINE'|'CONTROL'|'RECONSIDER';probe:PrepareProbe|null;watch:PriceWatch|null;
 models:Map<string,ChampionWarrenResearch>;position:Position|null;pending:Intent|null;
 spent:Map<string,number>;results:Map<string,MarketResult>;separateFeeInvalid:Map<string,Set<string>>};
const count=(m:Map<string,number>,key:string)=>m.set(key,(m.get(key)??0)+1);
const feeVersion=(f:FeeTerms)=>digest({market:f.market,mode:f.mode,publicationDigest:f.publicationDigest,
 entryRatePpm:f.entryRatePpm,exitRatePpm:f.exitRatePpm,entryMultiplierPpm:f.entryMultiplierPpm,
 exitMultiplierPpm:f.exitMultiplierPpm,settlementFeeMicrosPerHundredth:f.settlementFeeMicrosPerHundredth,rounding:f.rounding});
const isoDay=(ms:number)=>new Date(ms).toISOString().slice(0,10);

export class MatchedReplay {
 readonly experiment:Experiment;
 readonly books=new OrderBooks();
 private markets=new Map<string,Market>();
 private feeTerms=new Map<string,FeeTerms>();
 private lanes:Lane[]=[];
 private latestBtc:Btc|null=null;
 private history:WarrenObservation[]=[];
 private latestObservation:WarrenObservation|null=null;
 private velocity:number|null=null;
 private previousBuffer:number|null=null;
 private seq=0;private lastAt=0;private lastMono=0n;private firstClock:{wall:number;mono:bigint}|null=null;
 private started=false;private ended=false;
 private sessionProblems=new Set<string>();
 private pendingMarketProblems=new Map<string,Set<string>>();
 private metrics={events:0,btcSamples:0,duplicateBtcTimestamps:0,btcSamplingGapsOverFiveSeconds:0,
  maximumBtcReceiptGapMs:0,maximumBtcSourceAgeMs:0,maximumIngestionDelayMs:0,
  maximumRestRoundTripMs:0,sequenceOrBookFailures:0};
 constructor(raw:unknown){
  this.experiment=parseExperiment(raw);
  for(const mode of ['REVIEWED','DURABLE'] as const)for(const latencyMs of this.experiment.latencyMs){
   const add=(variant:Variant,preparePolicy:Lane['preparePolicy'])=>this.lanes.push({
    id:`${mode}/${latencyMs}/${variant}${preparePolicy==='BASELINE'?'':'/PREPARE_'+preparePolicy}`,
    variant,mode,latencyMs,cash:money(this.experiment.initialCashMicros),preparePolicy,probe:null,watch:null,
    models:new Map(),position:null,pending:null,spent:new Map(),results:new Map(),separateFeeInvalid:new Map()});
   for(const variant of VARIANTS)add(variant,'BASELINE');
   add(this.experiment.primaryVariant,'CONTROL');add(this.experiment.primaryVariant,'RECONSIDER');
  }
 }
 private result(lane:Lane,market:string):MarketResult {
  let r=lane.results.get(market);
  if(!r){r={market,lane:null,signalAtMs:null,entryAtMs:null,entrySide:null,attempted:0,zeroFills:0,partialFills:0,
   entryHundredths:0,exitHundredths:0,cashDelta:0n,fees:0n,rounding:0n,reasons:new Map(),lastExitAtMs:null};lane.results.set(market,r);}
  return r;
 }
 private invalidate(ticker:string,reason:string){
  const market=this.markets.get(ticker);
  if(market)market.invalid.add(reason);
  else {let issues=this.pendingMarketProblems.get(ticker);if(!issues){issues=new Set();this.pendingMarketProblems.set(ticker,issues);}issues.add(reason);}
 }
 private invalidateActive(reason:string,now:number){
  for(const market of this.markets.values())if(market.openMs<=now&&now<market.closeMs)this.invalidate(market.ticker,reason);
  this.history=[];this.latestObservation=null;this.velocity=null;
  for(const lane of this.lanes){lane.models.clear();lane.probe=null;lane.watch=null;if(lane.pending?.action==='BUY')lane.pending=null;}
 }
 private feeFailure(market:Market,lane:Lane,reason:string){
  if(lane.preparePolicy!=='BASELINE'){
   let problems=lane.separateFeeInvalid.get(market.ticker);
   if(!problems){problems=new Set();lane.separateFeeInvalid.set(market.ticker,problems);}problems.add(reason);return;
  }
  let problems=market.feeInvalid.get(lane.mode);if(!problems){problems=new Set();market.feeInvalid.set(lane.mode,problems);}problems.add(reason);
 }
 private feeProblems(m:Market,lane:Lane){
  return lane.preparePolicy==='BASELINE'?m.feeInvalid.get(lane.mode):lane.separateFeeInvalid.get(m.ticker);
 }
 push(raw:unknown):void {
  const e=parseEvent(raw);
  if(this.ended)reject('EVENT_AFTER_END');
  if(e.seq!==this.seq+1)reject('JOURNAL_SEQUENCE_GAP');
  const mono=BigInt(e.monotonicNs);
  if(e.availableAtMs<this.lastAt||mono<this.lastMono)reject('CAPTURE_CLOCK_REGRESSION');
  if(!this.firstClock)this.firstClock={wall:e.availableAtMs,mono};
  const wallElapsed=e.availableAtMs-this.firstClock.wall;
  const monoElapsed=Number((mono-this.firstClock.mono)/1_000_000n);
  if(Math.abs(wallElapsed-monoElapsed)>250)this.sessionProblems.add('CAPTURE_WALL_CLOCK_JUMP');
  // A due order is evaluated BEFORE an event arriving at that same millisecond.
  // Future depth/fees/prices can therefore never improve an earlier execution.
  this.dispatchDue(e.availableAtMs);
  this.seq=e.seq;this.lastAt=e.availableAtMs;this.lastMono=mono;this.metrics.events++;
  this.metrics.maximumIngestionDelayMs=Math.max(this.metrics.maximumIngestionDelayMs,e.availableAtMs-e.receivedAtMs);
  if(e.requestStartedAtMs!==undefined)this.metrics.maximumRestRoundTripMs=Math.max(this.metrics.maximumRestRoundTripMs,e.receivedAtMs-e.requestStartedAtMs);
  if(e.kind==='START'){
   if(this.started||e.seq!==1||e.payload.experimentDigest!==digest(this.experiment)||e.payload.ordersEnabled!==false)
    reject('CAPTURE_EXPERIMENT_BINDING_INVALID');
   if(e.payload.sourceCommit!==this.experiment.baseCommit)reject('CAPTURE_SOURCE_COMMIT_MISMATCH');
   if(e.payload.btcSource!=='COINBASE_EXCHANGE_BTC_USD_TICKER')reject('BTC_SOURCE_MISMATCH');
   if(e.payload.datasetKind!==this.experiment.datasetKind)reject('DATASET_KIND_MISMATCH');
   this.started=true;return;
  }
  if(!this.started)reject('CAPTURE_START_REQUIRED');
  if(e.kind==='END'){
   if(e.payload.eventCount!==e.seq-1)reject('CAPTURE_END_COUNT_MISMATCH');
   if(e.payload.complete!==true)this.sessionProblems.add('CAPTURE_INCOMPLETE');
   if(e.availableAtMs<this.experiment.captureEndMs)this.sessionProblems.add('CAPTURE_TAIL_MISSING');
   this.ended=true;return;
  }
  if(e.kind==='GAP'){
   const reason=label(e.payload.reason);
   if(e.payload.market!==undefined)this.invalidate(label(e.payload.market,TICKER),reason);
   else this.invalidateActive(reason,e.availableAtMs);
   this.books.invalidateAll();return;
  }
  if(e.kind==='WS'){
   const update=this.books.apply(e.payload,e.receivedAtMs,e.availableAtMs);
   for(const ticker of update.invalidated)this.invalidate(ticker,update.reason??'BOOK_INVALID');
   if(update.reason){this.metrics.sequenceOrBookFailures++;if(!update.invalidated.length)this.invalidateActive(update.reason,e.availableAtMs);}
   if(update.market){const market=this.markets.get(update.market),book=this.books.books.get(update.market);
    if(market&&book){
     if(market.firstSnapshotAtMs===null)market.firstSnapshotAtMs=book.firstSnapshotAtMs;
     // A feed that goes silent without an explicit disconnect is still missing evidence.
     // Post-close updates may not repair a missing tail. Pre-open silence outside the window is immaterial.
     if(e.availableAtMs<=market.closeMs){
      if(e.availableAtMs>=market.openMs&&market.lastBookSourceMs!==null&&e.availableAtMs-Math.max(market.openMs,market.lastBookSourceMs)>SOURCE_MAX_AGE_MS)
       this.invalidate(market.ticker,'BOOK_FRESHNESS_GAP');
      market.lastBookSourceMs=book.providerAtMs;
     }
    }}
   this.retryProtectiveExits(e.availableAtMs);return;
  }
  if(e.kind==='MARKET'){this.marketEvent(e);return;}
  if(e.kind==='FEE'){
   const terms=parseFees(e.payload,e.availableAtMs);
   if(this.experiment.datasetKind==='EMPIRICAL'&&terms.provenance==='SYNTHETIC')reject('SYNTHETIC_FEES_IN_EMPIRICAL_CAPTURE');
   this.feeTerms.set(terms.market+':'+terms.mode,terms);
   this.settle(e.availableAtMs);this.retryProtectiveExits(e.availableAtMs);return;
  }
  this.btcEvent(e);
 }
 private marketEvent(e:CaptureEvent){
  if(e.payload.source!=='KALSHI_EXACT_MARKET')reject('MARKET_SOURCE_MISMATCH');
  const raw=object(e.payload.market),ticker=label(raw.ticker,TICKER);
  if(raw.market_type!=='binary')reject('NON_BINARY_MARKET');
  const openMs=Date.parse(String(raw.open_time)),closeMs=Date.parse(String(raw.close_time));
  integer(openMs,1);integer(closeMs,openMs+WINDOW_MS,openMs+WINDOW_MS);
  const strike=marketStrikeEvidence(raw),target=strike.valid?strike.value:null;
  let m=this.markets.get(ticker);
  if(!m){m={ticker,target,openMs,closeMs,observedAtMs:e.receivedAtMs,firstMetadataAtMs:e.availableAtMs,
   firstBtcAtMs:null,lastBtcAtMs:null,lastBookSourceMs:this.books.books.get(ticker)?.providerAtMs??null,firstSnapshotAtMs:this.books.books.get(ticker)?.firstSnapshotAtMs??null,
   invalid:new Set(this.pendingMarketProblems.get(ticker)),feeInvalid:new Map()};this.markets.set(ticker,m);}
  else {
   if(m.openMs!==openMs||m.closeMs!==closeMs||(m.target!==null&&target!==null&&m.target!==target))this.invalidate(ticker,'MARKET_IDENTITY_CHANGED');
   if(target!==null)m.target=target;m.observedAtMs=e.receivedAtMs;
  }
  // Determined is not settled. A final exact-market result and settlement time
  // are mandatory; no inference from BTC, last trade or a favorable future bid.
  if(raw.status==='finalized'&&(raw.result==='yes'||raw.result==='no')){
   const settled=Date.parse(String(raw.settlement_ts));
   if(!Number.isSafeInteger(settled)||settled<closeMs||settled>e.receivedAtMs)this.invalidate(ticker,'SETTLEMENT_TIMESTAMP_INVALID');
   else if(m.result&&m.result!==raw.result)this.invalidate(ticker,'SETTLEMENT_RESULT_CHANGED');
   else {m.result=raw.result;m.settledAtMs=e.availableAtMs;}
  }
  this.settle(e.availableAtMs);
 }
 private btcEvent(e:CaptureEvent){
  if(e.kind!=='BTC'||e.payload.source!=='COINBASE_EXCHANGE_BTC_USD_TICKER')reject('BTC_SOURCE_MISMATCH');
  const price=Number(e.payload.price),providerAtMs=integer(e.payload.providerAtMs,1,e.receivedAtMs);
  if(typeof e.payload.price!=='string'||!/^\d+(?:\.\d{1,8})?$/.test(e.payload.price)||!Number.isFinite(price)||price<=0)reject('BTC_PRICE_INVALID');
  const prior=this.latestBtc;
  this.metrics.btcSamples++;
  this.metrics.maximumBtcSourceAgeMs=Math.max(this.metrics.maximumBtcSourceAgeMs,e.availableAtMs-providerAtMs);
  if(prior){const gap=e.receivedAtMs-prior.receivedAtMs;
   if(gap<0)reject('BTC_RECEIPT_ORDER_INVALID');
   this.metrics.maximumBtcReceiptGapMs=Math.max(this.metrics.maximumBtcReceiptGapMs,gap);
   if(providerAtMs===prior.providerAtMs)this.metrics.duplicateBtcTimestamps++;
   if(gap>SOURCE_MAX_AGE_MS){this.metrics.btcSamplingGapsOverFiveSeconds++;
    for(const m of this.markets.values())if(m.closeMs>prior.receivedAtMs&&m.openMs<e.receivedAtMs)this.invalidate(m.ticker,'BTC_SAMPLING_GAP');}
  }
  this.latestBtc={price,providerAtMs,receivedAtMs:e.receivedAtMs,availableAtMs:e.availableAtMs};
  const active=[...this.markets.values()].filter(m=>m.openMs<=e.availableAtMs&&e.availableAtMs<m.closeMs);
  if(active.length>1){for(const m of active)this.invalidate(m.ticker,'AMBIGUOUS_ACTIVE_MARKET');return;}
  const m=active[0];if(!m||m.target===null)return;
  m.firstBtcAtMs??=e.receivedAtMs;m.lastBtcAtMs=e.receivedAtMs;
  const o:WarrenObservation={market:m.ticker,target:m.target,btc:price,openMs:m.openMs,closeMs:m.closeMs,
   nowMs:e.availableAtMs,providerAtMs,receivedAtMs:e.receivedAtMs,marketObservedAtMs:m.observedAtMs};
  const previous=this.latestObservation;
  const continuous=previous?.market===o.market&&o.providerAtMs>previous.providerAtMs&&o.receivedAtMs>previous.receivedAtMs&&
   o.providerAtMs-previous.providerAtMs<=5_000&&o.receivedAtMs-previous.receivedAtMs<=5_000;
  if(!continuous)this.history=[];
  this.previousBuffer=previous?.market===o.market?previous.btc-o.target:null;
  this.history=[...this.history.filter(p=>o.receivedAtMs-p.receivedAtMs<=30_000),o].slice(-180);
  const first=this.history[0]!;
  this.velocity=o.receivedAtMs>first.receivedAtMs?(o.btc-first.btc)*60_000/(o.receivedAtMs-first.receivedAtMs):null;
  this.latestObservation=o;
  if(e.availableAtMs-providerAtMs>5_000)this.invalidate(m.ticker,'BTC_SOURCE_STALE');
  if(e.availableAtMs-m.observedAtMs>5_000)this.invalidate(m.ticker,'MARKET_METADATA_STALE');
  for(const lane of this.lanes){
   if(lane.position?.market===m.ticker){
    if(this.currentObservationFresh(o.nowMs)){
     const decision=evaluateV13Strategy({marketTicker:m.ticker,btcPrice:o.btc,target:o.target,previousBuffer:this.previousBuffer,
      velocity:this.velocity,upOffer:null,downOffer:null,freshness:'current',position:{status:'open',direction:lane.position.side==='yes'?'up':'down'}});
     if(decision.signal==='EXIT')lane.position.exitIntent=true;
    }
    continue;
   }
   // A temporarily reversed crossing cannot be recovered just because the
   // latest tick is on the original side when PREPARE or wire becomes due.
   // Observe intermediate ticks in the two shadow lanes without running
   // their classifier or creating another simulated order.
   if(lane.preparePolicy!=='BASELINE'){
    const checking=lane.probe?.planned??lane.pending;
    if(checking?.action==='BUY'&&checking.lane==='WARREN_DELAYED'&&
      (!continuous||!this.currentObservationFresh(o.nowMs)||o.market!==checking.market||
       o.openMs!==checking.observation.openMs||o.closeMs!==checking.observation.closeMs||o.target!==checking.observation.target||
       (checking.side==='yes'?o.btc<=o.target:o.btc>=o.target))){
     count(this.result(lane,checking.market).reasons,lane.probe?'SHADOW_PREPARE_CROSSING_INVALIDATED':'SHADOW_WIRE_CROSSING_INVALIDATED');
     lane.probe=null;lane.pending=null;
     continue;
    }
   }
   if(lane.position||lane.pending||lane.probe||o.nowMs>=this.experiment.captureEndMs)continue;
   if(lane.watch){this.reconsider(lane,m,o,continuous);continue;}
   let model=lane.models.get(m.ticker);
   if(!model){model=new ChampionWarrenResearch(lane.variant==='CHAMPION'?'CHAMPION_ONLY':'COMBINED',{
    persistentDelayed:lane.variant==='PERSISTENT_DELAYED',
    momentumPolicy:lane.variant.startsWith('CLEAR')?'CLEAR':'RETAIN',
    delayedSignals:lane.variant.endsWith('CONFIRM_ONLY')?'CONFIRM_ONLY':'ALL',includeExpiryReceipt:true});lane.models.set(m.ticker,model);}
   const observed=model.observe(o);
   if(observed.status!=='BOOK_REQUIRED'){
    if(observed.reason==='AWAITING_PERSISTENT_SEPARATION')count(this.result(lane,m.ticker).reasons,observed.reason);
    continue;
   }
   const book=this.books.books.get(m.ticker),quote=book&&freshBook(book,o.nowMs)?offers(book):null;
   const matched=model.priceReconstructedBook(book&&quote?{...quote,market:m.ticker,providerAtMs:book.providerAtMs,
    receivedAtMs:book.receivedAtMs,availableAtMs:book.availableAtMs}:null,o.nowMs);
   if(matched.status==='SHADOW_MATCH'&&book)this.enter(lane,m,o,book,matched);
   else count(this.result(lane,m.ticker).reasons,matched.reason??matched.status);
  }
  this.retryProtectiveExits(e.availableAtMs);
 }
 private currentObservationFresh(now:number):boolean {
  const o=this.latestObservation;if(!o)return false;
  return now<o.closeMs&&[o.providerAtMs,o.receivedAtMs,o.marketObservedAtMs,o.nowMs].every(t=>t<=now&&now-t<=5_000);
 }
 private enter(lane:Lane,m:Market,o:WarrenObservation,book:Book,match:ResearchResult,reconsideration=false){
  const r=this.result(lane,m.ticker);r.signalAtMs=o.nowMs;r.lane=match.lane??null;
  if(m.invalid.size||m.openMs<this.experiment.captureStartMs||m.closeMs>this.experiment.captureEndMs||
   m.firstSnapshotAtMs===null||m.firstSnapshotAtMs>m.openMs){count(r.reasons,'EXCLUDED_MARKET_WINDOW');return;}
  if(!match.direction||!match.signal||match.offer===undefined||!match.lane)reject('RESEARCH_MATCH_INCOMPLETE');
  const fee=this.feeTerms.get(m.ticker+':'+lane.mode);
  if(!feesCurrent(fee,o.nowMs)){this.feeFailure(m,lane,'ENTRY_FEE_EVIDENCE_MISSING_OR_STALE');count(r.reasons,'FEE_UNAVAILABLE');return;}
  const side:Side=match.direction==='UP'?'yes':'no',tick=Math.round(match.offer*10_000);
  if(tick>(match.signal==='SCOUT'?5_200:5_300)||tick<1)reject('ENTRY_CAP_INVARIANT');
  const levels=visible(book,side,'BUY',tick);
  const capacity=levels.reduce((sum,l)=>sum+Math.floor(l.quantityHundredths*this.experiment.liquidityHaircutPpm/1_000_000),0);
  let maximumUnitCash=0n;
  for(const level of levels){const cost=fillCash(fee,'BUY',level.tick,1).cashMicros;if(cost>maximumUnitCash)maximumUnitCash=cost;}
  const grossContracts=money(this.experiment.stakeMicros)/(BigInt(tick)*100n);
  const cashContracts=maximumUnitCash>0n?lane.cash/(maximumUnitCash*100n):0n;
  const contracts=Math.min(Number(grossContracts),Number(cashContracts),Math.floor(capacity/100));
  if(contracts<1){count(r.reasons,'NO_WHOLE_CONTRACT_WITHIN_DEPTH_AND_CASH');r.zeroFills++;return;}
  const planned:Intent={action:'BUY',market:m.ticker,side,quantity:contracts*100,limitTick:tick,dueMs:o.nowMs+lane.latencyMs,
   decisionAtMs:o.nowMs,observation:o,book:copyBook(book),fee,feeVersion:feeVersion(fee),lane:match.lane,
   signal:match.signal,expiresAtMs:Math.min(m.closeMs,match.expiresAtMs??m.closeMs)};
  if(lane.preparePolicy!=='BASELINE'&&match.lane==='WARREN_DELAYED')
   lane.probe={at:o.nowMs+Math.floor(lane.latencyMs/2),planned};
  else lane.pending=planned;
  if(reconsideration)count(r.reasons,'SHADOW_REQUALIFIED');
 }
 private originalFresh(i:Intent,now:number){
  const o=i.observation;
  return now<i.expiresAtMs&&freshBook(i.book,now)&&[o.nowMs,o.providerAtMs,o.receivedAtMs,o.marketObservedAtMs]
   .every(t=>t<=now&&now-t<=SOURCE_MAX_AGE_MS);
 }
 private sameSignal(i:Intent,o:WarrenObservation){
  const buffer=o.btc-o.target,separation=Math.abs(buffer);
  return o.market===i.market&&o.target===i.observation.target&&o.openMs===i.observation.openMs&&o.closeMs===i.observation.closeMs&&
   this.velocity!==null&&(i.side==='yes'?buffer>0&&this.velocity>0:buffer<0&&this.velocity<0)&&
   (i.signal==='SCOUT'?separation>=8&&separation<=15:separation>=20);
 }
 private prepare(lane:Lane,probe:PrepareProbe){
  const {planned:i,at}=probe,m=this.markets.get(i.market),book=this.books.books.get(i.market),o=this.latestObservation;
  const record=(reason:string)=>{count(this.result(lane,i.market).reasons,reason);};
  const fee=this.feeTerms.get(i.market+':'+lane.mode);
  const q=freshBook(book,at)?offers(book):null;
  if(!m||m.invalid.size||lane.pending||lane.position||!o||!book||!q||!this.currentObservationFresh(at)||
   !this.originalFresh(i,at)||!this.sameSignal(i,o)||book.connection!==i.book.connection||book.sid!==i.book.sid)
   return record('SHADOW_PREPARE_INELIGIBLE');
  if(!feesCurrent(fee,at)||feeVersion(fee)!==i.feeVersion){this.feeFailure(m,lane,'SHADOW_PREPARE_FEES_UNVERIFIED');return record('SHADOW_PREPARE_FEES_UNVERIFIED');}
  const askTick=Math.round((i.side==='yes'?q.upOffer:q.downOffer)*10000);
  if(askTick<=i.limitTick){lane.pending=i;return;}
  record('SHADOW_PREPARE_PRICE_ONLY');
  if(lane.preparePolicy==='RECONSIDER'&&!this.result(lane,i.market).reasons.has('SHADOW_REQUALIFIED'))
   lane.watch={refusedAt:at,original:i,refusedBook:copyBook(book)};
 }
 private reconsider(lane:Lane,m:Market,o:WarrenObservation,continuous:boolean|undefined){
  const w=lane.watch!,i=w.original,record=(reason:string)=>count(this.result(lane,i.market).reasons,reason);
  const close=(reason:string)=>{lane.watch=null;record(reason);};
  if(!continuous||m.invalid.size||!this.originalFresh(i,o.nowMs)||!this.currentObservationFresh(o.nowMs)||!this.sameSignal(i,o))
   return close('SHADOW_WATCH_CLOSED_SIGNAL_OR_FRESHNESS');
  if(o.nowMs<=w.refusedAt)return;
  const book=this.books.books.get(m.ticker),q=freshBook(book,o.nowMs)?offers(book):null;
  if(!book||!q||book.connection!==w.refusedBook.connection||book.sid!==w.refusedBook.sid)
   return close('SHADOW_WATCH_CLOSED_BOOK');
  const c=evaluateV13Strategy({marketTicker:m.ticker,btcPrice:o.btc,target:o.target,previousBuffer:this.previousBuffer,
   velocity:this.velocity,...q,freshness:'current',position:null});
  if(c.freshCross&&c.qualifyingTrigger)return close('SHADOW_WATCH_CLOSED_CHAMPION_PRIORITY');
  const fee=this.feeTerms.get(m.ticker+':'+lane.mode);
  if(!feesCurrent(fee,o.nowMs)||feeVersion(fee)!==i.feeVersion){this.feeFailure(m,lane,'SHADOW_WATCH_CLOSED_FEE');return close('SHADOW_WATCH_CLOSED_FEE');}
  if(book.seq<=w.refusedBook.seq||book.receivedAtMs<=w.refusedAt||o.receivedAtMs<=w.refusedAt||
   o.providerAtMs<=i.observation.providerAtMs||fee.marketVerifiedAtMs<=i.fee.marketVerifiedAtMs)return;
  const ask=i.side==='yes'?q.upOffer:q.downOffer;
  if(Math.round(ask*10000)>i.limitTick)return;
  lane.watch=null;
  // Preserve the original sealed signal clock at PREPARE and wire too.
  const expiresAtMs=Math.min(i.expiresAtMs,Math.min(i.observation.nowMs,i.observation.providerAtMs,i.observation.receivedAtMs,
   i.observation.marketObservedAtMs,i.book.providerAtMs,i.book.receivedAtMs)+SOURCE_MAX_AGE_MS+1);
  this.enter(lane,m,o,book,{status:'SHADOW_MATCH',executionAuthority:'NONE',lane:'WARREN_DELAYED',
   direction:i.side==='yes'?'UP':'DOWN',signal:i.signal,offer:ask,expiresAtMs},true);
 }
 private retryProtectiveExits(now:number){
  if(!this.currentObservationFresh(now))return;
  for(const lane of this.lanes){
   const pos=lane.position;if(!pos?.exitIntent||lane.pending)continue;
   const m=this.markets.get(pos.market),o=this.latestObservation,book=this.books.books.get(pos.market);
   if(!m||!o||o.market!==pos.market||!freshBook(book,now))continue;
   // #450 compatibility: only the held side needs executable exit depth.
   const bid=bestBid(book,pos.side);if(bid===null)continue;
   const fee=this.feeTerms.get(pos.market+':'+lane.mode);
   if(!feesCurrent(fee,now)){this.feeFailure(m,lane,'EXIT_FEE_EVIDENCE_MISSING_OR_STALE');continue;}
   lane.pending={action:'SELL',market:pos.market,side:pos.side,quantity:pos.quantity,limitTick:bid,
    dueMs:now+lane.latencyMs,decisionAtMs:now,observation:o,book:copyBook(book),fee,feeVersion:feeVersion(fee),
    lane:pos.lane,expiresAtMs:m.closeMs};
  }
 }
 private dispatchDue(throughMs:number){
  for(const lane of this.lanes){
   if(lane.probe&&lane.probe.at<=throughMs){const probe=lane.probe;lane.probe=null;this.prepare(lane,probe);}
   const intent=lane.pending;if(intent&&intent.dueMs<=throughMs){lane.pending=null;this.dispatch(lane,intent);}
  }
 }
 private dispatch(lane:Lane,intent:Intent){
  const now=intent.dueMs,m=this.markets.get(intent.market),r=this.result(lane,intent.market);
  r.attempted++;
  const noFill=(reason:string)=>{count(r.reasons,reason);r.zeroFills++;};
  if(!m||now>=intent.expiresAtMs||!this.currentObservationFresh(now))return noFill('WIRE_REFERENCE_EXPIRED');
  if([intent.observation.nowMs,intent.observation.providerAtMs,intent.observation.receivedAtMs,
    intent.observation.marketObservedAtMs].some(t=>t>now||now-t>5_000))return noFill('WIRE_ORIGINAL_EVIDENCE_STALE');
  const book=this.books.books.get(intent.market);
  if(!freshBook(book,now))return noFill('WIRE_BOOK_STALE_OR_MISSING');
  const fee=this.feeTerms.get(intent.market+':'+lane.mode);
  if(!feesCurrent(fee,now)||feeVersion(fee)!==intent.feeVersion){
   this.feeFailure(m,lane,'WIRE_FEE_EVIDENCE_CHANGED_OR_STALE');return noFill('WIRE_FEES_UNVERIFIED');}
  if(intent.action==='BUY'){
   if(m.invalid.size||lane.position)return noFill('ENTRY_STATE_CHANGED');
   const o=this.latestObservation!,buffer=o.btc-o.target,separation=Math.abs(buffer);
   if(o.market!==intent.market||o.target!==intent.observation.target||
    (intent.side==='yes'?buffer<=0||this.velocity===null||this.velocity<=0:buffer>=0||this.velocity===null||this.velocity>=0)||
    (intent.signal==='SCOUT'?separation<8||separation>15:separation<20))return noFill('SIGNAL_CHANGED_BEFORE_WIRE');
  }else if(!lane.position||lane.position.market!==intent.market||lane.position.side!==intent.side)
   return noFill('NO_OWNED_SIMULATED_POSITION');
  const before=new Map(visible(intent.book,intent.side,intent.action,intent.limitTick).map(l=>[l.bidTick,l.quantityHundredths]));
  const current=visible(book,intent.side,intent.action,intent.limitTick);
  let remaining=intent.action==='SELL'?Math.min(intent.quantity,lane.position!.quantity):intent.quantity;
  const requested=remaining;let gross=0n,fees=0n,rounding=0n,cash=0n,filled=0;
  for(const level of current){
   if(remaining===0)break;
   const key=[intent.market,level.bookSide,level.bidTick].join(':');
   // A later snapshot is not proof that our hypothetical consumption refilled.
   // Never reuse consumed displayed quantity in the same counterfactual lane.
   const persistent=Math.max(0,Math.min(before.get(level.bidTick)??0,level.quantityHundredths)-(lane.spent.get(key)??0));
   let take=Math.min(remaining,Math.floor(persistent*this.experiment.liquidityHaircutPpm/1_000_000));
   if(take===0)continue;
   const unit=fillCash(fee,intent.action,level.tick,1);
   if(intent.action==='BUY'){
    take=Math.min(take,Number((lane.cash-cash)/unit.cashMicros));
    const grossRemaining=money(this.experiment.stakeMicros)-gross;
    take=Math.min(take,level.tick>0?Number(grossRemaining/BigInt(level.tick)):0);
   }else if(unit.cashMicros<0n)take=Math.min(take,Number((lane.cash+cash)/(-unit.cashMicros)));
   if(take<=0)continue;
   const execution=fillCash(fee,intent.action,level.tick,take);
   gross+=execution.grossMicros;fees+=execution.feeMicros;rounding+=execution.roundingMicros;cash+=execution.cashMicros;
   filled+=take;remaining-=take;lane.spent.set(key,(lane.spent.get(key)??0)+take);
  }
  if(filled===0)return noFill('IOC_ZERO_VISIBLE_FILL');
  if(filled<requested)r.partialFills++;
  if(intent.action==='BUY'){
   if(cash>lane.cash||gross>money(this.experiment.stakeMicros))reject('CASH_CONSERVATION_FAILURE');
   lane.cash-=cash;r.cashDelta-=cash;r.entryHundredths+=filled;r.entryAtMs=now;r.entrySide=intent.side;
   lane.position={market:intent.market,side:intent.side,quantity:filled,lane:intent.lane,entryAtMs:now,exitIntent:false};
  }else{
   lane.cash+=cash;r.cashDelta+=cash;r.exitHundredths+=filled;r.lastExitAtMs=now;
   lane.position!.quantity-=filled;if(lane.position!.quantity===0)lane.position=null;
  }
  r.fees+=fees;r.rounding+=rounding;
  if(lane.cash<0n)reject('NEGATIVE_RESEARCH_CASH');
 }
 private settle(now:number){
  for(const lane of this.lanes){
   const pos=lane.position;if(!pos)continue;
   const m=this.markets.get(pos.market);if(!m?.result||m.settledAtMs===undefined||m.settledAtMs>now)continue;
   const terms=this.feeTerms.get(pos.market+':'+lane.mode);
   if(!feesCurrent(terms,now)||terms.validFromMs>m.settledAtMs||terms.validUntilMs<=m.settledAtMs){
    this.feeFailure(m,lane,'SETTLEMENT_FEE_EVIDENCE_MISSING');continue;}
   const r=this.result(lane,pos.market),gross=(pos.side===m.result?10_000n:0n)*BigInt(pos.quantity);
   const fee=money(terms.settlementFeeMicrosPerHundredth)*BigInt(pos.quantity);
   if(lane.cash+gross<fee){this.feeFailure(m,lane,'SETTLEMENT_CASH_BOUND_UNSUPPORTED');continue;}
   lane.cash+=gross-fee;r.cashDelta+=gross-fee;r.fees+=fee;r.exitHundredths+=pos.quantity;r.lastExitAtMs=now;
   count(r.reasons,'OFFICIAL_FINALIZED_SETTLEMENT');lane.position=null;lane.pending=null;
  }
 }
 finish(options:{journalIntegrityVerified?:boolean}={}){
  if(!this.ended)this.sessionProblems.add('CAPTURE_END_MISSING');
  if(!options.journalIntegrityVerified)this.sessionProblems.add('JOURNAL_HASH_NOT_VERIFIED');
  const markets=[...this.markets.values()].sort((a,b)=>a.openMs-b.openMs||a.ticker.localeCompare(b.ticker));
  const missingMarketWindows:Array<{openMs:number;closeMs:number}>=[];
  for(let open=this.experiment.captureStartMs;open<this.experiment.captureEndMs;open+=WINDOW_MS){
   if(!markets.some(m=>m.openMs===open&&m.closeMs===open+WINDOW_MS))missingMarketWindows.push({openMs:open,closeMs:open+WINDOW_MS});
  }
  if(missingMarketWindows.length)this.sessionProblems.add('MISSING_PLANNED_MARKET_WINDOW');
  const coverage=markets.map(m=>{
   const reasons=new Set(m.invalid);
   if(m.openMs<this.experiment.captureStartMs||m.closeMs>this.experiment.captureEndMs)reasons.add('PARTIAL_MARKET_WINDOW');
   if(m.firstSnapshotAtMs===null||m.firstSnapshotAtMs>m.openMs)reasons.add('INITIAL_BOOK_HEAD_MISSING');
   if(m.lastBookSourceMs===null||m.lastBookSourceMs<m.closeMs-SOURCE_MAX_AGE_MS)reasons.add('BOOK_TAIL_MISSING');
   if(m.firstMetadataAtMs>m.openMs+2_000||m.target===null)reasons.add('MARKET_METADATA_HEAD_MISSING');
   if(m.firstBtcAtMs===null||m.firstBtcAtMs>m.openMs+2_000)reasons.add('BTC_HEAD_MISSING');
   if(m.lastBtcAtMs===null||m.lastBtcAtMs<m.closeMs-2_000)reasons.add('BTC_TAIL_MISSING');
   for(const problem of this.sessionProblems)reasons.add(problem);
   return {market:m.ticker,openMs:m.openMs,closeMs:m.closeMs,
    split:m.openMs>=this.experiment.holdoutStartMs?'HOLDOUT':'DEVELOPMENT',
    firstSnapshotAtMs:m.firstSnapshotAtMs,firstBtcAtMs:m.firstBtcAtMs,lastBtcAtMs:m.lastBtcAtMs,
    reasons:[...reasons].sort(),eligible:reasons.size===0};
  });
  const coverageByMarket=new Map(coverage.map(c=>[c.market,c]));
  const taintedCapital=new Map<string,Set<string>>();
  for(const lane of this.lanes){
   let tainted=false;const affected=new Set<string>();
   for(const m of markets){
    if(m.openMs<this.experiment.captureStartMs||m.closeMs>this.experiment.captureEndMs)continue;
    const r=this.result(lane,m.ticker);
    // A missing window may hide trades and their opportunity/cash costs. Do not
    // resume a supposedly matched portfolio as though the missing path were flat.
    if(!coverageByMarket.get(m.ticker)!.eligible||this.feeProblems(m,lane)?.size||
     r.entryHundredths!==r.exitHundredths||lane.pending?.market===m.ticker||lane.probe?.planned.market===m.ticker)tainted=true;
    if(tainted)affected.add(m.ticker);
   }
   taintedCapital.set(lane.id,affected);
  }
  const laneReports=this.lanes.map(lane=>({id:lane.id,variant:lane.variant,preparePolicy:lane.preparePolicy,feeMode:lane.mode,latencyMs:lane.latencyMs,
   simulatedEndingCashMicros:lane.cash.toString(),unresolvedPosition:lane.position?{market:lane.position.market,
    side:lane.position.side,quantityHundredths:lane.position.quantity}:null,
   pendingIntent:lane.pending?{market:lane.pending.market,action:lane.pending.action,dueMs:lane.pending.dueMs}:null,
   markets:markets.map(m=>{
    const r=this.result(lane,m.ticker),base=coverageByMarket.get(m.ticker)!;
    const reasons=new Set([...base.reasons,...(this.feeProblems(m,lane)??[])]);
    if(taintedCapital.get(lane.id)!.has(m.ticker))reasons.add('CAPITAL_PATH_HAS_INCOMPLETE_PRIOR_OR_CURRENT_WINDOW');
    if(r.entryHundredths!==r.exitHundredths)reasons.add('UNRESOLVED_SIMULATED_POSITION');
    if(lane.pending?.market===m.ticker||lane.probe?.planned.market===m.ticker)reasons.add('PENDING_AT_CAPTURE_END');
    return {market:m.ticker,split:base.split,openMs:m.openMs,lane:r.lane,signalAtMs:r.signalAtMs,
     entryAtMs:r.entryAtMs,entrySide:r.entrySide,attempts:r.attempted,zeroFillAttempts:r.zeroFills,partialFillAttempts:r.partialFills,
     entryHundredths:r.entryHundredths,exitHundredths:r.exitHundredths,
     netCashDeltaMicros:r.entryHundredths===r.exitHundredths?r.cashDelta.toString():null,
     grossTradingFeesMicros:r.fees.toString(),adverseCashRoundingMicros:r.rounding.toString(),
     reasons:Object.fromEntries(r.reasons),excludedReasons:[...reasons].sort(),eligible:reasons.size===0};
   })}));
  const comparisons=[];
  for(const mode of ['REVIEWED','DURABLE'] as const)for(const latencyMs of this.experiment.latencyMs){
   const group=laneReports.filter(l=>l.feeMode===mode&&l.latencyMs===latencyMs&&l.preparePolicy==='BASELINE'),baseline=group.find(l=>l.variant==='CHAMPION')!;
   // One common denominator across every candidate. A held loser or missing-fee
   // market cannot disappear from just the candidate's comparison denominator.
   const common=new Set(markets.filter(m=>group.every(l=>l.markets.find(r=>r.market===m.ticker)?.eligible)).map(m=>m.ticker));
   for(const variant of group.filter(l=>l.variant!=='CHAMPION'))for(const split of ['DEVELOPMENT','HOLDOUT']){
    let baselineNet=0n,candidateNet=0n,added=0,displaced=0,displacedAfterNoFill=0,sharedChampion=0;
    const days=new Map<string,bigint>();
    const rows=[];
    for(const candidate of variant.markets){
     if(candidate.split!==split||!common.has(candidate.market))continue;
     const base=baseline.markets.find(r=>r.market===candidate.market)!;
     const a=BigInt(base.netCashDeltaMicros!),b=BigInt(candidate.netCashDeltaMicros!);
     baselineNet+=a;candidateNet+=b;
     const day=isoDay(candidate.openMs);days.set(day,(days.get(day)??0n)+b-a);
     let attribution='NO_ADDITIONAL_FILLED_OPPORTUNITY';
     if(candidate.lane==='WARREN_DELAYED'&&candidate.entryHundredths>0){
      if(base.entryHundredths===0){added++;attribution='ADDED_MARKET';}
      else {displaced++;attribution='DISPLACED_CHAMPION_OPPORTUNITY';}
     }else if(candidate.lane==='WARREN_DELAYED'&&candidate.entryHundredths===0&&base.entryHundredths>0){
      displaced++;displacedAfterNoFill++;attribution='CHAMPION_FILL_ABSENT_AFTER_WARREN_NO_FILL';
     }else if(candidate.lane==='C52_C53'&&candidate.entryHundredths>0&&base.entryHundredths>0){sharedChampion++;attribution='SHARED_CHAMPION';}
     rows.push({market:candidate.market,attribution,baselineNetMicros:a.toString(),candidateNetMicros:b.toString(),pairedDeltaMicros:(b-a).toString()});
    }
    const totalForSplit=variant.markets.filter(m=>m.split===split).length;
    const delta=candidateNet-baselineNet;
    const minimumDays=this.experiment.minimumHoldoutDays,minimumMarkets=this.experiment.minimumHoldoutMarkets;
    comparisons.push({feeMode:mode,latencyMs,variant:variant.variant,split,
     preregisteredPrimary:variant.variant===this.experiment.primaryVariant,
     observedMarkets:totalForSplit,commonEligibleMarkets:rows.length,excludedMarkets:totalForSplit-rows.length,
     baselineModeledNetMicros:rows.length?String(baselineNet):null,candidateModeledNetMicros:rows.length?String(candidateNet):null,pairedNetDeltaMicros:rows.length?String(delta):null,
     addedMarkets:added,displacedChampionMarkets:displaced,displacedChampionAfterWarrenNoFill:displacedAfterNoFill,sharedChampionMarkets:sharedChampion,
     days:days.size,pairedNetByUtcDay:Object.fromEntries([...days].map(([d,n])=>[d,n.toString()])),
     minimumDeclaredSampleMet:rows.length>=minimumMarkets&&days.size>=minimumDays,
     allObservedMarketsComparable:rows.length===totalForSplit&&rows.length>0,
     positiveModeledDelta:delta>0n,markets:rows});
   }
  }
  const priceRetryComparisons=[];
  for(const mode of ['REVIEWED','DURABLE'] as const)for(const latencyMs of this.experiment.latencyMs){
   const matching=laneReports.filter(l=>l.feeMode===mode&&l.latencyMs===latencyMs&&l.preparePolicy!=='BASELINE');
   const control=matching.find(l=>l.preparePolicy==='CONTROL')!,candidate=matching.find(l=>l.preparePolicy==='RECONSIDER')!;
   for(const split of ['DEVELOPMENT','HOLDOUT']){
    const rows=candidate.markets.filter(c=>c.split===split).flatMap(c=>{
     const b=control.markets.find(x=>x.market===c.market)!;
     if(!b.eligible||!c.eligible)return [];
     return [{market:c.market,controlNetMicros:b.netCashDeltaMicros!,candidateNetMicros:c.netCashDeltaMicros!,
      deltaMicros:(BigInt(c.netCashDeltaMicros!)-BigInt(b.netCashDeltaMicros!)).toString(),
      requalified:c.reasons.SHADOW_REQUALIFIED??0,controlFilled:b.entryHundredths,candidateFilled:c.entryHundredths}];
    });
    priceRetryComparisons.push({feeMode:mode,latencyMs,split,variant:candidate.variant,
     commonEligibleMarkets:rows.length,excludedMarkets:candidate.markets.filter(c=>c.split===split).length-rows.length,
     pairedNetDeltaMicros:rows.length?String(rows.reduce((net,r)=>net+BigInt(r.deltaMicros),0n)):null,markets:rows});
   }
  }
  const releaseBlocks=new Set<string>([
   'RESEARCH_HAS_NO_EXECUTION_AUTHORITY',
   'FEE_EXPORT_PROVENANCE_REQUIRES_INDEPENDENT_VERIFICATION',
   'COUNTERFACTUAL_FILL_MODEL_IS_NOT_LIVE_EXECUTION_PROOF',
   'EXACT_RELEASE_QUALIFICATION_AND_SEPARATE_OWNER_OPT_IN_REQUIRED',
  ]);
  for(const issue of this.sessionProblems)releaseBlocks.add(issue);
  if(this.experiment.datasetKind!=='EMPIRICAL')releaseBlocks.add('SYNTHETIC_TEST_DATA_NOT_ECONOMIC_EVIDENCE');
  const primary=comparisons.filter(c=>c.split==='HOLDOUT'&&c.preregisteredPrimary);
  if(!primary.length||primary.some(c=>!c.minimumDeclaredSampleMet))releaseBlocks.add('INSUFFICIENT_UNSEEN_MARKET_OR_DAY_COVERAGE');
  if(primary.some(c=>!c.allObservedMarketsComparable))releaseBlocks.add('INCOMPLETE_MATCHED_HOLDOUT_COVERAGE');
  if(primary.some(c=>!c.positiveModeledDelta))releaseBlocks.add('AFTER_COST_IMPROVEMENT_NOT_ESTABLISHED_ACROSS_SCENARIOS');
  return {schemaVersion:1,experimentId:this.experiment.id,experimentDigest:digest(this.experiment),
   datasetKind:this.experiment.datasetKind,sourceCommit:this.experiment.baseCommit,
   championParameterHash:this.experiment.championParameterHash,executionAuthority:'NONE',liveRolloutEnabled:false,
   releaseRecommendation:'KEEP_WARREN_ROLLOUT_DISABLED',releaseBlocks:[...releaseBlocks].sort(),
   capture:{...this.metrics,ended:this.ended,journalIntegrityVerified:options.journalIntegrityVerified===true,
    firstAvailableAtMs:this.firstClock?.wall??null,lastAvailableAtMs:this.lastAt,
    plannedStartMs:this.experiment.captureStartMs,plannedEndMs:this.experiment.captureEndMs},
   assumptions:{monetaryUnit:'INTEGER_MICRO_USD',quantityUnit:'HUNDREDTH_CONTRACT',orderCount:'WHOLE_CONTRACT_IOC_WITH_FRACTIONAL_PARTIAL_FILLS',
    stakeMicros:this.experiment.stakeMicros,initialScenarioCashMicros:this.experiment.initialCashMicros,
    btcSource:'COINBASE_EXCHANGE_BTC_USD_TICKER',maximumEvidenceAgeMs:5_000,warrenConfirmationWindowMs:15_000,
    persistentDelayed:'SAME_CROSS_SAME_BAND_NONDECREASING_SEPARATION_1000MS_PROVIDER_TIME',
    arrivalOrder:'CAPTURE_SEQUENCE_NO_REORDERING',sameMillisecondTie:'DISPATCH_BEFORE_NEW_EVENT',
    liquidityModel:'MIN_DECISION_AND_DISPATCH_DEPTH_WITH_HAIRCUT_AND_NO_REUSE',liquidityHaircutPpm:this.experiment.liquidityHaircutPpm,
    entryPolicy:'PR418_SINGLE_MATCH_PER_MARKET_WITH_NO_UNCERTAIN_RETRY',
    historyPolicy:'PR418_CONTINUOUS_SAME_MARKET_30_SECOND_RECEIPT_WINDOW',
    priceRetryPrepareDelay:'HALF_SCENARIO_LATENCY_FIXED_FOR_BOTH_SHADOW_LANES_NOT_OBSERVED_RUNTIME_TIMING',
    financialResults:'COUNTERFACTUAL_NOT_REALIZED_PNL',feeProofStatus:'RECORDED_EXPORT_NOT_INDEPENDENTLY_AUTHENTICATED',
    sampleThresholds:'PREREGISTERED_DIAGNOSTICS_NOT_A_STATISTICAL_PROFIT_GUARANTEE',
    partialCoverage:'EXCLUDED_WINDOWS_MAY_CENSOR_CAPITAL_PATH;NOT_A_PORTFOLIO_RETURN'},
   matchedStudyComparisons:(['REVIEWED','DURABLE'] as const).flatMap(mode=>this.experiment.latencyMs.flatMap(lag=>['DEVELOPMENT','HOLDOUT'].map(split=>compareStudyCohort(laneReports,mode,lag,this.experiment.primaryVariant,split)))),
   missingMarketWindows,coverage,comparisons,priceRetryComparisons,lanes:laneReports};
 }
}
