// Observation only. No executor, signer, transport, DB, timer or fallback book.
import type { MarketDepthState, SequencedKalshiBook } from "../strataResearchMarketStreams";
export const ASK_RETURN = "champion_ask_in_range_observed";
export const UNMEASURED = "champion_ask_return_unmeasured";
export const ASK_REASONS = new Set([
 "observer_reset","book_reset","snapshot_discontinuity","invalid_refusal_clock",
 "expired_before_observation","observation_capacity","no_same_market_sequenced_observer",
 "no_contemporaneous_sequenced_anchor","capture_failed","window_ended_no_observed_return",
 "sequence_or_book_invalid","depth_invalid","brti_continuity_lost","contiguous_post_refusal_completed_action"
]);
type Observation = Readonly<{
 code:typeof ASK_RETURN|typeof UNMEASURED; reason:string; at:number; deadline:number;
 sid?:number; seq?:number; sendingAt?:number; askTicks?:number; bestAskQty100?:number;
 visibleWithinCap100?:number; actionClock?:number; quoteAt?:number;
 confirmedClock?:number; confirmedSeq?:number; executionAuthority:"NONE";
}>;
type Seed = Readonly<{
 id:string; ticker:string; side:"YES"|"NO"; capTicks:number; refusedAt:number;
 committedAt:number; originalOldest:number; brtiAt:number; closesAt:number;
 current:()=>boolean; report:(e:Observation)=>void;
}>;
type ActionSample = {clock:number;seq:number;sendingAt:number;quoteAt:number;ask:number;
 depth:Readonly<{best:number;visible:number}>|null};
type Watch = Seed & {
 stream:SequencedKalshiBook; sid:number; seq:number; lastSent:number; lastReceived:number;
 above:boolean; sample:ActionSample;
};
let view:(()=>SequencedKalshiBook|null)|undefined;
const pending=new Map<string,Watch>();
const clock=(x:number)=>Number.isSafeInteger(x)&&x>0;
// Market close is exclusive. The original source checks allow exact age equality.
const deadline=(s:Seed)=>Math.min(s.originalOldest+5000,s.brtiAt+3000,s.closesAt-1);
function emit(s:Seed,e:Omit<Observation,"deadline"|"executionAuthority">) {
 try {s.report({...e,deadline:deadline(s),executionAuthority:"NONE"});}
 catch {/* A reporting failure cannot affect the trading path. */}
}
function missing(s:Seed,reason:string,at:number) {
 emit(s,{code:UNMEASURED,reason,at});
}
export function setAskReturnView(next?:()=>SequencedKalshiBook|null) {
 abandonAskReturn("observer_reset",Date.now());
 view=next;
}
export function abandonAskReturn(reason:"observer_reset"|"book_reset"|"snapshot_discontinuity",at:number) {
 for(const [id,s] of pending){pending.delete(id);missing(s,reason,at);}
}
export function expireAskReturn(at:number) {
 for(const [id,s] of pending)if(at>deadline(s)){
  pending.delete(id);missing(s,"window_ended_no_observed_return",at);
 }
}
function coherent(b:MarketDepthState) {
 return b.ready&&b.receivedAtMs!==null&&b.exchangeSendingAtMs!==null&&
  b.exchangeSendingAtMs<=b.receivedAtMs&&b.yesBidTicks!==null&&
  b.noBidTicks!==null&&b.yesBidTicks+b.noBidTicks<=10000;
}
export function seedAskReturn(s:Seed) {
 const at=s.committedAt;
 try {
  if(![s.refusedAt,at,s.originalOldest,s.brtiAt,s.closesAt].every(clock)||
     ![5200,5300].includes(s.capTicks)||!["YES","NO"].includes(s.side)||
     s.originalOldest>s.refusedAt||s.brtiAt>s.refusedAt||at<s.refusedAt)
   return missing(s,"invalid_refusal_clock",at);
  expireAskReturn(at);
  if(at>deadline(s))return missing(s,"expired_before_observation",at);
  if(!s.current())return missing(s,"brti_continuity_lost",at);
  if(pending.size>=64||pending.has(s.id))return missing(s,"observation_capacity",at);
  const stream=view?.();
  if(!stream||stream.ticker!==s.ticker)return missing(s,"no_same_market_sequenced_observer",at);
  const b=stream.get(at);
  if(!coherent(b)||b.seq===null||b.sid===null||b.exchangeSendingAtMs===null||b.receivedAtMs===null)
   return missing(s,"no_contemporaneous_sequenced_anchor",at);
  const sample=stageAction(s,stream,b,at);
  if(!sample)return missing(s,"no_contemporaneous_sequenced_anchor",at);
  // A snapshot supplies continuity, not a completed action by itself.
  pending.set(s.id,{...s,stream,sid:b.sid,seq:b.seq,lastSent:b.exchangeSendingAtMs,
   lastReceived:b.receivedAtMs,above:false,sample});
 }catch{missing(s,"capture_failed",at);}
}
function stageAction(s:Seed,stream:SequencedKalshiBook,b:MarketDepthState,at:number):ActionSample|null {
 const ask=s.side==="YES"?b.yesAskTicks:b.noAskTicks;
 if(ask===null||b.clock===null||b.seq===null||b.exchangeSendingAtMs===null||b.receivedAtMs===null)return null;
 let depth:ActionSample["depth"]=null;
 if(ask<=s.capTicks){
  const book=stream.asResearchBook(at);
  const levels=s.side==="YES"?book?.noBids:book?.yesBids;
  if(levels&&levels.length<=1000){
   let best=0,visible=0;
   for(const {priceTicks,contractsHundredths:q} of levels) {
    if(10000-priceTicks===ask)best=q;
    if(10000-priceTicks<=s.capTicks)visible+=q;
   }
   if(Number.isSafeInteger(best)&&best>0&&Number.isSafeInteger(visible)&&visible>=best)
    depth={best,visible};
  }
 }
 return {clock:b.clock,seq:b.seq,sendingAt:b.exchangeSendingAtMs,quoteAt:b.receivedAtMs,ask,depth};
}
export function observeAskReturnDelta(stream:SequencedKalshiBook,at:number) {
 if(!pending.size)return;
 expireAskReturn(at);
 const b=stream.get(at);
 for(const [id,s] of pending) {
  if(s.stream!==stream)continue;
  const fail=(reason:string)=>{pending.delete(id);missing(s,reason,at);};
  try {
   const ask=s.side==="YES"?b.yesAskTicks:b.noAskTicks;
   if(!coherent(b)||b.sid!==s.sid||b.seq!==s.seq+1||b.exchangeSendingAtMs===null||
      b.clock===null||b.clock<s.sample.clock||b.receivedAtMs!==at||at<s.lastReceived||at<s.committedAt||
      b.exchangeSendingAtMs<s.lastSent||ask===null) {
    fail("sequence_or_book_invalid");continue;
   }
   if(view?.()!==stream){fail("no_same_market_sequenced_observer");continue;}
   if(!s.current()){fail("brti_continuity_lost");continue;}
   const prior=s.sample;
   s.seq=b.seq;s.lastReceived=at;s.lastSent=b.exchangeSendingAtMs;
   // Frames sharing an exchange clock may be one action. The next higher
   // clock confirms the last prior state, not its own partially applied depth.
   // expireAskReturn above uses the confirmation receipt and the original cutoff.
   if(b.clock>prior.clock) {
    const wasAbove=s.above;
    s.above=prior.ask>s.capTicks&&prior.sendingAt>=s.refusedAt;
    // A delayed in-range action disarms the edge without publishing a return.
    if(wasAbove&&prior.ask<=s.capTicks&&prior.sendingAt>s.committedAt){
     if(!prior.depth){fail("depth_invalid");continue;}
     pending.delete(id);
     emit(s,{code:ASK_RETURN,reason:"contiguous_post_refusal_completed_action",at,
      sid:b.sid,seq:prior.seq,sendingAt:prior.sendingAt,askTicks:prior.ask,
      bestAskQty100:prior.depth.best,visibleWithinCap100:prior.depth.visible,
      actionClock:prior.clock,quoteAt:prior.quoteAt,confirmedClock:b.clock,confirmedSeq:b.seq});
     continue;
    }
   }
   const sample=stageAction(s,stream,b,at);
   if(!sample){fail("sequence_or_book_invalid");continue;}
   s.sample=sample;
  }catch{fail("capture_failed");}
 }
}

// One public routing hint for this process. No account, price, credential,
// execution proof, I/O, or callbacks. Do not revive the retired paper engine.
type MarketHint = {ticker:string;open:number;close:number;at:number;conflict:boolean};
let hint:MarketHint|undefined;
export function observeChampionMarket(ticker:string,open:number,close:number,at:number) {
 if(!/^KXBTC15M-[A-Z0-9-]{5,90}$/.test(ticker)||![open,close,at].every(clock)||
    close-open!==900000||at<open||at>=close)return;
 if(hint&&at<hint.at)return;
 if(hint&&at<hint.close&&(hint.ticker!==ticker||hint.open!==open||hint.close!==close||hint.conflict)){
  // Never choose between conflicting identities within an open interval.
  hint={...hint,conflict:true};return;
 }
 hint={ticker,open,close,at,conflict:false};
}
export function currentChampionMarket(now:number):string|null{
 return hint&&!hint.conflict&&clock(now)&&hint.at<=now&&now-hint.at<=5000&&now<hint.close?
  hint.ticker:null;
}
