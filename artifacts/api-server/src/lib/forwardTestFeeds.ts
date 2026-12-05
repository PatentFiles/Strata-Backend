import {createKalshiForwardMarket,type ForwardTestFeeds} from "./kalshiForwardMarket";
import type {RolloverStrikeEvent} from "./rolloverStrikeDiagnostics";
import type {BtcFeedDiagnostic,BtcReadTiming} from "./btcFeedDiagnostics";
import {createDecisionBrtiReader} from "./strata/brtiDecisionFeed";
export type {BtcObservation,MarketObservation,ForwardTestFeeds} from "./kalshiForwardMarket";

/** Server forward analysis uses the same authenticated in-process publisher as
 * the trading input, never a fallback venue or a cached advisory tick. */
export function createPublicForwardTestFeeds(fetchImpl:typeof fetch=fetch,clock:()=>Date=()=>new Date(),monotonicClock:()=>number=()=>performance.now(),observe?:(event:RolloverStrikeEvent)=>void,_observeBtc?:(event:BtcFeedDiagnostic)=>void,
  options?:{rolloverEventStrike?: "verified_recovery";observeDirectBtcTiming?:(event:BtcReadTiming)=>void}):ForwardTestFeeds {
 return {...createKalshiForwardMarket(fetchImpl,clock,monotonicClock,observe,options),btc:createDecisionBrtiReader()};
}
export const publicForwardTestFeeds: ForwardTestFeeds = createPublicForwardTestFeeds();
