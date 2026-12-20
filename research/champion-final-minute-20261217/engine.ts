/** Counterfactual replay only: no exchange transport, SQL or signer imports. */
import {evaluateV13Strategy,evaluateV13StrategyWithParameters,V13_CHAMPION_PARAMETER_SET} from '../../lib/v13-strategy/src/index';
import {marketStrikeEvidence} from '../../artifacts/api-server/src/lib/rolloverStrikeDiagnostics';
import {OrderBooks,copyBook,freshBook,offers,visible,type Book} from '../../artifacts/api-server/src/lib/strategies/matchedReplay/book';
import {parseFees,feesCurrent,fillCash,type FeeTerms,type FeeMode,type Side} from '../../artifacts/api-server/src/lib/strategies/matchedReplay/schema';
import {parsePlan,parseEvent,isStudyInterval,WINDOW,REFERENCE_MAX_AGE,digest,integer,label,object,reject,TICKER,type Plan,type Event} from './contract';
import {DualReferences,type Tick} from './references';
type Variant='CHAMPION'|'FINAL_30S'|'COMBINED'|'SCOUT_11'|'COMBINED_SCOUT_11';
const scout11=Object.freeze({...V13_CHAMPION_PARAMETER_SET.parameters,scoutMinSeparation:11});
type Origin='CHAMPION'|'FINAL_30S';
type Market={eventTicker:string|null;status:string;providerResult:unknown;ticker:string;open:number;close:number;target:number|null;strikeUsable:boolean;lastMeta:number;firstMeta:number;lastFast:number|null;lastSlow:number|null;firstFast:number|null;firstSlow:number|null;lastWindow:number|null;
 invalid:Set<string>;result:Side|null;settledAt:number|null;points:Tick[];lastDecision:number};
type Trade={market:string;origin:Origin;side:Side;decisionAt:number;fillAt:number;quantityHundredths:number;grossMicros:bigint;feeMicros:bigint;roundingMicros:bigint;costMicros:bigint;payoutMicros:bigint|null;netMicros:bigint|null;entryPriceTick:number;proofDigest:string};
type Pending={market:string;origin:Origin;side:Side;at:number;due:number;sourceAt:number;limit:number;quantity:number;book:Book;fee:FeeTerms;feeKey:string};
type Lane={id:string;mode:FeeMode;latency:number;variant:Variant;cash:bigint;pending:Pending|null;used:Set<string>;trades:Trade[];attempts:Record<string,number>;refusals:Record<string,number>};
const feeIdentity=(f:FeeTerms)=>digest({...f,receiptId:null,observedAtMs:null,marketVerifiedAtMs:null,termsDigest:null,apiEvidenceDigest:null});
const bump=(m:Record<string,number>,key:string)=>m[key]=(m[key]??0)+1;
export class FinalMinuteReplay{
 readonly plan:Plan;readonly references=new DualReferences();readonly books=new OrderBooks();
 private markets=new Map<string,Market>();private fees=new Map<string,FeeTerms>();private stagedFees=new Map<string,{verifiedAt:number;evidence:string;rows:Map<FeeMode,FeeTerms>}>();private lanes:Lane[]=[];
 private feeLifecycleReady=false;private feeLifecycleReadyTimes:number[]=[];private feeLifecycleGapAt=0;
 private feeOverrideAt=new Map<string,number>();private feeLifecycleGaps:number[]=[];private retiredFeeIds=new Map<string,Set<string>>();
 private sequence=0;private lastAt=0;private mono=0n;private clock:{wall:number;mono:bigint}|null=null;private started=false;private ended=false;private global=new Set<string>();
 private gaps:{at:number;reason:string;market:string|null}[]=[];private signals:{market:string;at:number;champion:boolean;final30:boolean;side:Side;championSignal:string|null;scout11Eligible?:boolean}[]=[];
 private metrics={events:0,fastFrames:0,slowFrames:0,bookFrames:0,metadataFrames:0,feeFrames:0};
 constructor(raw:unknown){this.plan=parsePlan(raw);
  const variants:Variant[]=['CHAMPION','FINAL_30S','COMBINED'];
  if(this.plan.scoutChallengerUsd===11)variants.push('SCOUT_11','COMBINED_SCOUT_11');
  for(const mode of this.plan.feeModes)for(const latency of this.plan.latencyMs)for(const variant of variants)
  this.lanes.push({id:mode+'/'+latency+'/'+variant,mode,latency,variant,cash:BigInt(this.plan.initialCashMicros),pending:null,used:new Set(),trades:[],attempts:{},refusals:{}});}
 private gap(reason:string,now:number,market?:string,resetPrice=true){
  if(this.gaps.length<10000)this.gaps.push({at:now,reason,market:market??null});else this.global.add('GAP_REPORT_BUDGET_EXCEEDED');
  for(const m of this.markets.values())if((!market||market===m.ticker)&&m.open<=now&&now<m.close){m.invalid.add(reason);if(resetPrice)m.points=[];}
  for(const lane of this.lanes)if(lane.pending&&(!market||lane.pending.market===market)&&(resetPrice||lane.pending.origin==='FINAL_30S')){lane.pending=null;bump(lane.refusals,'GAP_DURING_PENDING_DECISION');}
 }
 push(raw:unknown){
  const e=parseEvent(raw);if(this.ended||e.seq!==this.sequence+1)reject('JOURNAL_SEQUENCE_OR_END_INVALID');
  const mono=BigInt(e.monotonicNs);if(e.availableAtMs<this.lastAt||mono<this.mono)reject('CAPTURE_CLOCK_REGRESSION');
  this.clock??={wall:e.availableAtMs,mono};if(Math.abs(e.availableAtMs-this.clock.wall-Number((mono-this.clock.mono)/1000000n))>250)reject('CAPTURE_CLOCK_JUMP');
  // All due decisions execute against ONLY evidence strictly preceding the
  // next arriving message. Same-millisecond favorable depth cannot fill them.
  this.dispatchDue(e.availableAtMs-(e.kind==='FEE_LIFECYCLE'?1:0));this.sequence=e.seq;this.lastAt=e.availableAtMs;this.mono=mono;this.metrics.events++;
  if(this.metrics.events>2000000)reject('CAPTURE_EVENT_BUDGET_EXCEEDED');
  if(e.kind==='START'){
   if(this.started||e.seq!==1||e.payload.experimentDigest!==digest(this.plan)||e.payload.sourceCommit!==this.plan.baseCommit||e.payload.ordersEnabled!==false||
    e.payload.datasetKind!==this.plan.datasetKind||e.payload.referenceSource!=='KALSHI_DUAL_BRTI_WS'||e.availableAtMs>=this.plan.captureStartMs)reject('CAPTURE_PLAN_BINDING_INVALID');
   this.started=true;return;
  }
  if(!this.started)reject('CAPTURE_START_REQUIRED');
  if(e.kind==='END'){if(e.payload.eventCount!==e.seq-1)reject('JOURNAL_END_COUNT_INVALID');if(e.payload.complete!==true)this.global.add('CAPTURE_INCOMPLETE');
   if(e.availableAtMs<this.plan.captureEndMs)this.global.add('CAPTURE_TAIL_MISSING');this.ended=true;return;}
  if(e.kind==='GAP'){
   const reason=label(e.payload.reason),market=e.payload.market===undefined?undefined:label(e.payload.market,TICKER);this.gap(reason,e.availableAtMs,market,e.payload.channel!=='cfbenchmarks_value');
   this.references.reset(typeof e.payload.channel==='string'?e.payload.channel:undefined);if(e.payload.channel!=='cfbenchmarks_value'&&e.payload.channel!=='cfbenchmarks_value_5hz')this.books.invalidateAll();return;
  }
  if(e.kind==='WS'){
   this.metrics.bookFrames++;const update=this.books.apply(e.payload,e.receivedAtMs,e.availableAtMs);
   if(update.reason){if(update.invalidated.length)for(const t of update.invalidated)this.gap(update.reason,e.availableAtMs,t);else this.gap(update.reason,e.availableAtMs);}
   return;
  }
  if(e.kind==='MARKET'){this.market(e);return;}
  if(e.kind==='FEE_LIFECYCLE'){
   this.feeLifecycle(e);this.dispatchDue(e.availableAtMs);return;
  }
  if(e.kind==='FEE'){
   this.metrics.feeFrames++;const f=parseFees(e.payload,e.availableAtMs);
   if(this.plan.datasetKind==='EMPIRICAL'&&f.provenance!=='SUPPLIED_AUTHORITY_EXPORT')reject('SYNTHETIC_FEES_IN_EMPIRICAL_CAPTURE');
   const market=this.markets.get(f.market);if(f.marketVerifiedAtMs<=this.feeInvalidatedAt(market)||this.retiredFeeIds.get(f.market)?.has(f.receiptId))return;
   this.stageFee(f,e.availableAtMs);return;
  }
  const r=this.references.push(e),fast=r.channel==='cfbenchmarks_value_5hz';if(fast)this.metrics.fastFrames++;else this.metrics.slowFrames++;
  if(r.gap)this.gap(r.gap,e.availableAtMs,undefined,fast);
  for(const m of this.markets.values())if(m.open<=e.availableAtMs&&e.availableAtMs<m.close){
   const t=fast?this.references.fast:this.references.slow;if(t){if(fast){m.firstFast??=t.available;m.lastFast=t.available;}else{m.firstSlow??=t.available;m.lastSlow=t.available;}}
  }
  if(this.references.window)for(const m of this.markets.values())if(m.close===this.references.window.quarterCloseTimestampMs&&e.availableAtMs<m.close)m.lastWindow=this.references.window.receivedAtMs;
  if(r.fastTick)this.evaluate(r.fastTick,e.availableAtMs);
 }
 private feeInvalidatedAt(m?:Market){
  if(!m)return this.feeLifecycleGapAt;
  return Math.max(this.feeLifecycleGapAt,m.eventTicker?this.feeOverrideAt.get(m.eventTicker)??0:0);
 }
 private stageFee(f:FeeTerms,availableAt:number){
  if(!this.plan.feeModes.includes(f.mode)||!feesCurrent(f,availableAt))return;
  const current=this.fees.get(f.market+':'+f.mode);
  if(current&&f.observedAtMs<current.observedAtMs)reject('FEE_EVIDENCE_REGRESSION');
  if(current&&f.marketVerifiedAtMs<=current.marketVerifiedAtMs)return;
  let stage=this.stagedFees.get(f.market);
  if(stage&&f.marketVerifiedAtMs<stage.verifiedAt)return;
  if(!stage||f.marketVerifiedAtMs>stage.verifiedAt){
   stage={verifiedAt:f.marketVerifiedAtMs,evidence:f.apiEvidenceDigest,rows:new Map()};
   this.stagedFees.set(f.market,stage);
  }
  if(stage.evidence!==f.apiEvidenceDigest)return;
  const previous=stage.rows.get(f.mode);
  if(previous&&f.observedAtMs<previous.observedAtMs)reject('FEE_EVIDENCE_REGRESSION');
  stage.rows.set(f.mode,f);
  const rows=this.plan.feeModes.map(mode=>stage.rows.get(mode));
  if(!rows.every(row=>feesCurrent(row,availableAt))||
     new Set(rows.map(row=>row!.receiptId)).size!==rows.length)return;
  for(const row of rows)this.fees.set(f.market+':'+row!.mode,row!);
  this.stagedFees.delete(f.market);
 }
 private retireFeeRows(market?:string){
  for(const [ticker,stage] of this.stagedFees)if(!market||market===ticker){
   const retired=this.retiredFeeIds.get(ticker)??new Set<string>();
   for(const f of stage.rows.values())retired.add(f.receiptId);
   if(retired.size>10000)reject('FEE_LIFECYCLE_RETIREMENT_BUDGET');
   this.retiredFeeIds.set(ticker,retired);this.stagedFees.delete(ticker);
  }
  for(const [key,f] of this.fees)if(!market||market===f.market){
   const retired=this.retiredFeeIds.get(f.market)??new Set<string>();
   retired.add(f.receiptId);if(retired.size>10000)reject('FEE_LIFECYCLE_RETIREMENT_BUDGET');
   this.retiredFeeIds.set(f.market,retired);this.fees.delete(key);
  }
 }
 private feeLifecycle(e:Event){
  const action=e.payload.action,at=e.availableAtMs;
  if(action==='READY'&&Object.keys(e.payload).length===1){
   if(this.feeLifecycleReady)reject('FEE_LIFECYCLE_DUPLICATE_READY');
   this.feeLifecycleReady=true;this.feeLifecycleReadyTimes.push(at);return;
  }
  if(action==='GAP'&&Object.keys(e.payload).length===1){
   this.feeLifecycleReady=false;this.feeLifecycleGapAt=at;
   if(this.feeLifecycleGaps.length>=10000)reject('FEE_LIFECYCLE_GAP_BUDGET');
   this.feeLifecycleGaps.push(at);this.retireFeeRows();
   this.gap('FEE_LIFECYCLE_CONTINUITY_UNPROVEN',at);return;
  }
  if(action!=='OVERRIDE'||Object.keys(e.payload).length!==2)reject('FEE_LIFECYCLE_EVENT_INVALID');
  const eventTicker=label(e.payload.eventTicker,/^KXBTC15M-[A-Z0-9-]{1,86}$/);
  if(!this.feeOverrideAt.has(eventTicker)&&this.feeOverrideAt.size>=10000)reject('FEE_LIFECYCLE_OVERRIDE_BUDGET');
  this.feeOverrideAt.set(eventTicker,at);
  for(const m of this.markets.values())if(m.eventTicker===eventTicker){
   this.retireFeeRows(m.ticker);
   // The override does not establish new fees or cancel other markets.
   for(const lane of this.lanes)if(lane.pending?.market===m.ticker){
    lane.pending=null;bump(lane.refusals,'DISPATCH_FEE_OVERRIDE_INVALIDATED');
   }
  }
 }
 private market(e:Event){
  if(e.payload.source!=='KALSHI_EXACT_MARKET')reject('MARKET_SOURCE_INVALID');this.metrics.metadataFrames++;
  const raw=object(e.payload.market),ticker=label(raw.ticker,TICKER),open=Date.parse(String(raw.open_time)),close=Date.parse(String(raw.close_time));
  if(!isStudyInterval(this.plan,open,close))return;
  if(raw.market_type!=='binary')reject('MARKET_NOT_BINARY');
  const eventTicker=typeof raw.event_ticker==='string'&&/^KXBTC15M-[A-Z0-9-]{1,86}$/.test(raw.event_ticker)?raw.event_ticker:null;
  const strike=marketStrikeEvidence(raw),target=strike.valid?strike.value:null;
  // Public Kalshi metadata represents an unresolved outcome as an empty
  // string; execution adapters normalize it to null. Do the same narrowly,
  // without treating an absent or unknown outcome as a finalized result.
  const providerResult=raw.result===''?null:raw.result;
  let m=this.markets.get(ticker);
  if(!m){
   if([...this.markets.values()].some(x=>x.open===open))reject('AMBIGUOUS_MARKET_FOR_REGISTERED_WINDOW');
   m={eventTicker,status:String(raw.status),providerResult,ticker,open,close,target,strikeUsable:target!==null,lastMeta:target===null?0:e.receivedAtMs,firstMeta:e.availableAtMs,lastFast:null,lastSlow:null,firstFast:null,firstSlow:null,lastWindow:null,invalid:new Set(),result:null,settledAt:null,points:[],lastDecision:0};this.markets.set(ticker,m);
  }else{
   const contradicted=m.open!==open||m.close!==close||m.eventTicker!==null&&eventTicker!==null&&m.eventTicker!==eventTicker||m.target!==null&&target!==null&&m.target!==target;
   m.status=String(raw.status);m.providerResult=providerResult;m.eventTicker??=eventTicker;
   m.strikeUsable=target!==null&&!contradicted&&!m.invalid.has('OFFICIAL_MARKET_IDENTITY_CHANGED');
   if(contradicted){this.gap('OFFICIAL_MARKET_IDENTITY_CHANGED',e.availableAtMs,ticker);m.invalid.add('OFFICIAL_MARKET_IDENTITY_CHANGED');}
   if(m.strikeUsable){m.target=target;m.lastMeta=e.receivedAtMs;}
  }
  // An invalid active frame cannot refresh or authorize the canonical strike.
  if(target===null&&['open','active'].includes(m.status))this.gap('OFFICIAL_ACTIVE_STRIKE_INVALID',e.availableAtMs,ticker);
  // An unrecognized result/status is missing protocol evidence, not a known
  // non-trading market. Preserve the row but exclude it from matched totals.
  if(providerResult!==null&&providerResult!=='yes'&&providerResult!=='no')m.invalid.add('OFFICIAL_MARKET_OUTCOME_INVALID');
  if(typeof raw.status!=='string'||!['initialized','unopened','open','active','inactive','closed','suspended','determined','disputed','amended','finalized','settled'].includes(raw.status))m.invalid.add('OFFICIAL_MARKET_STATUS_INVALID');
  if(['open','active'].includes(m.status)&&providerResult!==null)m.invalid.add('OFFICIAL_MARKET_STATE_INCONSISTENT');
  if(raw.status==='finalized'&&(raw.result==='yes'||raw.result==='no')){
   const settled=Date.parse(String(raw.settlement_ts));
   if(!Number.isSafeInteger(settled)||settled<close||settled>e.receivedAtMs||m.result&&m.result!==raw.result){m.invalid.add('FINAL_SETTLEMENT_EVIDENCE_INVALID');return;}
   m.result=raw.result;m.settledAt=e.availableAtMs;
   for(const lane of this.lanes)for(const trade of lane.trades)if(trade.market===ticker&&trade.payoutMicros===null){
    // Entry's recorded settlement-fee terms are retained, not inferred from a
    // later repricing. Unsupported settlement fees never become zero.
    const entrySettlement=tradeSettlementFees.get(trade);
    if(entrySettlement===undefined){m.invalid.add('SETTLEMENT_FEE_UNKNOWN');continue;}
    const gross=trade.side===m.result?BigInt(trade.quantityHundredths)*10000n:0n;
    trade.payoutMicros=gross-entrySettlement;trade.netMicros=trade.payoutMicros-trade.costMicros;trade.feeMicros+=entrySettlement;lane.cash+=trade.payoutMicros;
   }
  }
 }
 private matchedFees(market:string,now:number){
  const m=this.markets.get(market);
  if(this.plan.datasetKind==='EMPIRICAL'&&(!this.feeLifecycleReady||!m?.eventTicker))return false;
  const threshold=this.feeInvalidatedAt(m);
  const rows=this.plan.feeModes.map(mode=>this.fees.get(market+':'+mode));
  if(rows.some(row=>!row||row.marketVerifiedAtMs<=threshold))return false;
  if(!rows.every(row=>feesCurrent(row,now)))return false;
  const first=rows[0]!;
  return rows.every(row=>row!.marketVerifiedAtMs===first.marketVerifiedAtMs&&row!.apiEvidenceDigest===first.apiEvidenceDigest)
   &&new Set(rows.map(row=>row!.receiptId)).size===rows.length;
 }
 private evaluate(t:Tick,now:number){
  for(const m of this.markets.values()){
   if(now<m.open||now>=m.close||now-m.lastDecision<this.plan.decisionCadenceMs)continue;
   m.lastDecision=now;
   if(!['open','active'].includes(m.status)||m.providerResult!==null){m.points=[];continue;}
   if(m.target===null||!m.strikeUsable||now-m.lastMeta>5000){m.points=[];if(now>=m.open+5000)this.gap('OFFICIAL_STRIKE_OR_METADATA_UNAVAILABLE',now,m.ticker);continue;}
   if(m.close-now<=this.plan.finalWindowMs&&!this.references.finalEvidenceAvailable(m.close,now))
    m.invalid.add('FINAL_MINUTE_REFERENCE_EVIDENCE_MISSING');
   for(const mode of this.plan.feeModes)if(!feesCurrent(this.fees.get(m.ticker+':'+mode),now))m.invalid.add('FEE_COVERAGE_MISSING_'+mode);
   const matchedFees=this.matchedFees(m.ticker,now);
   if(!matchedFees)m.invalid.add('MATCHED_FEE_BATCH_UNAVAILABLE');
   const previous=m.points.at(-1);
   const continuous=!!previous&&t.provider>previous.provider&&t.received>previous.received&&t.provider-previous.provider<=5000&&t.received-previous.received<=5000;
   m.points=[...(continuous?m.points.filter(p=>t.received-p.received<=30000):[]),t].slice(-180);
   const book=this.books.books.get(m.ticker);
   if(!freshBook(book,now)){this.gap('BOOK_UNAVAILABLE_OR_STALE',now,m.ticker);continue;}
   if(!continuous||!previous)continue;
   const first=m.points[0]!,velocity=(t.price-first.price)/((t.received-first.received)/60000);
   if(!Number.isFinite(velocity))continue;
   const quote=offers(book);if(!quote)continue;
   const input={marketTicker:m.ticker,btcPrice:t.price,target:m.target,previousBuffer:previous.price-m.target,velocity,
    freshness:'current' as const,position:null,...quote};
   const d=evaluateV13Strategy(input);
   const crossed=previous.price<=m.target&&t.price>m.target?'yes':previous.price>=m.target&&t.price<m.target?'no':null;
   const champion=d.qualifyingTrigger&&(d.signal==='SCOUT'||d.signal==='CONFIRM')&&d.direction!=='NONE';
   const final30=!!crossed&&m.close-now<=this.plan.finalWindowMs&&this.references.finalAgreement(m.close,m.target,crossed,now)&&
    Math.round((crossed==='yes'?quote.upOffer:quote.downOffer)*10000)<=this.plan.finalMaxPriceTick;
   if(!champion&&!final30)continue;
   // The research challenger changes only the SCOUT floor. It cannot create a
   // new crossing, replace an occupied slot or delay a decision for a better quote.
   const challenger=this.plan.scoutChallengerUsd===11?evaluateV13StrategyWithParameters(input,scout11):null;
   if(challenger?.qualifyingTrigger&&(!champion||d.signal!==challenger.signal||d.direction!==challenger.direction))reject('INVALID_CHALLENGER_EXPANSION');
   const side:Side=champion?(d.direction==='UP'?'yes':'no'):crossed!;
   this.signals.push({market:m.ticker,at:now,champion,final30,side,championSignal:champion?d.signal:null,...(challenger?{scout11Eligible:challenger.qualifyingTrigger}:{})});
   if(this.signals.length>20000)reject('SIGNAL_REPORT_BUDGET_EXCEEDED');
   for(const lane of this.lanes){
    const useChallenger=lane.variant==='SCOUT_11'||lane.variant==='COMBINED_SCOUT_11';
    const core=lane.variant!=='FINAL_30S'&&(useChallenger?challenger?.qualifyingTrigger===true:champion);
    const allowFinal=lane.variant!=='CHAMPION'&&lane.variant!=='SCOUT_11';
    const origin:Origin|null=core?'CHAMPION':allowFinal&&final30?'FINAL_30S':null;
    if(!origin||lane.used.has(m.ticker)||lane.pending)continue;
    if(lane.trades.some(x=>x.payoutMicros===null)){bump(lane.refusals,'UNSETTLED_POSITION');continue;}
    const f=this.fees.get(m.ticker+':'+lane.mode);if(!matchedFees||!feesCurrent(f,now)){m.invalid.add('FEE_EVIDENCE_UNAVAILABLE_'+lane.mode);bump(lane.refusals,'FEE_EVIDENCE_UNAVAILABLE');continue;}
    const selectedSide:Side=origin==='CHAMPION'?(d.direction==='UP'?'yes':'no'):crossed!;
    const limit=Math.round((selectedSide==='yes'?quote.upOffer:quote.downOffer)*10000),cap=origin==='CHAMPION'?(d.signal==='SCOUT'?5200:5300):this.plan.finalMaxPriceTick;
    if(limit>cap)continue;
    const budget=lane.cash<15000000n?lane.cash:15000000n,unit=fillCash(f,'BUY',limit,100).cashMicros+BigInt(f.settlementFeeMicrosPerHundredth)*100n;
    const visibleQuantity=visible(book,selectedSide,'BUY',limit).reduce((n,l)=>n+Math.floor(l.quantityHundredths*this.plan.liquidityHaircutPpm/1000000),0);
    const qty=Math.min(Number(budget/unit)*100,Math.floor(visibleQuantity/100)*100);
    if(qty<100){bump(lane.refusals,'INSUFFICIENT_ALL_IN_CASH_OR_DEPTH');continue;}
    bump(lane.attempts,m.ticker);lane.pending={market:m.ticker,origin,side:selectedSide,at:now,due:now+lane.latency,sourceAt:t.provider,limit,quantity:qty,book:copyBook(book),fee:f,feeKey:feeIdentity(f)};
   }
  }
 }
 private dispatchDue(now:number){
  for(const lane of this.lanes){const p=lane.pending;if(!p||p.due>now)continue;lane.pending=null;
   const m=this.markets.get(p.market)!,b=this.books.books.get(p.market),f=this.fees.get(p.market+':'+lane.mode);
   const refusal=(s:string)=>{bump(lane.refusals,s);};
   if(!['open','active'].includes(m.status)||m.providerResult!==null||!m.strikeUsable||p.due-m.lastMeta>5000||p.due>=m.close||p.due-p.sourceAt>REFERENCE_MAX_AGE||!freshBook(b,p.due)){refusal('DISPATCH_EVIDENCE_EXPIRED');continue;}
   if(!this.matchedFees(p.market,p.due)||!feesCurrent(f,p.due)||feeIdentity(f)!==p.feeKey){refusal('DISPATCH_FEE_CHANGED_OR_STALE');continue;}
   if(b.connection!==p.book.connection||b.sid!==p.book.sid){refusal('DISPATCH_BOOK_CONTINUITY_CHANGED');continue;}
   const before=new Map(visible(p.book,p.side,'BUY',p.limit).map(l=>[l.tick,l.quantityHundredths]));
   let left=p.quantity,quantity=0,cost=0n,fees=0n,rounding=0n,gross=0n;
   for(const level of visible(b,p.side,'BUY',p.limit)){
    const amount=Math.min(left,Math.floor(Math.min(before.get(level.tick)??0,level.quantityHundredths)*this.plan.liquidityHaircutPpm/1000000));
    if(amount<=0)continue;const cash=fillCash(f,'BUY',level.tick,amount);
    quantity+=amount;left-=amount;cost+=cash.cashMicros;fees+=cash.feeMicros;rounding+=cash.roundingMicros;gross+=cash.grossMicros;
   }
   if(!quantity){refusal('ZERO_SUPPORTED_FILL');continue;}
   const settlementFee=BigInt(f.settlementFeeMicrosPerHundredth)*BigInt(quantity);
   if(cost+settlementFee>15000000n||cost+settlementFee>lane.cash)reject('MODELED_ALL_IN_CAP_EXCEEDED');
   const trade:Trade={market:p.market,origin:p.origin,side:p.side,decisionAt:p.at,fillAt:p.due,quantityHundredths:quantity,grossMicros:gross,feeMicros:fees,roundingMicros:rounding,costMicros:cost,payoutMicros:null,netMicros:null,entryPriceTick:p.limit,
    proofDigest:digest({decisionBook:p.book.clock,dispatchBook:b.clock,at:p.at,due:p.due,quantity,fee:f.termsDigest})};
   tradeSettlementFees.set(trade,settlementFee);lane.cash-=cost;lane.used.add(m.ticker);lane.trades.push(trade);
  }
 }
 finish(){
  if(!this.started||!this.ended)reject('CAPTURE_NOT_SEALED');
  const coverage=[] as {market:string|null;openMs:number;closeMs:number;eligible:boolean;reasons:string[]}[];
  for(let open=this.plan.captureStartMs;open<this.plan.captureEndMs;open+=WINDOW){
   const m=[...this.markets.values()].find(x=>x.open===open),reasons=new Set(this.global);
   if(!m)reasons.add('PLANNED_MARKET_MISSING');else{
    for(const r of m.invalid)reasons.add(r);
    if(this.plan.datasetKind==='EMPIRICAL'&&(!m.eventTicker||(this.feeLifecycleReadyTimes.filter(at=>at<=open).at(-1)??0)<=(this.feeLifecycleGaps.filter(at=>at<=open).at(-1)??0)))
     reasons.add('FEE_LIFECYCLE_HEAD_OR_IDENTITY_UNPROVEN');
    if(this.feeLifecycleGaps.some(t=>open<=t&&t<m.close))reasons.add('FEE_LIFECYCLE_CONTINUITY_UNPROVEN');
    if(m.target===null)reasons.add('OFFICIAL_STRIKE_MISSING');
    if(m.firstMeta>open+5000||m.firstFast===null||m.firstFast>open+5000||m.firstSlow===null||m.firstSlow>open+5000)reasons.add('CAPTURE_HEAD_MISSING');
    if(m.lastFast===null||m.close-m.lastFast>1000||m.lastSlow===null||m.close-m.lastSlow>1500)reasons.add('CAPTURE_FEED_TAIL_MISSING');
    if(m.lastWindow===null||m.close-m.lastWindow>1500)reasons.add('RUNNING_AVERAGE_COVERAGE_MISSING');
    if(!m.result)reasons.add('OFFICIAL_FINALIZED_RESULT_MISSING');
    if(this.lanes.some(l=>l.trades.some(t=>t.market===m.ticker&&t.netMicros===null)))reasons.add('UNRESOLVED_MODELED_POSITION');
   }
   coverage.push({market:m?.ticker??null,openMs:open,closeMs:open+WINDOW,eligible:reasons.size===0,reasons:[...reasons].sort()});
  }
  // An omitted earlier market can change later available cash. Do not call the
  // downstream path comparable without evidence for that missing history.
  let incomplete=false;for(const row of coverage){if(incomplete){row.eligible=false;row.reasons.push('PRIOR_MARKET_PATH_INCOMPLETE');}if(!row.eligible)incomplete=true;}
  const eligible=new Set(coverage.filter(x=>x.eligible).map(x=>x.market));
  const jsonTrade=(t:Trade)=>({...t,grossMicros:String(t.grossMicros),feeMicros:String(t.feeMicros),roundingMicros:String(t.roundingMicros),costMicros:String(t.costMicros),payoutMicros:t.payoutMicros===null?null:String(t.payoutMicros),netMicros:t.netMicros===null?null:String(t.netMicros),commonCohortEligible:eligible.has(t.market),modeledFill:true});
  const total=(lane:Lane)=>lane.trades.filter(t=>eligible.has(t.market)).reduce((n,t)=>n+(t.netMicros??0n),0n);
  const comparisons=this.plan.feeModes.flatMap(mode=>this.plan.latencyMs.map(latency=>{
   const get=(variant:Variant)=>this.lanes.find(l=>l.mode===mode&&l.latency===latency&&l.variant===variant)!;
   const baseline=get('CHAMPION'),combined=get('COMBINED'),alone=get('FINAL_30S');
   const displacement=baseline.trades.filter(t=>eligible.has(t.market)&&!combined.trades.some(c=>c.market===t.market&&c.origin==='CHAMPION'&&c.side===t.side&&c.decisionAt===t.decisionAt))
    .map(t=>({market:t.market,baseline:jsonTrade(t),combined:combined.trades.filter(c=>c.market===t.market).map(jsonTrade),reason:'EARLIER_ADDON_OR_DIFFERENT_CAPITAL_PATH'}));
   // Counterfactual post-settlement report only. Never route this to an order path.
   const shadowHandoffs=combined.trades.filter(t=>eligible.has(t.market)&&t.origin==='FINAL_30S'&&!baseline.used.has(t.market))
    .map(t=>({kind:'CHAMPION_PLUS_SHADOW_HANDOFF_V1' as const,source:'FINAL_30S' as const,destination:'CHAMPION_AUDIT' as const,
     market:t.market,side:t.side,qualifiedAtMs:t.decisionAt,executionAuthority:'NONE' as const,delivery:'REPORT_ONLY' as const}));
   const tradeByMarket=(lane:Lane)=>new Map(lane.trades.filter(t=>eligible.has(t.market)).map(t=>[t.market,t]));
   const b=tradeByMarket(baseline), c=tradeByMarket(combined);
   const net=(t:Trade|undefined)=>t?.netMicros??0n;
   let newOnly=0n,baselineOnly=0n,overlap=0n,newOnlyCount=0,baselineOnlyCount=0,overlapCount=0;
   for(const ticker of eligible){
    if(!ticker)continue;
    const before=b.get(ticker),after=c.get(ticker);
    if(!before&&after){newOnly+=net(after);newOnlyCount++;}
    else if(before&&!after){baselineOnly-=net(before);baselineOnlyCount++;}
    else if(before&&after){overlap+=net(after)-net(before);overlapCount++;}
   }
   // Report which market groups drove a difference; missing coverage is not flat P&L.
   const afterFeeEvidence=eligible.size?{
    plusVersusChampionMicros:String(total(combined)-total(baseline)),
    finalOnlyVersusChampionMicros:String(total(alone)-total(baseline)),
    plusBreakdown:{
     plusOnly:{marketCount:newOnlyCount,deltaMicros:String(newOnly)},
     championOnly:{marketCount:baselineOnlyCount,deltaMicros:String(baselineOnly)},
     bothFilled:{marketCount:overlapCount,deltaMicros:String(overlap)},
    },
   }:null;
   const compare=this.plan.scoutChallengerUsd===11;
   const compareFloor=(original:Lane,candidate:Lane)=>{
    const before=original.trades.filter(t=>eligible.has(t.market)),after=candidate.trades.filter(t=>eligible.has(t.market));
    const changes=coverage.filter(x=>x.eligible).flatMap(x=>{
     const a=before.find(t=>t.market===x.market),b=after.find(t=>t.market===x.market);
     if(a?.proofDigest===b?.proofDigest&&a?.side===b?.side&&a?.origin===b?.origin&&a?.netMicros===b?.netMicros)return [];
     return [{market:x.market,baseline:a?jsonTrade(a):null,challenger:b?jsonTrade(b):null}];
    });
    return {netMicros:String(total(candidate)),deltaFrom8Micros:String(total(candidate)-total(original)),before:before.length,after:after.length,changes};
   };
   return {mode,latencyMs:latency,eligibleMarkets:eligible.size,comparisonStatus:eligible.size?'SCORED':'UNSCORED',afterFeeEvidence,
    ...(compare?{scout11:{core:compareFloor(baseline,get('SCOUT_11')),combined:compareFloor(combined,get('COMBINED_SCOUT_11')),
      addonNetDeltaMicros:String(total(get('COMBINED_SCOUT_11'))-total(get('SCOUT_11')))}}:{}),championNetMicros:String(total(baseline)),finalOnlyNetMicros:String(total(alone)),combinedNetMicros:String(total(combined)),
    incrementalAfterFeeMicros:String(total(combined)-total(baseline)),addedMarkets:shadowHandoffs.map(t=>t.market),shadowHandoffs,displacedChampionTrades:displacement};
  }));
  return {version:'CHAMPION_FINAL_MINUTE_REPORT_V1',experimentId:this.plan.id,experimentDigest:digest(this.plan),datasetKind:this.plan.datasetKind,plan:this.plan,
   executionAuthority:'NONE',ordersSubmitted:0,productionWrites:0,livePerformanceVerified:false,profitabilityEstablished:false,
   methodology:{baseline:'UNCHANGED_CHAMPION_CLASSIFIER_WITH_PREREGISTERED_CADENCE_AND_HOLD_TO_SETTLEMENT',fullLiveWorkerParity:false,
    fill:'MINIMUM_VISIBLE_DECISION_AND_DISPATCH_DEPTH_WITH_HAIRCUT',settlement:'OFFICIAL_FINALIZED_EXACT_MARKET_ONLY',rounding:'CONSERVATIVE_CENTICONTRACT_CASH',
    feeAuthority:'SUPPLIED_INDEPENDENT_AUTHORITY_EXPORT; DIGEST_AND_CLOCKS_CHECKED; NO_NEW_OWNER_CONSENT',missingEvidence:'EXCLUDE_MATCHED_MARKET_AND_DEPENDENT_CAPITAL_PATH'},
   coverage,gaps:this.gaps,signals:this.signals,metrics:this.metrics,comparisons,
   lanes:this.lanes.map(l=>({id:l.id,variant:l.variant,mode:l.mode,latencyMs:l.latency,endingCashMicros:String(l.cash),netEligibleMicros:String(total(l)),attempts:l.attempts,refusals:l.refusals,trades:l.trades.map(jsonTrade)})),
   qualifyingCapture:coverage.length>0&&coverage.every(r=>r.eligible)&&this.plan.datasetKind==='EMPIRICAL'};
 }
}
const tradeSettlementFees=new WeakMap<Trade,bigint>();

