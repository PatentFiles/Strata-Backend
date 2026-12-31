import { randomUUID } from "node:crypto";
import type { Pool } from "@workspace/db";
import { deployedGitSha } from "../../strata/deployedGitSha";
import { dedicatedTelemetryPool } from "../../v13-production/telemetryWriterPool";
import { writeLiveDecisionBatch } from "../../v13-production/liveDecisionAnalytics";
import { buildMarketInput, fetchPublicMarket } from "../v4/marketFeed";
import { intelligence } from "../v4/market";
import { strikeBrtiBufferQuality, strikeLiveBrtiTicks } from "../v4/liveBrtiBuffer";
import { collectV5LiveMarketEvidence } from "./liveMarketEvidence";
import { WARREN_V5_DATA_BOT_ID, WARREN_V5_DATA_PARAMETER_HASH } from "./spec";

/** Genuine BRTI + Kalshi-only collection for independently selectable V5 data mode.
 * No signed venue requests, account balance, order authorizations or custody.
 */
export type V5DataAccount = Readonly<{
  ownerId: string; accountId: string; policyHash: string;
}>;
type ActualMarket = Awaited<ReturnType<typeof fetchPublicMarket>>;
type GenuineMarketReader = () => Promise<ActualMarket>;
type OriginalBRTIReader = typeof strikeLiveBrtiTicks;
type DataSink = (row: V5OriginalDataRecord) => Promise<boolean>;
export type V5OriginalDataRecord = Readonly<{
  id: string; execution_account_id: string; owner_user_id: string;
  observed_at: string; release_commit_sha: string;
  stage: "OBSERVATION"; outcome: "PASS" | "BLOCKED";
  reason_code: string; reason_detail: null;
  market_ticker: string; direction: "NONE"; signal: "PASS";
  direct_source_id: null; policy_hash: string; policy_revision: null;
  configured_stake_cents: null; allocation_preset: null;
  strategy_version: "5.0.0-data";
  strategy_parameter_hash: string;
  facts: Record<string,number|string|boolean|null>;
}>;
// Align the next public read to the first second after minute 14. A fixed
// two-second delay can miss this entire window. Never move or backdate the
// observation timestamp if a response arrives late.
export function nextV5ObservationDelay(nowMs:number) {
  const untilWindow=841_000-nowMs%900_000;
  // Avoid starting another slow read just ahead of the target.
  if(untilWindow>0&&untilWindow<4_000)return untilWindow;
  return 2_000;
}
export type DataCycleResult = { recorded: boolean; reason: string; market: string | null };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HASH = /^[a-f0-9]{64}$/;
const SHA = /^[a-f0-9]{40}$/;
const code = (x:string) => x.toLowerCase().replace(/[^a-z0-9_]/g,"_").slice(0,110) || "unavailable";
let sequence = 0;
export async function actualV5DataSink(row: V5OriginalDataRecord):Promise<boolean> {
  // This telemetry-only writer is the same original live-decision source as
  // Warren V4. No V13 position, intent, cash or fake/future settlement writes.
  const count = await writeLiveDecisionBatch(await dedicatedTelemetryPool(), [row]);
  return count === 1;
}
export async function collectV5DataOnlyCycle(
  account: V5DataAccount,
  options: { market?:GenuineMarketReader; ticks?:OriginalBRTIReader;
    write?:DataSink; now?:()=>number; releaseSha?:string } = {},
):Promise<DataCycleResult> {
  const now = options.now ?? Date.now;
  const observedMs = now();
  const sha = options.releaseSha ?? deployedGitSha();
  if (!UUID.test(account.ownerId)||!HASH.test(account.policyHash)||
      !/^[A-Za-z0-9:_-]{1,128}$/.test(account.accountId)||
      !SHA.test(sha)||!Number.isSafeInteger(observedMs))
    return {recorded:false,reason:"DATA_OWNER_OR_RELEASE_UNVERIFIED",market:null};
  const publicMarket = await (options.market ?? fetchPublicMarket)();
  if (!publicMarket.ok) return {recorded:false,reason:code(publicMarket.reason),market:null};
  const market = publicMarket.ticker;
  const realTicks = (options.ticks ?? strikeLiveBrtiTicks)();
  const last = realTicks.at(-1);
  if (!last || realTicks.length < 121 ||
      strikeBrtiBufferQuality(observedMs).stale && !options.ticks)
    return {recorded:false,reason:"GENUINE_BRTI_HISTORY_UNAVAILABLE",market};
  const at = now();
  const built = buildMarketInput({
    ticker:publicMarket.ticker,openMs:publicMarket.openMs,
    closeMs:publicMarket.closeMs,targetUsd:publicMarket.targetUsd,
    nowMs:at,ticks:realTicks,book:publicMarket.book,
    bookReceivedMs:publicMarket.bookReceivedMs,seq:++sequence,
  });
  if (!built.ok) return {recorded:false,reason:code(built.reason),market};
  let estimate:ReturnType<typeof intelligence>;
  try {estimate = intelligence(built.market);}
  catch {return {recorded:false,reason:"MODEL_OR_PUBLIC_EVIDENCE_INVALID",market};}
  const evidence = collectV5LiveMarketEvidence({market:built.market},at);
  if (!evidence) return {recorded:false,reason:"ORIGINAL_SOURCE_BOOK_INVALID",market};
  const body:Record<string,number|string|boolean|null> = {
    botId:WARREN_V5_DATA_BOT_ID,
    botParameterHash:WARREN_V5_DATA_PARAMETER_HASH,
    strategyId:WARREN_V5_DATA_BOT_ID,strategyVersion:"5.0.0-data",
    decisionStatus:"PASS",decisionReason:"live_observation_only",
    marketTicker:market,evaluationAtMs:at,
    yesProbability:estimate.yesProbability,
    noProbability:estimate.noProbability,
    modelUncertainty:estimate.uncertainty,
    remainingMs:built.market.settlement.closeMs-at,
    executableYesPriceMicros:estimate.yesAskMicros,
    executableNoPriceMicros:estimate.noAskMicros,
    // The V4 probability formula is a BASELINE and NOT a V5 calibrated
    // model. No accepted order, realized fill or profitable claim.
    probabilityCalibrated:false,modelQualification:"UNQUALIFIED",
    actualFillObserved:false,ordersSubmitted:0,
    ...evidence,
  };
  if(Buffer.byteLength(JSON.stringify(body),"utf8")>16_384) return {recorded:false,reason:"FACTS_TOO_LARGE",market};
  const row:V5OriginalDataRecord = {
    id:randomUUID(),execution_account_id:account.accountId,
    owner_user_id:account.ownerId,observed_at:new Date(at).toISOString(),
    release_commit_sha:sha,stage:"OBSERVATION",outcome:"PASS",
    reason_code:"live_observation_only",reason_detail:null,
    market_ticker:market,direction:"NONE",signal:"PASS",
    direct_source_id:null,policy_hash:account.policyHash,
    policy_revision:null,configured_stake_cents:null,allocation_preset:null,
    strategy_version:"5.0.0-data",
    strategy_parameter_hash:WARREN_V5_DATA_PARAMETER_HASH,
    facts:body,
  };
  try{
    const written = await (options.write ?? actualV5DataSink)(row);
    return {recorded:written,reason:written?"ORIGINAL_LIVE_DATA_RECORDED":"TELEMETRY_WRITE_FAILED",market};
  }catch {return {recorded:false,reason:"TELEMETRY_WRITE_FAILED",market};}
}
