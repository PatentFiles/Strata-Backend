import {publicFeedRetryAfterMs} from "./publicFeedJson";

const DISPLAY_ORIGIN="https://api.elections.kalshi.com/trade-api/v2/markets";
const OPEN="?series_ticker=KXBTC15M&status=open&limit=100";
const DISPLAY_CACHE_MS=8_000;
const DISCOVERY_RETRY_CACHE_MS=2_500;
const BTC_MARKET_WINDOW_MS=900_000;

/** Open-list display caching must not retain a prior market past its known
 * exchange close. Missing/malformed or not-yet-published metadata gets a
 * short bounded cache; exact detail retains the normal cache. */
function displayCacheLifetime(ticker:string|undefined,payload:unknown,observedAtMs:number):number{
 if(ticker!==undefined)return DISPLAY_CACHE_MS;
 const markets=(payload as {markets?:unknown[]}|null)?.markets;
 if(!Array.isArray(markets)||!Number.isFinite(observedAtMs))return DISCOVERY_RETRY_CACHE_MS;
 let earliestClose=Infinity;
 for(const row of markets){
  if(!row||typeof row!=="object")continue;
  const m=row as Record<string,unknown>;
  if(typeof m.ticker!=="string"||!/^KXBTC15M-/i.test(m.ticker)||
   typeof m.open_time!=="string"||typeof m.close_time!=="string"||
   (m.status!=="active"&&m.status!=="open"))continue;
  const open=Date.parse(m.open_time),close=Date.parse(m.close_time);
  if(!Number.isFinite(open)||!Number.isFinite(close)||close-open!==BTC_MARKET_WINDOW_MS||
   open>observedAtMs||close<=observedAtMs)continue;
  earliestClose=Math.min(earliestClose,close);
 }
 return Number.isFinite(earliestClose)
  ?Math.min(DISPLAY_CACHE_MS,earliestClose-observedAtMs):DISCOVERY_RETRY_CACHE_MS;
}
const MAX_CACHE_KEYS=32;
const DISPLAY_MIN_REQUEST_INTERVAL_MS=500;
type DisplayThrottlePhase="provider_429"|"local_cooldown"|"local_budget";
type DisplayEndpoint="open_list"|"market_detail";
type DisplayThrottleEvent={
 event:"kalshi_display_throttle";provider:"kalshi";endpoint:DisplayEndpoint;phase:DisplayThrottlePhase;
};
const LOCAL_DIAGNOSTIC_SAMPLE_MS=30_000;
type Result={status:number;payload:unknown;observedAtMs?:number;retryAfterSeconds?:number};

/** Public chart/paper dashboard proxy only. Never feed its cache or local
 * budget into the live signal, fee, order-book or signed account paths. */
export function createKalshiDisplayProxy(
 fetchImpl:typeof fetch=(...args)=>fetch(...args),
 mono:()=>number=()=>performance.now(), wall:()=>number=Date.now,
 observe:(event:DisplayThrottleEvent)=>void=event=>console.info(JSON.stringify(event)),
){
 const cached=new Map<string,{expires:number;response:Result}>();
 const inFlight=new Map<string,Promise<Result>>();
 let credits=2,creditAt=0,holdUntil=0,lastMono=0,throttleGeneration=0;
 function now(){
  const n=mono();
  if(!Number.isFinite(n)||n<0)throw Error("display_clock_invalid");
  return lastMono=Math.max(n,lastMono);
 }
 const lastLocalDiagnostic=new Map<string,number>();
 const limited=(delay:number,phase:DisplayThrottlePhase,endpoint:DisplayEndpoint,at:number):Result=>{
  // Keep provider events countable. Sample local refusals per phase and
  // endpoint, with an at-most-four-key diagnostic map for this singleton.
  const key=`${phase}:${endpoint}`;
  if(phase==="provider_429"||at-(lastLocalDiagnostic.get(key)??-Infinity)>=LOCAL_DIAGNOSTIC_SAMPLE_MS){
   if(phase!=="provider_429")lastLocalDiagnostic.set(key,at);
   queueMicrotask(()=>{try{observe({event:"kalshi_display_throttle",provider:"kalshi",endpoint,phase});}catch{/* Diagnostics never change display responses. */}});
  }
  return {status:429,payload:{error:"Kalshi display data is temporarily rate-limited"},retryAfterSeconds:Math.max(1,Math.ceil(delay/1000))};
 };
 return async(ticker?:string):Promise<Result>=>{
  if(ticker!==undefined&&!/^[A-Za-z0-9-]{1,128}$/.test(ticker))return {status:400,payload:{error:"Invalid market ticker"}};
  const path=ticker===undefined?OPEN:"/"+encodeURIComponent(ticker);
  const endpoint=ticker===undefined?"open_list":"market_detail";
  const n=now();
  if(n<holdUntil)return limited(holdUntil-n,"local_cooldown",endpoint,n);
  const hit=cached.get(path);
  if(hit&&n<hit.expires)return hit.response;
  if(hit)cached.delete(path);
  const existing=inFlight.get(path);
  if(existing)return existing;
  // Permit the normal cold-start open-list plus exact-detail pair, not an unbounded burst.
  credits=Math.min(2,credits+(n-creditAt)/DISPLAY_MIN_REQUEST_INTERVAL_MS);
  creditAt=n;
  if(credits<1||inFlight.size>=2)return limited(DISPLAY_MIN_REQUEST_INTERVAL_MS,"local_budget",endpoint,n);
  credits--;
  const generation=throttleGeneration;
  const task=(async():Promise<Result>=>{
   try{
    const response=await fetchImpl(DISPLAY_ORIGIN+path,{headers:{Accept:"application/json"},signal:AbortSignal.timeout(4_000),cache:"no-store",credentials:"omit",redirect:"error"});
    if(response.status===429){
     const receipt=now();
     const delay=Math.max(1000,publicFeedRetryAfterMs(response.headers.get("retry-after"),wall())??30_000);
     holdUntil=Math.max(holdUntil,Math.min(Number.MAX_SAFE_INTEGER,receipt+delay));
     throttleGeneration++;
     cached.clear();
     return limited(holdUntil-receipt,"provider_429",endpoint,receipt);
    }
    const payload:unknown=await response.json();
    if(!response.ok)return {status:response.status,payload};
    const envelope=payload&&typeof payload==="object"?payload as {market?:unknown;markets?:unknown[]}:null;
    if(!envelope||(ticker===undefined?!Array.isArray(envelope.markets):!envelope.market&&!Array.isArray(envelope.markets)))
     return {status:502,payload:{error:"Invalid Kalshi display data"}};
    const result:Result={status:response.status,payload:ticker!==undefined&&envelope.market?{markets:[envelope.market]}:payload,observedAtMs:wall()};
    const received=now();
    // An older concurrent success cannot refill the cache during a newer hold.
    if(generation!==throttleGeneration||received<holdUntil)return limited(holdUntil-received,"local_cooldown",endpoint,received);
    while(cached.size>=MAX_CACHE_KEYS)cached.delete(cached.keys().next().value!);
    cached.set(path,{expires:received+displayCacheLifetime(ticker,result.payload,result.observedAtMs!),response:result});
    return result;
   }catch{return {status:502,payload:{error:"Unable to reach Kalshi market data"}};}
  })();
  inFlight.set(path,task);
  try{return await task;}finally{if(inFlight.get(path)===task)inFlight.delete(path);}
 };
}
