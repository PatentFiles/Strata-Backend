import {publicFeedRetryAfterMs} from "./publicFeedJson";

const DISPLAY_ORIGIN="https://api.elections.kalshi.com/trade-api/v2/markets";
const OPEN="?series_ticker=KXBTC15M&status=open&limit=100";
const DISPLAY_CACHE_MS=8_000;
const MAX_CACHE_KEYS=32;
const DISPLAY_MIN_REQUEST_INTERVAL_MS=500;
type Result={status:number;payload:unknown;observedAtMs?:number;retryAfterSeconds?:number};

/** Public chart/paper dashboard proxy only. Never feed its cache or local
 * budget into the live signal, fee, order-book or signed account paths. */
export function createKalshiDisplayProxy(
 fetchImpl:typeof fetch=(...args)=>fetch(...args),
 mono:()=>number=()=>performance.now(), wall:()=>number=Date.now,
){
 const cached=new Map<string,{expires:number;response:Result}>();
 const inFlight=new Map<string,Promise<Result>>();
 let credits=2,creditAt=0,holdUntil=0,lastMono=0,throttleGeneration=0;
 function now(){
  const n=mono();
  if(!Number.isFinite(n)||n<0)throw Error("display_clock_invalid");
  return lastMono=Math.max(n,lastMono);
 }
 const limited=(delay:number):Result=>({status:429,payload:{error:"Kalshi display data is temporarily rate-limited"},retryAfterSeconds:Math.max(1,Math.ceil(delay/1000))});
 return async(ticker?:string):Promise<Result>=>{
  if(ticker!==undefined&&!/^[A-Za-z0-9-]{1,128}$/.test(ticker))return {status:400,payload:{error:"Invalid market ticker"}};
  const path=ticker===undefined?OPEN:"/"+encodeURIComponent(ticker);
  const n=now();
  if(n<holdUntil)return limited(holdUntil-n);
  const hit=cached.get(path);
  if(hit&&n<hit.expires)return hit.response;
  if(hit)cached.delete(path);
  const existing=inFlight.get(path);
  if(existing)return existing;
  // Permit the normal cold-start open-list plus exact-detail pair, not an unbounded burst.
  credits=Math.min(2,credits+(n-creditAt)/DISPLAY_MIN_REQUEST_INTERVAL_MS);
  creditAt=n;
  if(credits<1||inFlight.size>=2)return limited(DISPLAY_MIN_REQUEST_INTERVAL_MS);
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
     return limited(holdUntil-receipt);
    }
    const payload:unknown=await response.json();
    if(!response.ok)return {status:response.status,payload};
    const envelope=payload&&typeof payload==="object"?payload as {market?:unknown;markets?:unknown[]}:null;
    if(!envelope||(ticker===undefined?!Array.isArray(envelope.markets):!envelope.market&&!Array.isArray(envelope.markets)))
     return {status:502,payload:{error:"Invalid Kalshi display data"}};
    const result:Result={status:response.status,payload:ticker!==undefined&&envelope.market?{markets:[envelope.market]}:payload,observedAtMs:wall()};
    const received=now();
    // An older concurrent success cannot refill the cache during a newer hold.
    if(generation!==throttleGeneration||received<holdUntil)return limited(holdUntil-received);
    while(cached.size>=MAX_CACHE_KEYS)cached.delete(cached.keys().next().value!);
    cached.set(path,{expires:received+DISPLAY_CACHE_MS,response:result});
    return result;
   }catch{return {status:502,payload:{error:"Unable to reach Kalshi market data"}};}
  })();
  inFlight.set(path,task);
  try{return await task;}finally{if(inFlight.get(path)===task)inFlight.delete(path);}
 };
}
