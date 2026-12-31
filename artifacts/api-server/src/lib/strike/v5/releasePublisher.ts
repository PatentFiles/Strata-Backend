import { randomUUID } from "node:crypto";
import type { Pool } from "@workspace/db";
import { digest } from "../../warren-value/v3/spec";
import { trainV5Calibration, type SettledMarketSample } from "./probability";
import { assessV5ReleaseQualification, type V5ExecutedMarketOutcome } from "./qualification";
import { REBOUND } from "./confirmedRebound";
import { V5_TRIAL_HASH, WARREN_V5_PARAMETER_HASH } from "./spec";
import type { ExecutionEstimate } from "./opportunity";
import { verifiedRelease, type ReleaseScope, type Manifest } from "./modelRelease";

// Offline reviewer input. No HTTP route, runtime signer, self-approval or
// synthetic fallback. Reviewer independently checks original venue receipts.
export type Review = ReleaseScope & {
  mode?:"LIVE_TRIAL";
  feeScheduleDigest:string;
  samples: readonly (SettledMarketSample & {observationDigest:string;outcomeReceiptDigest:string})[];
  trades: readonly (V5ExecutedMarketOutcome & {rule:string;accountId:string;ownerId:string})[];
  taker:ExecutionEstimate; evidenceMs:number;issuedMs:number;expiresMs:number;
};
export function buildRelease(review:Review) {
  const receipts=new Set<string>();
  function unique(hash:string) {
    if (!/^[a-f0-9]{64}$/.test(hash)||receipts.has(hash)) throw Error("v5_release_receipt_duplicate_or_invalid");
    receipts.add(hash);
  }
  const seen=new Set<number>();
  const checkWindow=(t: SettledMarketSample|V5ExecutedMarketOutcome)=>{
    const lag=t.observedAtMs-(t.closeMs-60_000);
    if (t.closeMs%900_000 || seen.has(t.closeMs) || lag<REBOUND.entryDelayMs ||
        lag>=REBOUND.entryDelayMs+REBOUND.maxBookAgeMs || t.closeMs>review.evidenceMs)
      throw Error("v5_release_timing_or_overlap");
    seen.add(t.closeMs);
  };
  const samples=review.samples.map(s=>{
    unique(s.observationDigest);unique(s.outcomeReceiptDigest);checkWindow(s);
    return {ticker:s.ticker,observedAtMs:s.observedAtMs,closeMs:s.closeMs,
      rawYesProbability:s.rawYesProbability,actualYes:s.actualYes};
  });
  const calibration=trainV5Calibration(samples);
  const markets=new Set(samples.map(s=>s.ticker));
  for (const t of review.trades) {
    unique(t.cashLedgerDigest);unique(t.settlementReceiptDigest);checkWindow(t);
    if (markets.has(t.ticker) || t.observedAtMs<=calibration.evaluatedThroughMs ||
        t.accountId!==review.accountId || t.ownerId!==review.ownerId ||
        t.rule!==REBOUND.id || t.filledContracts>REBOUND.maxContracts ||
        t.closedWin!==(BigInt(t.realizedNetMicros)>0n) ||
        BigInt(t.realizedNetMicros)>BigInt(t.filledContracts)*1_000_000n)
      throw Error("v5_release_unverified_or_in_sample_trade");
  }
  const report=assessV5ReleaseQualification({calibration,completedTrades:review.trades,
    evidenceObservedAtMs:review.evidenceMs});
  const trial=review.mode==="LIVE_TRIAL";
  if (review.mode!==undefined && !trial) throw Error("v5_release_mode_invalid");
  if (trial) {
    if (review.trades.length || report.reason!=="V5_INSUFFICIENT_ACTUAL_CLOSED_FILLED_MARKETS")
      throw Error("v5_trial_requires_independent_calibration_and_no_trade_claims");
  } else if (!report.admitted) throw Error(report.reason);
  const {accountId,ownerId,releaseSha,policyHash,evidenceMs,issuedMs,expiresMs,taker}=review;
  const manifest:Manifest={accountId,ownerId,releaseSha,policyHash,feeScheduleDigest:review.feeScheduleDigest,rule:REBOUND.id,
    ...(trial?{mode:"LIVE_TRIAL" as const}:{}),
    parameterHash:trial?V5_TRIAL_HASH:WARREN_V5_PARAMETER_HASH,evidenceDigest:digest(review),calibrationDigest:digest(calibration),
    reportDigest:digest(report),evidenceMs,issuedMs,expiresMs,taker};
  return {manifest,calibration,report};
}

export async function publishReviewedRelease(db:Pick<Pool,"query">,review:Review,signature:string) {
  const {manifest:m,calibration:c,report:r}=buildRelease(review);
  const row={execution_account_id:m.accountId,owner_user_id:m.ownerId,release_sha:m.releaseSha,
    bot_parameter_hash:m.parameterHash,calibration_artifact:c,calibration_input_digest:c.inputDigest,
    qualification_report:r,qualification_digest:r.evidenceDigest,signed_manifest:m,
    reviewer_signature:signature,admitted:true,authorized_at:new Date(m.issuedMs),
    expires_at:new Date(m.expiresMs),model_evidence_observed_at:new Date(m.evidenceMs)};
  if(!verifiedRelease(row,review,Date.now(),review.mode==="LIVE_TRIAL")) throw Error("v5_review_signature_or_expiry_invalid");
  const result=await db.query(`INSERT INTO private.strata_warren_v5_model_release
    (id,execution_account_id,owner_user_id,bot_parameter_hash,release_sha,calibration_input_digest,
     calibration_artifact,qualification_report,qualification_digest,model_evidence_observed_at,
     authorized_at,expires_at,admitted,signed_manifest,reviewer_signature)
    SELECT $1,a.id,a.owner_user_id,$4,$5,$6,$7,$8,$9,$10,$11,$12,true,$13,$14
    FROM public.v13_production_account a JOIN public.v13_live_money_policy p ON p.id=a.policy_id
    WHERE a.id=$2 AND a.owner_user_id=$3::uuid AND p.execution_account_id=a.id
      AND a.fee_artifact_digest=$16 AND p.policy_hash=$15 AND p.state='APPROVED' AND a.execution_enabled=false
      AND clock_timestamp() >= $11 AND clock_timestamp() < $12
      AND NOT EXISTS (
        SELECT 1 FROM jsonb_to_recordset($17::jsonb) AS x(ticker text,"observedAtMs" bigint,
          "closeMs" bigint,"observationDigest" text,"outcomeReceiptDigest" text,
          "rawYesProbability" double precision,"actualYes" boolean)
        WHERE NOT EXISTS (
          SELECT 1 FROM private.strata_warren_v5_live_source s
          WHERE s.execution_account_id=a.id AND s.owner_user_id=a.owner_user_id
            AND s.market_ticker=x.ticker AND s.evidence_digest=x."observationDigest"
            AND s.outcome_receipt_digest=x."outcomeReceiptDigest"
            AND s.original_evidence->>'strategy_version'='5.0.0-data'
            AND s.observed_at=to_timestamp(x."observedAtMs" / 1000.0)
            AND s.market_close_at=to_timestamp(x."closeMs" / 1000.0)
            AND s.raw_yes_probability_ppm=round(x."rawYesProbability"*1000000)
            AND s.outcome=CASE WHEN x."actualYes" THEN 'YES' ELSE 'NO' END
            AND s.outcome_verified_at BETWEEN s.market_close_at AND $10
        )
      ) RETURNING id`,
    [randomUUID(),m.accountId,m.ownerId,m.parameterHash,m.releaseSha,c.inputDigest,c,r,r.evidenceDigest,
      row.model_evidence_observed_at,row.authorized_at,row.expires_at,m,signature,m.policyHash,m.feeScheduleDigest,JSON.stringify(review.samples)]);
  if(result.rows.length!==1)throw Error("v5_publish_owner_policy_or_clock_changed");
  return result.rows[0].id as string;
}
