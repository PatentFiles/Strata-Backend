import type {DecisionBrtiEvent} from "../brtiDecisionEvents";
import type {DirectEvaluation} from "./directEntrySource";
import {matchesClassTerms,type ClassExecutionCeiling} from "../v13ClassIocTerms";
import {canonical,type MarketEvidence} from "./types";
import type {V13ApprovedLiveMoneyPolicy} from "../v13LiveMoneyRisk";

// Process-local pointer to an insert acknowledged by the ledger transaction.
// Neither a diagnostic event nor a lookup after restart may issue this pointer.
export type ClassRefusal = Readonly<{
  id:string; ticker:string; direction:DirectEvaluation["direction"]; target:number;
  open:number; close:number; at:number; event:DecisionBrtiEvent; terms:ClassExecutionCeiling;
}>;

export function renewedClassScope(old:ClassExecutionCeiling,next:ClassExecutionCeiling) {
  return matchesClassTerms(old,old.signal,old.observedOffer) &&
    matchesClassTerms(next,next.signal,next.observedOffer) &&
    canonical({...old,signal:next.signal,observedOffer:next.observedOffer,
      executionCeilingMicros:next.executionCeilingMicros}) === canonical(next);
}

export function independentClassCross(r:ClassRefusal,s:DirectEvaluation,prior:DecisionBrtiEvent) {
  const t=s.brti, value=Number(prior.valueUsd),up=s.direction==="UP";
  return !!t && Number.isSafeInteger(r.at) && r.at>0 && s.id!==r.id &&
    s.fresh_cross && s.qualifying_trigger && !s.native_zero && !s.price_retry_of && !s.bot_strategy_id &&
    s.direction===r.direction && s.market_ticker===r.ticker && s.target===r.target &&
    s.market_open_ms===r.open && s.market_close_ms===r.close && s.crossing_key===r.ticker+":first" &&
    s.account_id===r.terms.accountId && s.owner_user_id===r.terms.ownerId &&
    s.worker_pin?.releaseSha===r.terms.releaseSha && s.strategy_parameter_hash===r.terms.parameterHash &&
    s.strategy_parameter_set_id===r.terms.parameterSetId && s.original_oldest_ms>r.at &&
    s.direct_quote_evidence.started>r.at && prior.sourceTimestampMs>r.at && prior.receivedAtMs>r.at &&
    r.event.generation===prior.generation && r.event.continuity===prior.continuity &&
    r.event.sid===prior.sid && r.event.seq<prior.seq && prior.seq<t.seq &&
    prior.generation===t.generation && prior.continuity===t.continuity && prior.sid===t.sid &&
    t.sourceTimestampMs>prior.sourceTimestampMs && t.receivedAtMs>prior.receivedAtMs &&
    t.sourceTimestampMs-prior.sourceTimestampMs<=5000 && t.receivedAtMs-prior.receivedAtMs<=5000 &&
    Number.isFinite(value) && value>0 && Number(t.valueUsd)===s.btc_price &&
    (up ? value<=s.target && s.btc_price>s.target : value>=s.target && s.btc_price<s.target) &&
    s.previous_side===(value===s.target?"AT":value>s.target?"UP":"DOWN");
}

// The planner can refuse on price before walking depth or checking fee ages.
// Require a coherent, current, exact book even for a refusal receipt.
export function refusedAskMicros(book:MarketEvidence,c:ClassExecutionCeiling,
  p:V13ApprovedLiveMoneyPolicy,now:number):number|null {
  const {fee}=book;
  if (!matchesClassTerms(c,c.signal,c.observedOffer) || !Number.isSafeInteger(now) ||
      !Number.isSafeInteger(book.observedAtMs) || now<book.observedAtMs ||
      now-book.observedAtMs>p.maxQuoteAgeMs || !Number.isSafeInteger(fee.verifiedAtMs) ||
      now<fee.verifiedAtMs || now-fee.verifiedAtMs>p.maxFeeEvidenceAgeMs ||
      fee.policyVersion!==p.feePolicyVersion || fee.sourceUrl!==p.feeSourceUrl ||
      fee.formulaVersion!==p.feeFormulaVersion || fee.cashRisk?.modelFingerprint!==c.cashModel ||
      !Array.isArray(book.asks)||!book.asks.length||book.asks.length>1000) return null;
  const micros=(v:string)=>/^0\.\d{1,4}$/.test(v)?Math.round(Number(v)*1e6):0;
  const ask=micros(book.bestAskDollars);
  if(ask<=c.executionCeilingMicros || ask>=1e6)return null;
  let lowest=1e6;
  for (const level of book.asks) {
    const price=micros(level.priceDollars);
    if (!price || price<ask || price>=1e6 || !Number.isFinite(Number(level.availableContracts)) ||
        Number(level.availableContracts)<=0) return null;
    lowest=Math.min(price,lowest);
  }
  return lowest===ask ? ask : null;
}
