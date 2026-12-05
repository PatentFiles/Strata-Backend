import {createKalshiForwardMarket,forwardDate,forwardNumber,type ForwardTestFeeds} from "./kalshiForwardMarket";
import type {RolloverStrikeEvent} from "./rolloverStrikeDiagnostics";
import {BtcFeedDiagnostics,DirectBtcReadTimings,type BtcFeedDiagnostic,type BtcReadTiming} from "./btcFeedDiagnostics";
import {createPublicFeedJsonReader,type PublicFeedReadEvidence} from "./publicFeedJson";
export type {BtcObservation,MarketObservation,ForwardTestFeeds} from "./kalshiForwardMarket";

const COINBASE = "https://api.exchange.coinbase.com/products/BTC-USD/ticker";

export function createPublicForwardTestFeeds(fetchImpl:typeof fetch=fetch,clock:()=>Date=()=>new Date(),monotonicClock:()=>number=()=>performance.now(),observe?:(event:RolloverStrikeEvent)=>void,observeBtc?:(event:BtcFeedDiagnostic)=>void,
  options?:{rolloverEventStrike?: "verified_recovery";observeDirectBtcTiming?:(event:BtcReadTiming)=>void}):ForwardTestFeeds {
const getJson=createPublicFeedJsonReader(fetchImpl,()=>clock().getTime(),monotonicClock);
const btcDiagnostics=new BtcFeedDiagnostics(observeBtc,monotonicClock);
const timings=options?.observeDirectBtcTiming?new DirectBtcReadTimings(options.observeDirectBtcTiming):undefined;
return {
  ...createKalshiForwardMarket(fetchImpl,clock,monotonicClock,observe,options),
  async btc(signal) {
    const attempt=btcDiagnostics.begin();
    const sampled=timings?.sample(attempt);
    let requestStartMs=NaN,headersMs:number|null=null;
    let evidence:PublicFeedReadEvidence|null=null;
    try {
    const raw = await getJson("coinbase","btc_ticker",COINBASE,signal,event=>{
      evidence=event;
      if(sampled && event.outcome==="response")headersMs=event.roundTripMs;
    },sampled?at=>{requestStartMs=at;}:undefined);
    if (!raw || typeof raw !== "object") throw new Error("Coinbase returned malformed BTC data");
    const payload = raw as Record<string, unknown>;
    const price = forwardNumber(payload.price);
    const providerAt = forwardDate(payload.time);
    if (price === null || price <= 0 || !providerAt) {
      throw new Error("Coinbase BTC price or timestamp is unavailable");
    }
    btcDiagnostics.finish(attempt,true,evidence);
    const receivedAt=clock();
    if(sampled)timings?.record(attempt,requestStartMs,providerAt.getTime(),receivedAt.getTime(),headersMs,evidence);
    return {price,providerAt,receivedAt};
    }catch(error){btcDiagnostics.finish(attempt,false,evidence);throw error;}
  },
};
}
export const publicForwardTestFeeds: ForwardTestFeeds = createPublicForwardTestFeeds(fetch,()=>new Date(),()=>performance.now(),event=>{console.info(JSON.stringify(event));},event=>{console.info(JSON.stringify(event));});
