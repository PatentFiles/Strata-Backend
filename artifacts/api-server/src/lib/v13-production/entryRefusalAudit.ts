/** Audit only: never grants dispatch or cancellation authority. */
const codes=["final_ask_above_sealed_limit","fee_comparison_refused","quote_stale_or_invalid",
 "fee_evidence_stale_or_invalid","reconciliation_stale_or_invalid","source_changed","source_stale_or_invalid"] as const;
export type EntryRefusalAuditCode=typeof codes[number];
const codesSet=new Set<unknown>(codes);
const marks=new WeakMap<Error,EntryRefusalAuditCode>();
export function isEntryRefusalAuditCode(value:unknown):value is EntryRefusalAuditCode{return codesSet.has(value);}
export function recordEntryRefusalAudit(error:unknown,code:EntryRefusalAuditCode):void{
 if(error instanceof Error)marks.set(error,code);
}
export function getEntryRefusalAudit(error:unknown):EntryRefusalAuditCode|undefined{
 return error instanceof Error?marks.get(error):undefined;
}

export const PREPARE_ENTRY_PRICE_REFUSAL = "live_money_best_ask_above_signal_ceiling";
type PrepareEntryPriceFacts = Readonly<{
  priceClass?: "SCOUT"|"CONFIRM";
  referenceOfferMicros: number;
  effectiveCeilingMicros: number;
  recheckAskMicros: number;
}>;
const preparePriceMarks = new WeakMap<Error,PrepareEntryPriceFacts>();
const validMicros=(n:unknown):n is number => typeof n==="number"&&Number.isSafeInteger(n)&&n>0&&n<1_000_000;
/** This projection is owner-history telemetry only. Never use it to authorize an order or retry. */
export function normalizePrepareEntryPriceFacts(input:Readonly<Record<string,unknown>>|undefined):PrepareEntryPriceFacts|undefined{
  if(!input)return undefined;
  const {referenceOfferMicros,effectiveCeilingMicros,recheckAskMicros,priceClass}=input;
  if(priceClass!==undefined){
    if((priceClass!=="SCOUT"&&priceClass!=="CONFIRM")||
       !validMicros(referenceOfferMicros)||!validMicros(effectiveCeilingMicros)||!validMicros(recheckAskMicros)||
       effectiveCeilingMicros!==(priceClass==="SCOUT"?520000:530000)||
       referenceOfferMicros>effectiveCeilingMicros||recheckAskMicros<=effectiveCeilingMicros)return undefined;
    return Object.freeze({priceClass,referenceOfferMicros,effectiveCeilingMicros,recheckAskMicros});
  }
  if(validMicros(referenceOfferMicros)&&validMicros(effectiveCeilingMicros)&&validMicros(recheckAskMicros)&&
     effectiveCeilingMicros<=referenceOfferMicros&&recheckAskMicros>effectiveCeilingMicros)
    return Object.freeze({referenceOfferMicros,effectiveCeilingMicros,recheckAskMicros});
  return undefined;
}
export function recordPrepareEntryPriceFacts(error:unknown,price:Readonly<{
  priceClass?:string;referenceOffer:number|null;effectiveCeiling:number|null;bestAskDollars:number|null;
}>|undefined):void{
  if(!(error instanceof Error)||error.message!==PREPARE_ENTRY_PRICE_REFUSAL||!price)return;
  const micros=(dollars:number|null)=>dollars===null?null:Math.round(dollars*1_000_000);
  const facts=normalizePrepareEntryPriceFacts({priceClass:price.priceClass,referenceOfferMicros:micros(price.referenceOffer),
    effectiveCeilingMicros:micros(price.effectiveCeiling),recheckAskMicros:micros(price.bestAskDollars)});
  if(facts)preparePriceMarks.set(error,facts);
}
export function getPrepareEntryPriceFacts(error:unknown):PrepareEntryPriceFacts|undefined{
  return error instanceof Error?preparePriceMarks.get(error):undefined;
}

// Opaque, per-invocation telemetry only. Never infer refusal from a thrown
// Error's identity, text, or an order ID that a later tick could reuse.
const possiblePosts = new WeakSet<object>();
export function markPossibleEntryPost(token?:object):void {
  if(token && typeof token==="object")possiblePosts.add(token);
}
export function confirmEntryNotPosted(token?:object):void {
  if(token)possiblePosts.delete(token);
}
export function entryPostUncertain(token:object):boolean {
  return possiblePosts.has(token);
}
