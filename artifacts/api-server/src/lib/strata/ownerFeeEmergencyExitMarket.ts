import {joinAbortableProtectiveRead} from "./protectivePreparationDeadline";
import {verifyOwnedFeeMetadata} from "./ownedMarketFeeMetadata";
import {PERSONAL_MARKET_METADATA_HOST} from "./personalExchangeRead";
/**
 * Exact-market Kalshi fee verification for READ-ONLY emergency-exit assessment.
 * This cannot approve a PDF, a fee-source grant, an execution policy or an order.
 * No trade is ever sent. Every request is GET, fixed-host and fail-closed.
 */
export type EmergencyExactFee =
  | {ok:true;marketTicker:string;fingerprint:string;observedAtMs:number;marketOpen:true}
  | {ok:false;reason:string};
const fail=(reason:string):EmergencyExactFee=>({ok:false,reason});
const TICKER=/^KXBTC15M-[A-Za-z0-9-]+$/;
const MAX_BYTES=256000;
async function json(path:string,transport:typeof fetch,external?:AbortSignal):Promise<Record<string,unknown>>{
  const url=PERSONAL_MARKET_METADATA_HOST+path;
  external?.throwIfAborted();
  const timeout=AbortSignal.timeout(8000);
  const signal=external?AbortSignal.any([timeout,external]):timeout;
  const request=()=>transport(url,{method:"GET",redirect:"error",cache:"no-store",
    headers:{Accept:"application/json"},signal});
  const response=await (external?joinAbortableProtectiveRead(signal,request):request());
  if(response.status!==200||(response.url&&response.url!==url)||
    response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase()!=="application/json")
    throw Error("emergency_exact_market_api_unavailable");
  const len=Number(response.headers.get("content-length")??"0");
  if(!Number.isSafeInteger(len)||len>MAX_BYTES)throw Error("emergency_exact_market_response_invalid");
  const bytes=new Uint8Array(await (external?joinAbortableProtectiveRead(signal,()=>response.arrayBuffer()):response.arrayBuffer()));
  if(bytes.length<2||bytes.length>MAX_BYTES)
    throw Error("emergency_exact_market_response_invalid");
  const value=JSON.parse(new TextDecoder().decode(bytes)) as unknown;
  if(!value||typeof value!=="object"||Array.isArray(value))
    throw Error("emergency_exact_market_response_invalid");
  return value as Record<string,unknown>;
}
export async function readExactEmergencyFeeEvidence(
  ticker:string,clock:()=>number=Date.now,transport:typeof fetch=fetch,external?:AbortSignal,
):Promise<EmergencyExactFee>{
  if(!TICKER.test(ticker))return fail("emergency_exact_market_invalid");
  const begun=clock();
  if(!Number.isSafeInteger(begun)||begun<=0)return fail("emergency_exact_market_clock_invalid");
  try {
    const marketPayload=await json("/markets/"+encodeURIComponent(ticker),transport,external);
    const market=marketPayload.market as Record<string,unknown>|null;
    if(!market||typeof market!=="object"||Array.isArray(market)||
       market.ticker!==ticker||!["open","active"].includes(String(market.status??""))||
       (market.exchange_index!==undefined&&market.exchange_index!==2))
      return fail("emergency_exact_market_closed_or_mismatched");
    const eventTicker=market.event_ticker;
    if(typeof eventTicker!=="string"||!TICKER.test(eventTicker))
      return fail("emergency_exact_market_event_invalid");
    const reads=[
      json("/series/KXBTC15M",transport,external),
      json("/events/"+encodeURIComponent(eventTicker),transport,external),
      json("/series/fee_changes?series_ticker=KXBTC15M&show_historical=false&limit=100",transport,external),
      json("/events/fee_changes?event_ticker="+encodeURIComponent(eventTicker)+
          "&show_historical=false&limit=100",transport,external),
    ] as const;
    const [seriesPayload,eventPayload,seriesChangesPayload,eventChangesPayload]=await Promise.all(reads).catch(async error=>{if(external)await Promise.allSettled(reads);throw error;});
    const finished=clock();
    if(!Number.isSafeInteger(finished)||finished<begun||finished-begun>3000)
      return fail("emergency_exact_market_evidence_stale");
    const proof=verifyOwnedFeeMetadata({
      marketTicker:ticker,marketPayload,seriesPayload,eventPayload,
      seriesChangesPayload,eventChangesPayload,observedAtMs:begun,nowMs:finished,
    });
    if(!proof.ok)return fail(proof.reason);
    return {ok:true,marketTicker:ticker,fingerprint:proof.fingerprint,
      observedAtMs:proof.verifiedAtMs,marketOpen:true};
  }catch{return fail("emergency_exact_market_api_unavailable");}
}
