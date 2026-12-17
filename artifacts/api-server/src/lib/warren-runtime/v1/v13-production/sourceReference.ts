import {assertValueSource} from '../experiments/bindings';
import {verifiedExperiment} from '../experiments/profiles';
import {assertWarrenSourceReference} from "../strategies/warrenBuffettSourceReference";
import {WARREN_BOT} from "../strategies/warrenBotIdentity";
import {evaluateV13Strategy,previousBufferFromSide,type V13Decision} from "../base-strategy/index";
import {requireProof} from "./types";

/** The generic IOC planner supports legacy strategy caps. Production must bind
 * its reference price to the exact current champion classification instead of
 * trusting an independently stored entry_offer field. No rounding or slippage
 * allowance: the canonical producer stores this same classifier value. */
export function assertChampionSourceReference(value:unknown):V13Decision {
  requireProof(value!==null&&typeof value==="object"&&!Array.isArray(value),
    "production_source_reference_mismatch");
  const source=value as Record<string,unknown>;
  const finite=(v:unknown):number|null=>typeof v==="number"&&Number.isFinite(v)?v:null;
  const classified=evaluateV13Strategy({
    marketTicker:typeof source.market_ticker==="string"?source.market_ticker:null,
    btcPrice:finite(source.btc_price),target:finite(source.target),
    previousBuffer:previousBufferFromSide(typeof source.previous_side==="string"?source.previous_side:null),
    velocity:finite(source.velocity),upOffer:finite(source.up_offer),downOffer:finite(source.down_offer),
    freshness:"current",position:null,
  });
  requireProof(classified.signal===source.signal&&classified.direction===source.direction&&
    classified.qualifyingTrigger&&classified.freshCross,"production_source_classification_mismatch");
  requireProof(typeof source.entry_offer==="number"&&Number.isFinite(source.entry_offer)&&
    classified.entrySideOffer!==null&&Number.isFinite(classified.entrySideOffer)&&
    source.entry_offer===classified.entrySideOffer,
    "production_source_reference_mismatch");
  return classified;
}

/** Different signal algorithms retain different source proof rules; no fallback. */
export function assertAuthorizedEntrySourceReference(value:unknown):V13Decision {
 const id=value&&typeof value==='object'&&!Array.isArray(value)?(value as Record<string,unknown>).bot_strategy_id:undefined;
 if(id===WARREN_BOT){
  if(verifiedExperiment((value as Record<string,unknown>).warren_experiment)?.profile.entry==='SETTLEMENT_VALUE')return assertValueSource(value);
  return assertWarrenSourceReference(value);
 }
 requireProof(id===undefined||id===null,'production_bot_identity_unsupported');
 return assertChampionSourceReference(value);
}
