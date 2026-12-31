import { randomUUID } from "node:crypto";
import type { Pool } from "@workspace/db";
import { digest } from "../../warren-value/v3/spec";

/** Original recorded LIVE market decisions; no modeled fills or backfilled prices. */
export type OriginalLiveDecision = Readonly<{
  id: string; observed_at: Date|string; recorded_at: Date|string;
  market_ticker: string; strategy_version: string; stage: string;
  outcome: string; reason_code: string; facts: Record<string,unknown>;
}>;
export type V5OriginalObservation = Readonly<{
  originalId:string; market:string; observedMs:number; closeMs:number;
  horizonSeconds:number; probabilityPpm:number; uncertaintyPpm:number;
  yesAskMicros:number; noAskMicros:number;
  source:"OWNER_V4_1_IMMUTABLE_LIVE_DECISION"|"OWNER_V5_DATA_ONLY_ORIGINAL";
  provenanceDigest:string; original:OriginalLiveDecision;
}>;
const TICKER=/^KXBTC15M-\d{2}(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)\d{6}(?:-(00|15|30|45))?$/;
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const probability=(p:number)=>Number.isFinite(p)&&p>=0&&p<=1;
const ask=(p:number)=>Number.isSafeInteger(p)&&p>0&&p<1_000_000;
const interval=(n:number)=>Number.isSafeInteger(n)&&n>0&&n<=900_000;
function time(v:Date|string):number|null {
  const n=v instanceof Date?v.getTime():Date.parse(v);
  return Number.isSafeInteger(n)?n:null;
}
function numericFact(row:Record<string,unknown>,name:string):number {
  const v=row[name];
  if(typeof v==="number") return v;
  if(typeof v==="string"&&/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(v))return Number(v);
  return Number.NaN;
}
/** One prespecified decision at 120+/-5 seconds per market.
 * Both PASS and BLOCKED recorded observations are eligible to eliminate
 * post-selection bias from only qualified price signals. */
export function selectOriginalV5Observations(
  records:readonly OriginalLiveDecision[],horizonMs=120_000,toleranceMs=5_000,
):V5OriginalObservation[] {
  if(!interval(horizonMs)||!Number.isSafeInteger(toleranceMs)||
    toleranceMs<0||toleranceMs>10_000)throw Error("v5_observation_horizon_invalid");
  const picked=new Map<string,V5OriginalObservation>();
  for(const row of records) {
    if(!UUID.test(row.id)||!["4.1.0","5.0.0-data"].includes(row.strategy_version)||
      row.stage!=="OBSERVATION"||!["PASS","BLOCKED"].includes(row.outcome)||
      !TICKER.test(row.market_ticker))continue;
    const observedMs=time(row.observed_at),recordedMs=time(row.recorded_at);
    if(observedMs===null||recordedMs===null||recordedMs<observedMs||
      recordedMs-observedMs>30_000||!row.facts||
      typeof row.facts!=="object"||Array.isArray(row.facts)||
      row.facts.marketTicker!==row.market_ticker||
      row.facts.strategyVersion!==row.strategy_version)continue;
    const p=numericFact(row.facts,"yesProbability");
    const u=numericFact(row.facts,"modelUncertainty");
    const remaining=numericFact(row.facts,"remainingMs");
    const yes=numericFact(row.facts,"executableYesPriceMicros");
    const no=numericFact(row.facts,"executableNoPriceMicros");
    if(!probability(p)||!probability(u)||!interval(remaining)||
      Math.abs(remaining-horizonMs)>toleranceMs||!ask(yes)||!ask(no))continue;
    const closeMs=observedMs+remaining;
    if(!Number.isSafeInteger(closeMs)||closeMs<=observedMs||
      closeMs>recordedMs+900_000)continue;
    const original:OriginalLiveDecision={
      id:row.id,observed_at:new Date(observedMs).toISOString(),
      recorded_at:new Date(recordedMs).toISOString(),
      market_ticker:row.market_ticker,strategy_version:row.strategy_version,
      stage:row.stage,outcome:row.outcome,reason_code:row.reason_code,facts:row.facts,
    };
    const candidate:V5OriginalObservation={
      originalId:row.id,market:row.market_ticker,observedMs,closeMs,
      horizonSeconds:Math.round(remaining/1000),
      probabilityPpm:Math.round(p*1_000_000),
      uncertaintyPpm:Math.round(u*1_000_000),
      yesAskMicros:yes,noAskMicros:no,
      source:row.strategy_version==="4.1.0"?"OWNER_V4_1_IMMUTABLE_LIVE_DECISION":"OWNER_V5_DATA_ONLY_ORIGINAL",
      provenanceDigest:digest(original),original,
    };
    const prior=picked.get(row.market_ticker);
    const distance=Math.abs(remaining-horizonMs);
    const priorDistance=prior?Math.abs(prior.closeMs-prior.observedMs-horizonMs):Infinity;
    if(!prior||distance<priorDistance||
      (distance===priorDistance&&observedMs<prior.observedMs))
      picked.set(row.market_ticker,candidate);
  }
  return [...picked.values()].sort((a,b)=>a.closeMs-b.closeMs);
}
/** Source page is account+owner scoped. Missing a page is never imputed as zero. */
export async function readOriginalV5Observations(pool:Pick<Pool,"query">,
  accountId:string,ownerId:string,
  range:{fromMs:number;throughMs:number;maxRows?:number;reversalOnly?:boolean}) {
  if(!/^[A-Za-z0-9:_-]{1,128}$/.test(accountId)||!UUID.test(ownerId)||
    !Number.isSafeInteger(range.fromMs)||!Number.isSafeInteger(range.throughMs)||
    range.fromMs>=range.throughMs||range.throughMs-range.fromMs>86_400_000||
    range.throughMs>Date.now()||!Number.isSafeInteger(range.maxRows??80_000)||
    (range.maxRows??80_000)>80_000||(range.maxRows??80_000)<1)
    throw Error("v5_recorded_market_scope_invalid");
  const maxRows=range.maxRows??80_000;
  const sql="SELECT id::text,observed_at,recorded_at,market_ticker,strategy_version,"+
    "stage,outcome,reason_code,facts FROM private.strata_live_decision_log_v1 "+
    "WHERE execution_account_id=$1 AND owner_user_id=$2::uuid "+
    "AND observed_at >= $3 AND observed_at < $4 "+
    "AND strategy_version IN ('4.1.0','5.0.0-data') AND stage='OBSERVATION' "+
    "AND outcome IN ('PASS','BLOCKED') AND facts ? 'yesProbability' "+
    "ORDER BY observed_at,id LIMIT $5";
  const {rows}=await pool.query<OriginalLiveDecision>(sql,
    [accountId,ownerId,new Date(range.fromMs),new Date(range.throughMs),maxRows+1]);
  if(rows.length>maxRows)throw Error("v5_source_history_truncated");
  if(range.reversalOnly) return selectOriginalV5Observations(rows.filter(r=>
    r.strategy_version==="5.0.0-data" && numericFact(r.facts,"remainingMs")>58_000),58_500,500);
  return selectOriginalV5Observations(rows);
}
/** Append original point-in-time evidence; no maker quote, trade or cash write. */
export async function appendOriginalV5Observations(pool:Pool,
  accountId:string,ownerId:string,samples:readonly V5OriginalObservation[]) {
  if(samples.length>96||!UUID.test(ownerId)||
    !/^[A-Za-z0-9:_-]{1,128}$/.test(accountId))
    throw Error("v5_source_import_scope_invalid");
  // The explicit owner read precedes ON CONFLICT. Otherwise a foreign owner
  // could see an existing market/horizon conflict as a misleading success.
  const originalOwner=(await pool.query<{owner_user_id:string}>(
    "SELECT owner_user_id::text AS owner_user_id FROM public.v13_production_account WHERE id=$1",
    [accountId])).rows;
  if(originalOwner.length!==1||originalOwner[0]?.owner_user_id!==ownerId)
    throw Error("v5_source_account_owner_mismatch");
  let inserted=0;
  const sql="INSERT INTO private.strata_warren_v5_live_source "+
    "(id,execution_account_id,owner_user_id,market_ticker,observed_at,market_close_at,"+
    "score_horizon_seconds,raw_yes_probability_ppm,model_uncertainty_ppm,"+
    "yes_ask_micros,no_ask_micros,evidence_digest,original_evidence) "+
    "VALUES($1,$2,$3::uuid,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) "+
    "ON CONFLICT (execution_account_id,market_ticker,score_horizon_seconds) DO NOTHING";
  for(const row of samples) {
    if(!["OWNER_V4_1_IMMUTABLE_LIVE_DECISION","OWNER_V5_DATA_ONLY_ORIGINAL"].includes(row.source)||
      !TICKER.test(row.market)||!UUID.test(row.originalId)||
      !/^[a-f0-9]{64}$/.test(row.provenanceDigest)||
      row.provenanceDigest!==digest(row.original)||
      row.original.market_ticker!==row.market||row.original.id!==row.originalId||
      (row.original.strategy_version==="5.0.0-data")!==(row.source==="OWNER_V5_DATA_ONLY_ORIGINAL"))
      throw Error("v5_source_original_evidence_changed");
    const source=selectOriginalV5Observations([row.original],
      row.horizonSeconds*1000,5_000)[0];
    if(!source||source.observedMs!==row.observedMs||source.closeMs!==row.closeMs||
      source.probabilityPpm!==row.probabilityPpm||
      source.uncertaintyPpm!==row.uncertaintyPpm||
      source.yesAskMicros!==row.yesAskMicros||
      source.noAskMicros!==row.noAskMicros||
      source.provenanceDigest!==row.provenanceDigest)
      throw Error("v5_source_observation_fields_changed");
    const result=await pool.query(sql,[randomUUID(),accountId,ownerId,row.market,
      new Date(row.observedMs),new Date(row.closeMs),row.horizonSeconds,
      row.probabilityPpm,row.uncertaintyPpm,row.yesAskMicros,
      row.noAskMicros,row.provenanceDigest,JSON.stringify(row.original)]);
    inserted+=result.rowCount??0;
  }
  return {eligibleIndependentMarkets:samples.length,appended:inserted,
    ordersSubmitted:0,executionAuthority:"NONE" as const};
}
