import { createPublicKey, verify } from "node:crypto";
import { digest } from "../../warren-value/v3/spec";
import { deployedGitSha } from "../../strata/deployedGitSha";
import { REBOUND } from "./confirmedRebound";
import type { ExecutionEstimate } from "./opportunity";
import type { CalibrationArtifact } from "./probability";
import type { V5QualificationResult } from "./qualification";
import { V5_TRIAL_HASH, WARREN_V5_PARAMETER_HASH } from "./spec";

export type ReleaseScope = {accountId:string;ownerId:string;releaseSha:string;policyHash:string};
export type Manifest = ReleaseScope & {
  mode?:"LIVE_TRIAL";
  feeScheduleDigest:string; rule:string; parameterHash:string; calibrationDigest:string; reportDigest:string;
  evidenceDigest:string; evidenceMs:number; issuedMs:number; expiresMs:number;
  taker:ExecutionEstimate;
};
export type ReleaseRow = {
  execution_account_id:string;owner_user_id:string;release_sha:string;bot_parameter_hash:string;
  calibration_artifact:CalibrationArtifact; calibration_input_digest:string;
  qualification_report:V5QualificationResult;qualification_digest:string;
  signed_manifest:Manifest;reviewer_signature:string;admitted:boolean;
  authorized_at:Date;expires_at:Date;model_evidence_observed_at:Date;
};
export const releaseQuery = `SELECT * FROM private.strata_warren_v5_model_release
  WHERE execution_account_id=$1 AND owner_user_id=$2::uuid AND bot_parameter_hash=$3
  AND release_sha=$4 ORDER BY authorized_at DESC LIMIT 1`;

export function manifestBytes(m:Manifest) {
  return Buffer.from("STRATA_V5_REVIEW_1/" + digest(m),"utf8");
}

// Trust only a separately provisioned, public Ed25519 reviewer key. A database
// flag or a caller-supplied key cannot grant submission authority.
export function verifiedRelease(row:ReleaseRow|undefined,scope:ReleaseScope,now:number,trial=false) {
  const hash=trial?V5_TRIAL_HASH:WARREN_V5_PARAMETER_HASH;
  try {
    if (!row || row.admitted!==true || !Number.isSafeInteger(now)) return null;
    const m=row.signed_manifest, c=row.calibration_artifact, r=row.qualification_report;
    const pub=process.env.STRATA_V5_REVIEW_PUBLIC_KEY;
    if (!pub || !/^[A-Za-z0-9+/]{59}=$/.test(pub) || !/^[A-Za-z0-9+/]{86}==$/.test(row.reviewer_signature)) return null;
    const key=createPublicKey({key:Buffer.from(pub,"base64"),type:"spki",format:"der"});
    if (key.asymmetricKeyType!=="ed25519" ||
        !verify(null,manifestBytes(m),key,Buffer.from(row.reviewer_signature,"base64"))) return null;
    if (!/^[a-f0-9]{40}$/.test(scope.releaseSha) || !/^[a-f0-9]{64}$/.test(scope.policyHash) ||
        m.releaseSha!==scope.releaseSha || m.policyHash!==scope.policyHash ||
        m.ownerId!==scope.ownerId || m.accountId!==scope.accountId ||
        m.ownerId!==row.owner_user_id || m.accountId!==row.execution_account_id ||
        m.releaseSha!==row.release_sha || row.bot_parameter_hash!==hash ||
        m.mode!==(trial?"LIVE_TRIAL":undefined) ||
        !/^[a-f0-9]{64}$/.test(m.feeScheduleDigest) || !/^[a-f0-9]{64}$/.test(m.evidenceDigest) ||
        m.rule!==REBOUND.id || m.parameterHash!==hash ||
        ![m.evidenceMs,m.issuedMs,m.expiresMs].every(Number.isSafeInteger) ||
        m.evidenceMs>m.issuedMs || m.issuedMs>now || m.expiresMs<=now ||
        m.expiresMs-m.issuedMs>86_400_000 || m.issuedMs!==new Date(row.authorized_at).getTime() ||
        m.expiresMs!==new Date(row.expires_at).getTime() ||
        m.evidenceMs!==new Date(row.model_evidence_observed_at).getTime() ||
        m.calibrationDigest!==digest(c) || m.reportDigest!==digest(r) ||
        c.inputDigest!==row.calibration_input_digest || !c.admittedForOpportunityScreening ||
        c.evaluatedThroughMs>m.evidenceMs || c.sampleCounts.train<240 ||
        c.sampleCounts.validation<80 || c.sampleCounts.test<80 ||
        r.version!=="WARREN_V5_RELEASE_QUALIFICATION_1" || r.evidenceDigest!==row.qualification_digest ||
        !Number.isSafeInteger(r.independentMarketCount) || r.independentMarketCount<400 ||
        !Number.isSafeInteger(r.reconciledCompletedMarkets) || m.taker.verified!==true ||
        !Number.isSafeInteger(m.taker.observedAtMs) ||
        m.taker.observedAtMs>m.evidenceMs || now-m.taker.observedAtMs>86_400_000) return null;
    // Only the explicit trial verifier accepts a report that failed solely
    // for lack of fills. The report still says it is NOT a full release.
    if (trial) {
      if (r.admitted!==false || r.reason!=="V5_INSUFFICIENT_ACTUAL_CLOSED_FILLED_MARKETS" ||
          r.reconciledCompletedMarkets!==0 || r.realizedNetMicros!=="0" ||
          r.lower95WinRate!==null || r.actualWinRate!==null || c.holdout.calibrated.expectedCalibrationError>.065)
        return null;
    } else if (r.admitted!==true || r.reason!=="V5_RELEASE_EVIDENCE_QUALIFIED" ||
        r.reconciledCompletedMarkets<100 || !(Number(r.lower95WinRate)>.5) ||
        !/^[1-9]\d*$/.test(r.realizedNetMicros)) return null;
    return {model:c,manifest:m,releaseDigest:digest(m),trial};
  } catch {return null;}
}
export function liveV5Enabled() {
  return process.env.NODE_ENV==="production" && process.env.STRATA_STRIKE_V5_LIVE_ENABLED==="true" &&
    process.env.STRATA_STRIKE_V4_LIVE_ENABLED==="true" && /^[a-f0-9]{40}$/.test(deployedGitSha());
}
