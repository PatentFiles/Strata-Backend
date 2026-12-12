import {evaluateV13Strategy,needsV13EntryPrice,type V13Input} from '@workspace/v13-strategy';
import {WarrenBuffettResearch,type WarrenCandidate,type WarrenObservation,type WarrenQuote} from './warrenBuffett';
type Lane='C52_C53'|'WARREN_DELAYED';
type Pending={input:Omit<V13Input,'upOffer'|'downOffer'>; champion:boolean; warren?:WarrenCandidate; observation:WarrenObservation};
export type ResearchResult=Readonly<{
 status:'NO_CANDIDATE'|'BOOK_REQUIRED'|'BOOK_INVALID'|'PRICE_REJECTED'|'DUPLICATE'|'SHADOW_MATCH';
 lane?:Lane; candidates?:readonly Lane[]; reason?:string; market?:string; signal?:'SCOUT'|'CONFIRM'; direction?:'UP'|'DOWN'; offer?:number;
 expiresAtMs?:number;
 executionAuthority:'NONE';
}>;
const age=5000;
const out=(status:ResearchResult['status'],rest:Omit<Partial<ResearchResult>,'status'|'executionAuthority'>={}):ResearchResult=>
 Object.freeze({status,...rest,executionAuthority:'NONE'});
const validTime=(n:number)=>Number.isSafeInteger(n)&&n>0;
const validPrice=(n:number)=>Number.isFinite(n)&&n>0&&n<1;
const same=(a:WarrenObservation,b:WarrenObservation)=>a.target===b.target&&a.openMs===b.openMs&&a.closeMs===b.closeMs;

/** Isolated research only. Consumes observations and at most one shared public book per
 * evaluation. Never connect these outputs to an executor; matches are not orders/fills. */
export class ChampionWarrenResearch {
 #warren:WarrenBuffettResearch|undefined;
 #confirmation?:{crossing:WarrenCandidate['crossing'];signal:WarrenCandidate['signal'];since:number;separation:number};
 constructor(mode:'COMBINED'|'CHAMPION_ONLY'='COMBINED',private readonly options:Readonly<{
  persistentDelayed?:boolean;momentumPolicy?:'RETAIN'|'CLEAR';delayedSignals?:'ALL'|'CONFIRM_ONLY';includeExpiryReceipt?:boolean;
 }>={}){
  this.#warren=mode==='COMBINED'?new WarrenBuffettResearch():undefined;
 }
 #previous:WarrenObservation|undefined;
 #points:WarrenObservation[]=[];
 #pending:Pending|undefined;
 #seen=new Map<string,number>();
 #last=0;
 #reset(){this.#confirmation=undefined;this.#priorReset();this.#warren?.invalidate();}
 #priorReset(){this.#previous=undefined;this.#points=[];}
 observe(raw:WarrenObservation):ResearchResult {
  this.#pending=undefined;
  const o=Object.freeze({...raw});
  if(!validTime(o.nowMs)||o.nowMs<this.#last){this.#reset();return out('NO_CANDIDATE');}
  this.#last=o.nowMs;
  if(!/^KXBTC15M-[A-Z0-9-]+$/i.test(o.market)||!Number.isFinite(o.btc)||o.btc<=0||
   !Number.isFinite(o.target)||o.target<=0||!validTime(o.openMs)||!validTime(o.closeMs)||
   o.closeMs-o.openMs!==900000||o.nowMs<o.openMs||o.nowMs>=o.closeMs||
   ![o.providerAtMs,o.receivedAtMs,o.marketObservedAtMs].every(t=>validTime(t)&&t>=o.openMs&&t<=o.nowMs&&o.nowMs-t<=age)||
   o.providerAtMs>o.receivedAtMs){this.#reset();return out('NO_CANDIDATE');}
  for(const [market,close] of this.#seen)if(close<=o.nowMs)this.#seen.delete(market);
  const prev=this.#previous;
  if(prev?.market===o.market&&!same(prev,o)){this.#reset();return out('NO_CANDIDATE');}
  const continuous=prev?.market===o.market&&o.providerAtMs>prev.providerAtMs&&o.receivedAtMs>prev.receivedAtMs&&
    o.providerAtMs-prev.providerAtMs<=age&&o.receivedAtMs-prev.receivedAtMs<=age;
  if(!continuous)this.#points=[];
  this.#points=[...this.#points.filter(p=>o.receivedAtMs-p.receivedAtMs<=30000),o].slice(-180);
  this.#previous=o;
  const research=this.#warren?.observe(o);
  // Clear only the pending cross, not the shared velocity history. Clearing
  // all history would confound this single-variable ablation.
  if(this.options.momentumPolicy==='CLEAR'&&research?.reason==='directional_velocity_not_supportive')
   this.#warren?.discardPendingCrossForResearch();
  if(this.#seen.has(o.market))return out('DUPLICATE',{market:o.market});
  if(!continuous||!prev||research?.outcome==='ERROR')return out('NO_CANDIDATE',{market:o.market});
  const first=this.#points[0]!;
  const elapsed=o.receivedAtMs-first.receivedAtMs;
  const velocity=elapsed>0?(o.btc-first.btc)/(elapsed/60000):null;
  const input={marketTicker:o.market,btcPrice:o.btc,target:o.target,previousBuffer:prev.btc-o.target,velocity,position:null,freshness:'current' as const};
  const champion=needsV13EntryPrice(input);
  let warren=research?.outcome==='QUOTE_REQUIRED'&&research.candidate&&!research.candidate.freshCrossAtObservation&&
   (this.options.delayedSignals!=='CONFIRM_ONLY'||research.candidate.signal==='CONFIRM')?research.candidate:undefined;
  // Persistence is an isolated, prospective experiment. It cannot alter
  // direct C52/C53 entries. Preserve the original expiry and require a
  // second, independently timestamped BTC sample before requesting a book.
  if(this.options.persistentDelayed){
   const prior=this.#confirmation;
   this.#confirmation=undefined;
   if(warren){
    const separation=Math.abs(o.btc-o.target);
    const growing=prior&&prior.crossing===warren.crossing&&
     prior.signal===warren.signal&&separation>=prior.separation;
    const anchor=growing?prior.since:o.providerAtMs;
    this.#confirmation={crossing:warren.crossing,signal:warren.signal,since:anchor,separation};
    if(o.providerAtMs-anchor<1000){
     if(!champion)return out('NO_CANDIDATE',{market:o.market,reason:'AWAITING_PERSISTENT_SEPARATION'});
     warren=undefined;
    }
   }
  }
  if(!champion&&!warren)return out('NO_CANDIDATE',{market:o.market});
  this.#pending={champion,warren,input,observation:o};
  const candidates:Lane[]=champion?['C52_C53']:[];if(warren)candidates.push('WARREN_DELAYED');
  return out('BOOK_REQUIRED',{market:o.market,candidates:Object.freeze(candidates)});
 }
 price(quote:WarrenQuote|null,nowMs:number):ResearchResult {
  const pending=this.#pending;
  this.#pending=undefined;
  if(!pending)return out('NO_CANDIDATE');
  const {observation:o,champion,warren,input}=pending;
  const lane:Lane=champion?'C52_C53':'WARREN_DELAYED';
  if(!quote)return out('BOOK_INVALID',{market:o.market,lane,reason:'BOOK_MISSING'});
  if(!validTime(nowMs)||nowMs<this.#last){this.#reset();return out('BOOK_INVALID',{market:o.market,lane,reason:'CLOCK_INVALID'});}
  this.#last=nowMs;
  if(quote.market!==o.market)return out('BOOK_INVALID',{market:o.market,lane,reason:'WRONG_MARKET'});
  if(nowMs>=o.closeMs||nowMs-Math.min(o.providerAtMs,o.receivedAtMs,o.marketObservedAtMs,o.nowMs)>age)
   return out('BOOK_INVALID',{market:o.market,lane,reason:'STALE_REFERENCE'});
  if(![quote.requestStartedAtMs,quote.receivedAtMs].every(validTime)||
   quote.requestStartedAtMs<o.nowMs||quote.receivedAtMs<quote.requestStartedAtMs||quote.receivedAtMs>nowMs||
   !validPrice(quote.upOffer)||!validPrice(quote.downOffer)||quote.upOffer+quote.downOffer<1-Number.EPSILON)
   return out('BOOK_INVALID',{market:o.market,lane,reason:'BOOK_TIMING_OR_OFFERS_INVALID'});
  if(champion){
   const c=evaluateV13Strategy({...input,upOffer:quote.upOffer,downOffer:quote.downOffer});
   if(c.freshCross&&c.qualifyingTrigger&&c.entrySideOffer!==null&&
     (c.signal==='SCOUT'||c.signal==='CONFIRM')&&(c.direction==='UP'||c.direction==='DOWN')){
    this.#seen.set(o.market,o.closeMs);
    return out('SHADOW_MATCH',{market:o.market,lane:'C52_C53',signal:c.signal,direction:c.direction,offer:c.entrySideOffer});
   }
  }
  if(warren&&this.#warren){
   const w=this.#warren.price(warren,quote,nowMs);
   if(w.outcome==='QUALIFIED'&&w.referenceOffer!==undefined){
    this.#seen.set(o.market,o.closeMs);
    return out('SHADOW_MATCH',{market:o.market,lane:'WARREN_DELAYED',signal:warren.signal,direction:warren.direction,offer:w.referenceOffer,...(this.options.includeExpiryReceipt?{expiresAtMs:warren.crossing.expiresAtMs}:{})});
   }
   if(w.outcome==='ERROR')return out('BOOK_INVALID',{market:o.market,lane,reason:w.reason});
  }
  return out('PRICE_REJECTED',{market:o.market,lane,reason:'QUOTE_OUTSIDE_ENTRY_RULES'});
 }
 /** A reconstructed streaming book was already observable; do not invent a
  * REST request beginning after the BTC event. This separate orders-off path
  * validates the actual publication, receipt and availability clocks. */
 priceReconstructedBook(quote:Readonly<{market:string;providerAtMs:number;receivedAtMs:number;
  availableAtMs:number;upOffer:number;downOffer:number}>|null,nowMs:number):ResearchResult {
  const pending=this.#pending;this.#pending=undefined;
  if(!pending)return out('NO_CANDIDATE');
  const {observation:o,champion,warren,input}=pending;
  const lane:Lane=champion?'C52_C53':'WARREN_DELAYED';
  if(!quote)return out('BOOK_INVALID',{market:o.market,lane,reason:'BOOK_MISSING'});
  if(!validTime(nowMs)||nowMs<this.#last){this.#reset();return out('BOOK_INVALID',{market:o.market,lane,reason:'CLOCK_INVALID'});}
  this.#last=nowMs;
  if(quote.market!==o.market)return out('BOOK_INVALID',{market:o.market,lane,reason:'WRONG_MARKET'});
  const clocks=[o.nowMs,o.providerAtMs,o.receivedAtMs,o.marketObservedAtMs,
   quote.providerAtMs,quote.receivedAtMs,quote.availableAtMs];
  if(nowMs>=o.closeMs||clocks.some(t=>!validTime(t)||t>nowMs||nowMs-t>age)||
   quote.providerAtMs>quote.receivedAtMs||quote.receivedAtMs>quote.availableAtMs||
   !validPrice(quote.upOffer)||!validPrice(quote.downOffer)||quote.upOffer+quote.downOffer<1-Number.EPSILON)
   return out('BOOK_INVALID',{market:o.market,lane,reason:'STREAM_EVIDENCE_INVALID'});
  if(champion){
   const c=evaluateV13Strategy({...input,upOffer:quote.upOffer,downOffer:quote.downOffer});
   if(c.freshCross&&c.qualifyingTrigger&&c.entrySideOffer!==null&&
     (c.signal==='SCOUT'||c.signal==='CONFIRM')&&(c.direction==='UP'||c.direction==='DOWN')){
    this.#seen.set(o.market,o.closeMs);
    return out('SHADOW_MATCH',{market:o.market,lane:'C52_C53',signal:c.signal,direction:c.direction,offer:c.entrySideOffer});
   }
  }
  if(warren&&nowMs<warren.crossing.expiresAtMs){
   const offer=warren.direction==='UP'?quote.upOffer:quote.downOffer;
   const cap=warren.signal==='SCOUT'?0.52:0.53;
   if(offer<=cap){
    this.#seen.set(o.market,o.closeMs);
    return out('SHADOW_MATCH',{market:o.market,lane:'WARREN_DELAYED',signal:warren.signal,
     direction:warren.direction,offer,...(this.options.includeExpiryReceipt?{expiresAtMs:warren.crossing.expiresAtMs}:{})});
   }
  }
  return out('PRICE_REJECTED',{market:o.market,lane,reason:'QUOTE_OUTSIDE_ENTRY_RULES'});
 }

}
