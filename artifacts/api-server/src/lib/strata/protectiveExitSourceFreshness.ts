import {V13_CHAMPION_PARAMETER_SET,V13_CHAMPION_PARAMETER_HASH} from "@workspace/v13-strategy";
/** Remaining lifetime of the persisted prepareExit strategy evidence. The age
 * is measured by PostgreSQL; the dispatcher subtracts monotonic elapsed after
 * this read, including COMMIT and signing. Never substitute a newer source.
 * A finite negative result means intact evidence has expired. Null means the
 * evidence is invalid and must not authorize known-no-send cleanup. */
export function protectiveExitSourceRemainingMs(owned:unknown,maxAge:unknown,age:unknown,market:string):number|null {
 if(!owned||typeof owned!=="object"||Array.isArray(owned)||
    typeof maxAge!=="number"||!Number.isSafeInteger(maxAge)||maxAge<=0||maxAge>5000||
    typeof age!=="number"||!Number.isFinite(age)||age<0)return null;
 const o=owned as Record<string,unknown>,s=o.source;
 if(!s||typeof s!=="object"||Array.isArray(s))return null;
 const source=s as Record<string,unknown>;
 const direct=o.sourceDirectHeldId!==undefined;
 if(typeof source.id!=="string"||!source.id||
    (direct?(o.sourceDirectHeldId!==source.id||o.sourcePaperEvaluationId!==undefined||
      !((source.evaluation_source==="direct_held_live_v1"&&source.execution_environment==="LIVE_OBSERVATION")||
        (source.evaluation_source==="direct_held_simulation_v1"&&source.execution_environment==="SIMULATION"))):o.sourcePaperEvaluationId!==source.id)||
    source.market_ticker!==market||source.feed_freshness!=="current"||
    source.strategy_parameter_set_id!==V13_CHAMPION_PARAMETER_SET.id||
    source.strategy_parameter_hash!==V13_CHAMPION_PARAMETER_HASH||
    typeof source.evaluated_at!=="string"||!Number.isFinite(Date.parse(source.evaluated_at)))return null;
 const ages=["btc_provider_age_ms","btc_receive_age_ms","market_age_ms"].map(k=>source[k]);
 if(!ages.every((x):x is number=>typeof x==="number"&&Number.isFinite(x)&&x>=0))return null;
 let remaining=maxAge-age-Math.max(...ages as number[]);
 if(direct){
  const evaluated=Date.parse(source.evaluated_at as string),oldest=source.original_oldest_ms,close=source.market_close_ms;
  if(typeof oldest!=="number"||!Number.isSafeInteger(oldest)||oldest<0||oldest>evaluated||
     typeof close!=="number"||!Number.isSafeInteger(close)||close<=evaluated)return null;
  remaining=Math.min(remaining,maxAge-age-(evaluated-oldest),close-evaluated-age-1);
  // The authenticated BRTI publisher expires delivered events after 3 seconds.
  // Charge that original provider timestamp at the wire as well as at custody.
  if(source.brti!==undefined){
   const tick=source.brti as Record<string,unknown>|null;
   const provider=tick?.sourceTimestampMs;
   if(!tick||typeof provider!=="number"||!Number.isSafeInteger(provider)||provider<=0||
      provider>evaluated||evaluated-provider!==source.btc_provider_age_ms)return null;
   remaining=Math.min(remaining,3000-age-(evaluated-provider));
  }
 }
 return Number.isFinite(remaining)?remaining:null;
}

export const SEALED_HELD_EXPIRY_BASIS="sealed_held_source_v1";
/** Can only shorten known-no-send retirement, never authorize a send. */
export function isSealedHeldExitExpired(
 owned:unknown,maxAge:unknown,observedAt:unknown,market:string,account:string,owner:string,
):boolean{
 if(!owned||typeof owned!=="object"||typeof observedAt!=="number"||!Number.isSafeInteger(observedAt))return false;
 const o=owned as {sourceDirectHeldId?:unknown;source?:Record<string,unknown>},s=o.source;
 if(typeof o.sourceDirectHeldId!=="string"||!s||s.evaluation_source!=="direct_held_live_v1"||
    s.execution_environment!=="LIVE_OBSERVATION"||s.account_id!==account||s.owner_user_id!==owner||
    typeof s.evaluated_at!=="string")return false;
 const at=Date.parse(s.evaluated_at);
 if(!Number.isSafeInteger(at)||at<=0||observedAt<=at)return false;
 const lifetime=protectiveExitSourceRemainingMs(owned,maxAge,observedAt-at,market);
 return lifetime!==null&&lifetime<0;
}
