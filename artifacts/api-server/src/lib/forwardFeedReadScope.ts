import {joinAbortableProtectiveRead} from "./strata/protectivePreparationDeadline";
import type {ForwardTestFeeds} from "./forwardTestFeeds";
export const FORWARD_FEED_DEADLINE_MS=8_000;
export type FeedAbortCause="none"|"timeout"|"shutdown"|"sibling_failure"|"external_abort";
export class PublicFeedThrottleError extends Error {
 constructor(message:string,readonly provider:"coinbase"|"kalshi",readonly endpoint:"btc_ticker"|"market_discovery"|"market_detail"|"market_event_metadata",readonly phase:"provider_429"|"local_cooldown",readonly remainingMs:number){super(message);}
}
export class ExactMarketExpiredDuringRead extends Error {
 constructor(){super("Kalshi returned no current market");this.name="ExactMarketExpiredDuringRead";}
}
export type ForwardReadFailure = Readonly<{
 source:"btc"|"market"|"scope";
 cause:Exclude<FeedAbortCause,"sibling_failure">;
 btcPending:boolean;
 marketPending:boolean;
 throttle?:Readonly<{provider:PublicFeedThrottleError['provider'];endpoint:PublicFeedThrottleError['endpoint'];phase:PublicFeedThrottleError['phase'];remainingMs:number}>;
}>;
export function feedAbortCause(signal?:AbortSignal):FeedAbortCause {
 if(!signal?.aborted)return "none";
 try {
  const name=signal.reason?.name;
  return name==="TimeoutError"?"timeout":name==="ForwardFeedShutdown"?"shutdown":
   name==="ForwardFeedSiblingFailure"?"sibling_failure":"external_abort";
 }catch{return "external_abort";}
}
/** One unchanged deadline across parallel BTC and exact/current-market reads. On failure,
 * abort and settle sibling requests BEFORE another serialized cycle can start.
 * All production readers honor AbortSignal; never reuse observations on error.
 * Optional deadline injection is for deterministic offline tests only. */
export async function readForwardCycleFeeds(feeds:ForwardTestFeeds,priorTicker:string|undefined,
 parent?:AbortSignal,deadline:AbortSignal=AbortSignal.timeout(FORWARD_FEED_DEADLINE_MS),
 onFailure?:(failure:ForwardReadFailure)=>void,protectiveJoin=false) {
 const scope=new AbortController();
 const shutdown=()=>scope.abort(new DOMException("Producer stopped","ForwardFeedShutdown"));
 const timedOut=()=>scope.abort(deadline.reason);
 parent?.addEventListener("abort",shutdown,{once:true});
 deadline.addEventListener("abort",timedOut,{once:true});
 if(parent?.aborted)shutdown();else if(deadline.aborted)timedOut();
 const pending:Promise<unknown>[]=[];
 let btcPending=false,marketPending=false;
 const failure:{source:ForwardReadFailure["source"]}={source:"scope"};
 const read=async<T,>(source:"btc"|"market",run:()=>Promise<T>):Promise<T>=>{
  try{
   scope.signal.throwIfAborted();
   const value=await (protectiveJoin?joinAbortableProtectiveRead(scope.signal,run):run());
   if(source==="btc")btcPending=false;else marketPending=false;
   return value;
  }catch(error){
   if(!scope.signal.aborted&&failure.source==="scope")failure.source=source;
   throw error;
  }
 };
 try {
  scope.signal.throwIfAborted();
  // Promise callbacks also capture a synchronous throw without losing the
  // sibling handle; every started task participates in settlement below.
  btcPending=marketPending=true;
  const btcRead=Promise.resolve().then(()=>read("btc",()=>feeds.btc(scope.signal)));
  // A held position already identifies its contract. New-window discovery is
  // unrelated to its exit/settlement and can be unavailable during rollover.
  // Read that exact ticker directly; never substitute the new market on failure.
  const marketRead=Promise.resolve().then(()=>read("market",()=>feeds.market(priorTicker,scope.signal)));
  pending.push(btcRead,marketRead);
  const [btc,market]=await Promise.all([btcRead,marketRead]);
  scope.signal.throwIfAborted();
  return {btc,market};
 }catch(error){
  if(onFailure){
   const cause=feedAbortCause(scope.signal);
   const throttle=error instanceof PublicFeedThrottleError?{provider:error.provider,endpoint:error.endpoint,phase:error.phase,remainingMs:error.remainingMs}:undefined;
   try{onFailure({source:failure.source,cause:cause==="sibling_failure"?"external_abort":cause,btcPending,marketPending,...(throttle?{throttle}:{})});}catch{/* diagnostics cannot change the cycle */}
  }
  if(!scope.signal.aborted)scope.abort(new DOMException("Peer feed failed","ForwardFeedSiblingFailure"));
  await Promise.allSettled(pending);
  throw error;
 }finally{
  parent?.removeEventListener("abort",shutdown);
  deadline.removeEventListener("abort",timedOut);
 }
}
