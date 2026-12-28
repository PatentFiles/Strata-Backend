// Passive only. No transport, credentials, SQL, timers or financial authority.
// Prices are 1/10000 USD. Sizes are 1/100 contract. Persist only copied scalars.
import {observationJoin,observeOpposite,type ObservationFrame,type ObservationScope} from "./oppositeObservation";
import type { ReadonlyResearchBook } from "../forwardTestOrderbookDepth";
import type { SequencedKalshiBook } from "../strataResearchMarketStreams";

type Point = [number, number];
type Side = "YES" | "NO";
type Scope = {accountId:string; ownerId:string; releaseSha:string; policyHash?:string};
type Level = {priceDollars:string; availableContracts:string};
type Final = {observedAtMs:number; bestBidDollars:string; bestAskDollars:string;
 bids:Level[]; asks:Level[]; fee:{cashRisk?:{side:Side;marketTicker:string}}};
type Mark = [seq:number, clock:number, sent:number, received:number];
// Signed price: positive YES bid, negative NO bid. Last element is the size delta.
type Change = [...Mark, number, number];
type Tail = {stream:SequencedKalshiBook; sid:number; before:Mark; changes:Change[]};
type Window = {ticker:string; at:number; side:Side; tail?:Tail; gap?:string;
 final?:object; seen?:boolean; link?:ObservationScope; invalid?:boolean;
 outer?:{admitted:number;limit:number}; feeBoundary?:boolean;
 comparison?:NonNullable<ReturnType<typeof observeOpposite>>};
type Row = {policy_hash?:string|null;execution_account_id:string;owner_user_id:string;release_commit_sha:string;
 direct_source_id:string|null;stage:string;outcome:string;reason_code:string;
 market_ticker:string|null;direction:string|null;observed_at:string;facts:Record<string,unknown>};

const windows = new Map<string,Window>();
const LIMIT=64, MAX_MS=15_000;
const enabled=()=>process.env.STRATA_PASSIVE_PAIRED_BOOKS==="true";
const key=(owner:string,account:string,release:string,id:string)=>JSON.stringify([owner,account,release,id]);
const integer=(n:unknown):n is number=>Number.isSafeInteger(n)&&Number(n)>=0;
const time=(n:unknown):n is number=>integer(n)&&n>0;
const gap=(reason:string)=>({status:"UNAVAILABLE" as const,reason});
const validPrice=(p:number)=>integer(p)&&p>0&&p<10000;
const validQty=(q:number)=>integer(q)&&q>0&&q<=1_000_000_000;
function decimal(v:unknown,places:number):number {
 if(typeof v!=="string"||v.length>16||!/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(v))return NaN;
 const [whole,fraction=""]=v.split(".");
 if(fraction.length>places)return NaN;
 return Number(whole)*10**places+Number(fraction.padEnd(places,"0"));
}
function sorted(rows:Point[]):Point[]{
 const seen=new Set<number>();
 for(const [p,q] of rows){
  if(!validPrice(p)||!validQty(q)||seen.has(p))throw Error("invalid_ladder");
  seen.add(p);
 }
 return rows.sort((a,b)=>b[0]-a[0]);
}
function bids(book:ReadonlyResearchBook){
 const clean=(levels:ReadonlyResearchBook["yesBids"])=>{
  if(!Array.isArray(levels)||levels.length>1000)throw Error("bad_count");
  return sorted(levels.map(l=>[l.priceTicks,l.contractsHundredths]));
 };
 return {YES:clean(book.yesBids),NO:clean(book.noBids)};
}
function picture(b:{YES:Point[];NO:Point[]},meta:object){
 const y=b.YES[0]?.[0],n=b.NO[0]?.[0];
 if(!y||!n)return gap("one_sided");
 if(y+n>=10000)return gap("locked_or_crossed");
 return {...meta,status:"OBSERVED",yesAsk:10000-n,noAsk:10000-y,
  yesBids:b.YES.slice(0,32),noBids:b.NO.slice(0,32),yesLevels:b.YES.length,noLevels:b.NO.length,
  truncated:b.YES.length>32||b.NO.length>32};
}
function signal(book:ReadonlyResearchBook|undefined,ticker:string,at:number){
 if(!book)return gap("no_signal_book");
 const {requestStartedAtMs:start,receivedAtMs:headers,bodyCompletedAtMs:end}=book;
 if(book.ticker!==ticker||book.source!=="KALSHI_PUBLIC_REST"||book.timestampAuthority!=="LOCAL_RECEIPT_ONLY"||
    typeof book.rawResponseDigest!=="string"||!/^[0-9a-f]{64}$/.test(book.rawResponseDigest))return gap("signal_identity");
 if(!time(start)||!time(headers)||!time(end)||start>headers||headers>end||end>at||at-start>5000)return gap("signal_clock");
 return picture(bids(book),{origin:"PUBLIC_REST",start,headers,end,digest:book.rawResponseDigest});
}
function finalBook(w:Window,book:Final,now:number){
 if(book.fee?.cashRisk?.side!==w.side||book.fee.cashRisk.marketTicker!==w.ticker)return gap("final_scope");
 const start=book.observedAtMs;
 if(!time(start)||start<w.at||now<start||now-start>5000)return gap("final_clock");
 const levels=(rows:Level[],invert:boolean)=>{
  if(!Array.isArray(rows)||rows.length>1000)throw Error("bad_count");
  return sorted(rows.map(l=>{
   const p=decimal(l.priceDollars,4);
   return [invert?10000-p:p,decimal(l.availableContracts,2)];
  }));
 };
 const own=levels(book.bids,false),opposite=levels(book.asks,true);
 if(own[0]?.[0]!==decimal(book.bestBidDollars,4)||!opposite[0]||
    10000-opposite[0][0]!==decimal(book.bestAskDollars,4))return gap("final_top");
 return picture(w.side==="YES"?{YES:own,NO:opposite}:{YES:opposite,NO:own},
  {origin:"FINAL_MARKET_READ",start,returned:now});
}

// The optional research stream is owned elsewhere. Never start or refresh one.
let view:(()=>SequencedKalshiBook|null)|undefined;
// On a filtered crossing with no REST read, copy only the very same frame
// already checked by the one-sided rejection audit. It may be mid-action.
// It must never be interpreted as either a final check or executable depth.
function rejectedFrame(row:Row,ticker:string,at:number){
 const seen=row.facts.rejectedCrossDepthV1 as {origin?:string;status?:string;sequence?:number;
   subscription?:number;sourceAtMs?:number;receivedAtMs?:number;side?:string};
 if(!view)return gap("observer_disabled");
 const stream=view();
 if(!stream)return gap("observer_unavailable");
 if(stream.ticker!==ticker)return gap("ticker_mismatch");
 const b=stream.get(at);
 if(!seen||seen.origin!=="SHADOW_SEQUENCED_WS"||!["COMPLETE","TRUNCATED"].includes(seen.status??"")||
    seen.side!==(row.direction==="UP"?"YES":row.direction==="DOWN"?"NO":null)||
    !b.ready||!integer(b.sid)||!integer(b.seq)||!integer(b.clock)||
    b.seq!==seen.sequence||b.sid!==seen.subscription||b.exchangeSendingAtMs!==seen.sourceAtMs||
    b.receivedAtMs!==seen.receivedAtMs||!time(b.exchangeSendingAtMs)||!time(b.receivedAtMs)||
    b.exchangeSendingAtMs>b.receivedAtMs||b.receivedAtMs>at)return gap("unmatched_frame");
 const book=stream.asResearchBook(at);
 if(!book||book.ticker!==ticker||book.source!=="KALSHI_SEQUENCED_WEBSOCKET"||
     book.timestampAuthority!=="KALSHI_EXCHANGE_SENDING_TIMESTAMP"||
     book.requestStartedAtMs!==b.exchangeSendingAtMs||book.receivedAtMs!==b.receivedAtMs)return gap("frame_identity");
 return picture(bids(book),{origin:"REJECTED_WS_FRAME",actionComplete:false,
   seq:b.seq,sid:b.sid,clock:b.clock,sent:b.exchangeSendingAtMs,received:b.receivedAtMs});
}
function lose(w:Window,why:string){delete w.tail;w.gap=why;}
export function setPairedBookView(next?:()=>SequencedKalshiBook|null){
 for(const w of windows.values())if(w.tail)lose(w,"observer_reset");
 view=next;
}
function begin(w:Window,now:number){
 try{
  const stream=view?.();
  if(!stream||stream.ticker!==w.ticker)return lose(w,"no_matching_stream");
  const b=stream.get(now);
  if(!b.ready||!integer(b.sid)||!integer(b.seq)||!integer(b.clock)||
     !time(b.exchangeSendingAtMs)||!time(b.receivedAtMs)||b.exchangeSendingAtMs>b.receivedAtMs)return lose(w,"bad_anchor");
  w.tail={stream,sid:b.sid,before:[b.seq,b.clock,b.exchangeSendingAtMs,b.receivedAtMs],changes:[]};
 }catch{lose(w,"bad_anchor");}
}
// Called only after the existing observer has processed a frame. Preserve no frame objects.
export function pairedFrame(stream:SequencedKalshiBook,frame:Record<string,unknown>,at:number,applied:boolean){
 if(!windows.size)return;
 for(const [id,w] of windows){
  if(at-w.at>MAX_MS){windows.delete(id);continue;}
  const t=w.tail;if(!t||stream!==t.stream)continue;
  try{
   const m=frame.msg as Record<string,unknown>;
   const seq=frame.seq,clock=m.clock,sent=frame.sending_ts_ms;
   const last=t.changes[t.changes.length-1]??t.before;
   if(!applied||frame.type!=="orderbook_delta"||frame.sid!==t.sid||m.market_ticker!==w.ticker||
      !integer(seq)||seq!==last[0]+1||!integer(clock)||clock<last[1]||!time(sent)||sent<last[2]||
      !time(at)||at<last[3]||sent>at||at-sent>5000){lose(w,"sequence_or_clock");continue;}
   const p=decimal(m.price_dollars,4),raw=m.delta_fp;
   if(!validPrice(p)||(m.side!=="yes"&&m.side!=="no")||typeof raw!=="string"){lose(w,"bad_delta");continue;}
   const neg=raw.startsWith("-"),q=decimal(neg?raw.slice(1):raw,2);
   if(!validQty(q)){lose(w,"bad_delta");continue;}
   t.changes.push([seq,clock,sent,at,m.side==="yes"?p:-p,neg?-q:q]);
   if(t.changes.length>LIMIT){
    const [s,c,e,r]=t.changes.shift()!;
    t.before=[s,c,e,r];
   }
  }catch{lose(w,"capture_failed");}
 }
}
function finish(w:Window,now:number){
 const t=w.tail;
 if(!t)return gap(w.gap??"no_stream");
 const stream=view?.();
 if(stream!==t.stream||stream.ticker!==w.ticker)return gap("stream_changed");
 const b=stream.get(now), book=stream.asResearchBook(now), last=t.changes[t.changes.length-1]??t.before;
 if(!b.ready||!book||book.ticker!==w.ticker||book.source!=="KALSHI_SEQUENCED_WEBSOCKET"||
    book.timestampAuthority!=="KALSHI_EXCHANGE_SENDING_TIMESTAMP"||b.sid!==t.sid||b.seq!==last[0]||
    b.clock!==last[1]||b.exchangeSendingAtMs!==last[2]||b.receivedAtMs!==last[3])return gap("end_unverified");
 if(!t.changes.length)return gap("no_updates");
 // Rewind from the last state offline. Include every touched price still present,
 // plus the best 16 untouched levels per side. This preserves the best 16 at
 // every earlier retained sequence, even when better prices were removed.
 const end=bids(book),touched=new Set(t.changes.map(d=>d[4]));
 const pack=(levels:Point[],sign:number)=>{
  let others=0;
  return levels.filter(([p])=>touched.has(sign*p)||++others<=16);
 };
 return {status:"SEQUENCED_TAIL",origin:"RESEARCH_WS",sid:t.sid,before:t.before,
  changes:t.changes,yesEnd:pack(end.YES,1),noEnd:pack(end.NO,-1),
  yesEndCount:end.YES.length,noEndCount:end.NO.length,observedThrough:last[3]};
}

/** Observe only a previously scoped Champion read. Keep only the scoped join fields until DISPATCH or eviction. */
export function pairedFinalRead(source:{evaluationId:string;marketTicker:string;evaluatedAtMs:number},
 scope:()=>Scope, value:unknown, context?:{intentId:string;policyHash?:string}) {
 try{
  if(!windows.size||!enabled())return;
  const {ownerId,accountId,releaseSha,policyHash}=scope();
  const w=windows.get(key(ownerId,accountId,releaseSha,source.evaluationId));
  if(!w)return;
  if(w.seen){delete w.comparison;w.final=gap("multiple_final_reads");return;}
  w.seen=true;
  if(w.ticker!==source.marketTicker||w.at!==source.evaluatedAtMs){w.final=gap("final_identity");return;}
  if(context&&policyHash&&context.policyHash===policyHash){
   w.link={ownerId,accountId,releaseSha,policyHash,evaluationId:source.evaluationId,intentId:context.intentId};
  }
  try{w.final=finalBook(w,value as Final,Date.now());}catch{w.final=gap("invalid_final");}
 }catch{/* Optional reporting cannot replace the result or error of a real read. */}
}

// At most 64 pending sources. Match the exact account, release, evaluation and
// intent in the already queued timing observer. No call to a venue or ledger.
export function observePairedAdmission(e:Readonly<{
 mode:string;stage:string;outcome:string;accountId:string;releaseCommitSha:string;
 evaluationId?:string|null;intentId?:string|null;sourceAgeMs?:number;
 finalBookAgeMs?:number;finalAskMicros?:number;pinnedLimitMicros?:number;
}>){
 if(!windows.size||!enabled()||e.mode!=="LIVE")return;
 const boundary=e.stage==="final_fee_and_authorization";
 if(!boundary&&e.stage!=="wire_source_admission")return;
 const refuse=(w:Window)=>{w.invalid=true;delete w.comparison;};
 let match:Window|undefined,ambiguous=false;
 for(const w of windows.values()){
  const s=w.link;
  if(!s||s.accountId!==e.accountId||s.releaseSha!==e.releaseCommitSha||
     s.intentId!==e.intentId)continue;
  if(match||w.invalid||w.comparison||ambiguous){
   if(match)refuse(match);
   refuse(w);
   ambiguous=true;continue;
  }
  match=w;
 }
 if(ambiguous||!match?.link)return;
 // Direct Champion checks the clock twice. The completed fee wrapper
 // separates the outer check from the one-use permit's final clock.
 // Never infer readiness from either a lone check or an HTTP response.
 if(boundary){
  if(!match.outer||match.feeBoundary||e.outcome!=="completed"||
     (e.evaluationId!=null&&e.evaluationId!==match.link.evaluationId))return refuse(match);
  match.feeBoundary=true;
  return;
 }
 if(e.evaluationId!==match.link.evaluationId||e.outcome!=="eligible"||
    !integer(e.sourceAgeMs)||!integer(e.finalBookAgeMs)||
    !integer(e.pinnedLimitMicros)||!integer(e.finalAskMicros))return refuse(match);
 const f=match.final as ObservationFrame|undefined;
 const admitted=match.at+e.sourceAgeMs;
 if(f?.status!=="OBSERVED"||admitted>Date.now()||admitted-f.start!==e.finalBookAgeMs||
    (match.side==="YES"?f.yesAsk:f.noAsk)*100!==e.finalAskMicros||
    e.finalAskMicros>e.pinnedLimitMicros||e.pinnedLimitMicros%100!==0)return refuse(match);
 if(!match.outer){
  match.outer={admitted,limit:e.pinnedLimitMicros};
  return;
 }
 if(!match.feeBoundary||match.outer.admitted>admitted||
    match.outer.limit!==e.pinnedLimitMicros)return refuse(match);
 const result=observeOpposite(observationJoin(match.link),match.ticker,match.at,match.side,admitted,e.pinnedLimitMicros/100,f);
 if(!result)return refuse(match);
 match.comparison=result;
}

function withCapture<T extends Row>(row:T,details:object):T{
 const extra={executionAuthority:"NONE",executionVerified:false,...details};
 const facts={...row.facts,pairedBooksV1:extra};
 // Reserve space under the existing 16 KiB PostgreSQL jsonb::text constraint,
 // including spaces after separators. A missing capture cannot poison a batch.
 const fits=(f:object)=>Buffer.byteLength(JSON.stringify(f).replace(/[:,]/g,"$& "))<=15_500;
 if(!fits(facts)){
  if("tape" in details){
   const compact={...row.facts,pairedBooksV1:{...extra,tape:gap("size_budget")}};
   if(fits(compact))return {...row,facts:compact};
  }
  facts.pairedBooksV1={executionAuthority:"NONE",executionVerified:false,...gap("size_budget")};
  if(!fits(facts))return row;
 }
 return {...row,facts};
}
export function withPairedBooks<T extends Row>(row:T,book?:ReadonlyResearchBook):T{
 try{
  if(!enabled())return row;
  const ticker=row.market_ticker,id=row.direct_source_id,at=Date.parse(row.observed_at),now=Date.now();
  if(!time(at))return row;
  for(const [k,w] of windows)if(now-w.at>MAX_MS||now<w.at)windows.delete(k);
  const k=id?key(row.owner_user_id,row.execution_account_id,row.release_commit_sha,id):null;
  if(row.stage==="OBSERVATION"&&ticker&&/^KXBTC15M-[A-Z0-9-]{5,90}$/.test(ticker)){
   const linked=k&&((row.outcome==="QUALIFIED"&&row.reason_code==="qualifying_live_trigger")||
     (row.outcome==="PASS"&&row.reason_code==="native_terminal_zero_pending"));
   if(!linked&&!book){
    if(!row.facts.rejectedCrossDepthV1)return row;
    try{return withCapture(row,{signal:rejectedFrame(row,ticker,at)});}
    catch{return withCapture(row,{signal:gap("invalid_frame")});}
   }
   if(linked&&k&&(row.direction==="UP"||row.direction==="DOWN")&&at<=now&&now-at<=MAX_MS){
    const prior=windows.get(k);
    if(prior){lose(prior,"duplicate_source");delete prior.comparison;prior.final=gap("duplicate_source");prior.seen=true;}
    else{
     const w:Window={ticker,at,side:row.direction==="UP"?"YES":"NO"};
     if(windows.size>=64)windows.delete(windows.keys().next().value!);
     windows.set(k,w);
     begin(w,now);
    }
   }
   let signalBook:object;
   try{signalBook=signal(book,ticker,at);}catch{signalBook=gap("invalid_signal");}
   return withCapture(row,{signal:signalBook});
  }
  if(row.stage==="DISPATCH"&&k){
   const w=windows.get(k);
   windows.delete(k);
   if(!w||w.ticker!==ticker||row.facts.sourceObservationAtMs!==w.at||at<w.at||at>now||
      (w.side==="YES"?"UP":"DOWN")!==row.direction)return withCapture(row,gap("no_matching_source"));
   let tape:object;
   try{tape=finish(w,now);}catch{tape=gap("invalid_stream");}
   const comparison=w.comparison&&w.comparison.admissionMs<=at&&
     row.policy_hash===w.link?.policyHash?w.comparison:undefined;
   return withCapture(row,{final:w.final??gap("no_final_read"),tape,...(comparison?{comparison}:{})});
  }
  if(k&&(row.stage==="ENTRY_GATE"||row.stage==="PREPARE")&&row.outcome!=="QUALIFIED")windows.delete(k);
 }catch{/* Preserve the existing telemetry row. */}
 return row;
}
