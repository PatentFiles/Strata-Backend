import type { StrikeOwnedExchange } from "../v4/ownedExchange";
import { buildMarketInput } from "../v4/marketFeed";
import { intelligence } from "../v4/market";
import { strikeBrtiBufferQuality, strikeLiveBrtiTicks } from "../v4/liveBrtiBuffer";
import { beginPublicKalshiRead, emitReadRateLimitDiagnostic } from "../../readOnlyRateLimit";
import { collectV5LiveMarketEvidence } from "./liveMarketEvidence";
import { confirmedRebound, REBOUND, validPrice, type ReboundMarket } from "./confirmedRebound";

const sleep=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));
type Row=Record<string,unknown>;
const row=(r:unknown):Row=>r && typeof r==="object" && !Array.isArray(r) ? r as Row : {};
function units(s:unknown,places:number) {
  if(typeof s!=="string" || !/^(0|[1-9]\d*)(\.\d+)?$/.test(s))return NaN;
  const [whole,fraction=""]=s.split(".");
  if(fraction.length>places)return NaN;
  const value=Number(whole+fraction.padEnd(places,"0"));
  return Number.isSafeInteger(value)?value:NaN;
}

export function reversalBars(ticker:string,closeMs:number,candles:unknown):ReboundMarket|null {
  if(!Array.isArray(candles))return null;
  function read(endMs:number) {
    const matches=(candles as unknown[]).map(row).filter(r=>r.end_period_ts===endMs/1000);
    if(matches.length!==1)return null;
    const r=matches[0]!,ask=row(r.yes_ask),price=row(r.price);
    const closeAsk=units(ask.close_dollars??ask.close,6),lowAsk=units(ask.low_dollars??ask.low,6);
    const lowTrade=units(price.low_dollars??price.low,6),volumeHundredths=units(r.volume_fp??r.volume,2);
    if(![closeAsk,lowAsk,lowTrade].every(validPrice)||lowAsk>closeAsk||!(volumeHundredths>0))return null;
    return {endMs,closeAsk,lowAsk,lowTrade,volumeHundredths};
  }
  const previous=read(closeMs-120_000),recovery=read(closeMs-60_000);
  return previous&&recovery?{ticker,closeMs,previous,recovery}:null;
}

export function reversalListing(list:unknown,closeMs:number) {
  if(!Array.isArray(list))return null;
  const current=list.map(row).filter(m=>m.status==="active" && Date.parse(String(m.close_time))===closeMs &&
    Date.parse(String(m.open_time))===closeMs-900_000);
  if(current.length!==1)return null;
  const m=current[0]!,ranges=m.price_ranges,ticker=String(m.ticker),targetUsd=String(m.floor_strike);
  if (!/^KXBTC15M-[A-Z0-9-]{8,64}$/.test(ticker) || closeMs%900_000 ||
      m.strike_type!=="greater_or_equal" || !String(m.rules_primary).includes("BRTI") ||
      m.price_level_structure!=="tapered_deci_cent" || !/^\d{1,9}(\.\d{1,2})?$/.test(targetUsd) ||
      !Array.isArray(ranges) || ranges.length!==3 ||
      ![[0,100000,1000],[100000,900000,10000],[900000,1000000,1000]].every((band,i)=>
        ["start","end","step"].every((k,j)=>units(row(ranges[i])[k],6)===band[j])))return null;
  return {ticker,targetUsd};
}

// The minute-14 bar must actually be published before the quote request.
// No later polling for a better price and no final-minute candle or outcome.
export function reversalCandlePath(ticker:string,boundary:number) {
  if(!/^KXBTC15M-[A-Z0-9-]{8,64}$/.test(ticker)||!Number.isSafeInteger(boundary)||
      boundary<1_000_000_000_000 || (boundary+60_000)%900_000!==0)throw Error("v5_candle_scope_invalid");
  return "/series/KXBTC15M/markets/"+ticker+"/candlesticks?start_ts="+(boundary/1000-119)+
    "&end_ts="+boundary/1000+"&period_interval=1";
}

export async function reversalMarket(exchange:StrikeOwnedExchange,closeMs:number,stopped:()=>boolean) {
  const boundary=closeMs-60_000, target=boundary+REBOUND.entryDelayMs;
  const deadline=target+REBOUND.maxBookAgeMs;
  const listing=await exchange.readMarketJson("/markets?series_ticker=KXBTC15M&status=open&limit=5");
  const selected=reversalListing(listing.markets,closeMs);
  if(!selected || Date.now()>=target || stopped())return null;
  const {ticker,targetUsd}=selected;
  if(Date.now()<boundary)await sleep(boundary-Date.now());
  let bars:ReboundMarket|null=null;
  const path=reversalCandlePath(ticker,boundary);
  for(let tries=0;tries<3 && Date.now()>=boundary && Date.now()<target && !stopped();tries++) {
    // Share the existing KXBTC15M series cooldown across every ticker.
    // Never create a new throttle bucket when the market rolls over.
    const attempt=beginPublicKalshiRead(fetch,"/series/KXBTC15M");
    if(attempt.blocked){emitReadRateLimitDiagnostic(attempt.blocked);return null;}
    const response=await fetch("https://external-api-read.kalshi.com/trade-api/v2"+path,
      {redirect:"error",credentials:"omit",signal:AbortSignal.timeout(Math.max(1,target-Date.now()))});
    if(response.status===429)emitReadRateLimitDiagnostic(attempt.limited(response.headers.get("retry-after")));
    if(!response.ok)return null;
    attempt.success();
    const data=row(await response.json());
    if(data.ticker!==undefined&&data.ticker!==ticker)return null;
    bars=reversalBars(ticker,closeMs,data.candlesticks);
    if(bars)break;
    await sleep(200);
  }
  const publishedMs=Date.now();
  if(!bars||!confirmedRebound(bars)||publishedMs>=target||stopped())return null;
  await sleep(target-publishedMs);
  const requestedMs=Date.now();
  if(requestedMs<target || requestedMs>=deadline || stopped())return null;
  const book=await exchange.readMarketJson("/markets/"+ticker+"/orderbook",AbortSignal.timeout(deadline-requestedMs));
  const now=Date.now();
  if(now>=deadline||stopped()||strikeBrtiBufferQuality(now).stale)return null;
  const built=buildMarketInput({ticker,closeMs,openMs:closeMs-900_000,targetUsd,nowMs:now,
    ticks:strikeLiveBrtiTicks(),book,bookReceivedMs:now,seq:1});
  if(!built.ok)return null;
  const e=collectV5LiveMarketEvidence({market:built.market},now);
  if(!e)return null;
  const estimate=intelligence(built.market);
  const yesDepth=Math.floor(e.v5YesBidDepthHundredths/100),noDepth=Math.floor(e.v5NoBidDepthHundredths/100);
  return {market:ticker,nowMs:now,closeMs,sourceObservedAtMs:e.v5BRTISourceAtMs,bookObservedAtMs:now,
    tickMicros:1000,quoteSequence:e.v5BookSequence,rawYesProbability:estimate.yesProbability,
    modelUncertainty:estimate.uncertainty,marketMetadataDigest:built.market.settlement.officialTermsDigest,
    yes:{bidMicros:e.v5YesBidMicros,askMicros:e.v5YesAskMicros,bidDepthContracts:yesDepth,askDepthContracts:noDepth},
    no:{bidMicros:e.v5NoBidMicros,askMicros:e.v5NoAskMicros,bidDepthContracts:noDepth,askDepthContracts:yesDepth},
    reversal:{bars,publishedMs,book:{ticker,requestedMs,receivedMs:now,
      yesBidMicros:e.v5YesBidMicros,yesAskMicros:e.v5YesAskMicros,yesAskDepthHundredths:e.v5NoBidDepthHundredths}}};
}
