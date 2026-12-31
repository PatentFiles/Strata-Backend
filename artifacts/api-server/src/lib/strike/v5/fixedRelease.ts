import {unresolvedEconomicExposureSQL} from "../../strata/economicExitDischargeScope";
import {createPublicKey,verify} from "node:crypto";
import {digest} from "../../warren-value/v3/spec";
import {FIXED_ID,FIXED_HASH,FIXED_RULE,FIXED_HISTORY} from "./spec";
import {type ReleaseScope,releaseQuery,verifiedRelease} from "./modelRelease";
import type {V5Mode} from "./spec";

type DB={query(sql:string,args:unknown[]):Promise<{rows:any[]}>};
type Terms=ReleaseScope & {feeScheduleDigest:string;issuedMs:number;expiresMs:number};
const sha=(s:unknown)=>typeof s==="string"&&/^[a-f0-9]{64}$/.test(s);
export const fixedInput=digest(FIXED_HISTORY);
const definition={kind:"FIXED_RULE_NO_CALIBRATION",inputDigest:fixedInput,rule:FIXED_RULE};

// The offline reviewer authorizes the exact fixed rule, its historical
// evidence, account, fees, policy and build. This cannot admit any V5 model.
export function fixedManifest(t:Terms){
  if(!sha(t.policyHash)||!sha(t.feeScheduleDigest)||!/^[a-f0-9]{40}$/.test(t.releaseSha)||
     !/^[A-Za-z0-9:_-]{1,128}$/.test(t.accountId)||
     !/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(t.ownerId)||
     !Number.isSafeInteger(t.issuedMs)||!Number.isSafeInteger(t.expiresMs)||
     t.issuedMs<FIXED_HISTORY.last*1000||t.expiresMs<=t.issuedMs||t.expiresMs-t.issuedMs>86_400_000)
    throw Error("fixed_reversal_scope_invalid");
  return {mode:"FIXED_REVERSAL_LIVE" as const,rule:FIXED_RULE.id,parameterHash:FIXED_HASH,
    evidenceDigest:fixedInput,accountId:t.accountId,ownerId:t.ownerId,policyHash:t.policyHash,
    releaseSha:t.releaseSha,feeScheduleDigest:t.feeScheduleDigest,issuedMs:t.issuedMs,expiresMs:t.expiresMs};
}
export function fixedBytes(m:ReturnType<typeof fixedManifest>){
  return Buffer.from("STRATA_FIXED_REVERSAL_V1/"+digest(m),"utf8");
}
export function fixedReceipt(row:Record<string,any>|undefined,scope:ReleaseScope,now:number){
  try{
    const pub=process.env.STRATA_V5_REVIEW_PUBLIC_KEY;
    if(!row||row.admitted!==true||!pub||!/^[A-Za-z0-9+/]{59}=$/.test(pub)||
       !/^[A-Za-z0-9+/]{86}==$/.test(row.reviewer_signature)||!Number.isSafeInteger(now))return null;
    const m=fixedManifest({...scope,feeScheduleDigest:row.signed_manifest.feeScheduleDigest,
      issuedMs:new Date(row.authorized_at).getTime(),expiresMs:new Date(row.expires_at).getTime()});
    if(row.execution_account_id!==m.accountId||row.owner_user_id!==m.ownerId||row.release_sha!==m.releaseSha||
       row.bot_parameter_hash!==FIXED_HASH||row.calibration_input_digest!==fixedInput||
       row.qualification_digest!==fixedInput||digest(row.calibration_artifact)!==digest(definition)||
       digest(row.qualification_report)!==fixedInput||new Date(row.model_evidence_observed_at).getTime()!==FIXED_HISTORY.last*1000||
       now<m.issuedMs||now>=m.expiresMs||digest(row.signed_manifest)!==digest(m))return null;
    const key=createPublicKey({key:Buffer.from(pub,"base64"),type:"spki",format:"der"});
    if(key.asymmetricKeyType!=="ed25519"||!verify(null,fixedBytes(m),key,Buffer.from(row.reviewer_signature,"base64")))return null;
    return {model:null,manifest:m,releaseDigest:digest(m),fixed:true as const};
  }catch{return null;}
}
export async function activeReceipt(db:DB,scope:ReleaseScope,hash:string,mode:V5Mode,now:number){
  const rows=(await db.query(releaseQuery,[scope.accountId,scope.ownerId,hash,scope.releaseSha])).rows;
  return mode==="fixed"?fixedReceipt(rows[0],scope,now):verifiedRelease(rows[0],scope,now,mode);
}

// Verify the exact detached review offline before opening a publisher connection.
// The trust anchor comes from the operator's configuration, never the review packet.
export function verifyFixedApproval(t:Terms,signature:string){
  if(!process.env.STRATA_V5_REVIEW_PUBLIC_KEY)throw Error("fixed_independent_reviewer_public_key_required");
  const m=fixedManifest(t);
  const row={execution_account_id:m.accountId,owner_user_id:m.ownerId,release_sha:m.releaseSha,
    signed_manifest:m,reviewer_signature:signature,bot_parameter_hash:FIXED_HASH,admitted:true,
    authorized_at:new Date(m.issuedMs),expires_at:new Date(m.expiresMs),calibration_input_digest:fixedInput,
    calibration_artifact:definition,qualification_report:FIXED_HISTORY,qualification_digest:fixedInput,
    model_evidence_observed_at:new Date(FIXED_HISTORY.last*1000)};
  if(!fixedReceipt(row,m,Date.now()))throw Error("fixed_review_signature_or_time_invalid");
  return {m,row};
}

// The reviewer can pre-authorize an INACTIVE choice while a different bot is
// saved and the actual worker is disarmed. Saving this choice then closes the
// old START authority before a new ARM. Never renew an enabled selected bot.
// Lock account, approved policy and lease through the single INSERT. The API
// has no release write grant. No financial or worker row is changed here.
export async function publishFixed(db:DB,t:Terms,signature:string){
  const {m,row}=verifyFixedApproval(t,signature);
  const result=await db.query(`INSERT INTO private.strata_warren_v5_model_release
    (id,execution_account_id,owner_user_id,bot_parameter_hash,release_sha,calibration_input_digest,
     calibration_artifact,qualification_report,qualification_digest,model_evidence_observed_at,
     authorized_at,expires_at,admitted,signed_manifest,reviewer_signature)
    SELECT gen_random_uuid(),a.id,a.owner_user_id,$3,$4,$5,$6,$7,$5,$8,$9,$10,true,$11,$12
    FROM public.v13_production_account a JOIN public.v13_live_money_policy p ON p.id=a.policy_id
    JOIN private.kalshi_account_worker_lease w ON w.execution_account_id=a.id AND w.owner_user_id=a.owner_user_id
    WHERE a.id=$1 AND a.owner_user_id=$2::uuid AND p.execution_account_id=a.id
      AND p.policy_hash=$13 AND p.state='APPROVED' AND a.fee_artifact_digest=$14
      AND p.created_by=a.owner_user_id::text AND p.approved_by=a.owner_user_id::text
      AND a.subaccount=1 AND a.exchange_index=2 AND a.commissioned AND a.cash_precision_verified
      AND a.blocked_reason IS NULL AND a.reserved_micros=0 AND w.arm_requested IS FALSE
      AND (
        (NOT a.execution_enabled AND a.kill_switch AND
          ((w.state='killed' AND w.account_kill) OR (w.state='released' AND NOT w.account_kill)))
        OR
        (a.execution_enabled AND NOT a.kill_switch AND w.state='released' AND NOT w.account_kill
          AND EXISTS (SELECT 1 FROM private.strata_owner_bot_selection s WHERE s.execution_account_id=a.id
            AND s.owner_user_id=a.owner_user_id AND s.bot_id<>$15 AND s.policy_hash=p.policy_hash))
      )
      AND NOT EXISTS (SELECT 1 FROM private.strata_owner_arm_attempt r
        WHERE r.execution_account_id=a.id AND r.owner_user_id=a.owner_user_id AND r.control_epoch=a.owner_control_epoch
          AND r.state IN ('PREPARING','READY','STARTING') AND r.expires_at>clock_timestamp())
      AND NOT EXISTS (SELECT 1 FROM public.v13_production_position pos WHERE pos.account_id=a.id
        AND (pos.quantity_hundredths<>0 OR pos.basis_micros<>0))
      AND NOT EXISTS (SELECT 1 FROM public.v13_production_intent i WHERE i.account_id=a.id AND
        (i.terminal IS DISTINCT FROM TRUE OR i.state IN ('PREPARED','DISPATCHED','UNKNOWN') OR i.reserved_micros<>0)
        ${unresolvedEconomicExposureSQL("i.account_id","i.client_order_id","i.kind")})
      AND NOT EXISTS (SELECT 1 FROM private.strata_emergency_exit_reservations x WHERE x.execution_account_id=a.id
        AND x.state IN ('PREPARED','DISPATCHED','UNKNOWN')
        ${unresolvedEconomicExposureSQL("x.execution_account_id","x.client_order_id")})
      AND clock_timestamp()>=$9 AND clock_timestamp()<$10
    FOR SHARE OF a,p,w NOWAIT RETURNING id`,
    [m.accountId,m.ownerId,FIXED_HASH,m.releaseSha,fixedInput,definition,FIXED_HISTORY,
     row.model_evidence_observed_at,row.authorized_at,row.expires_at,m,signature,m.policyHash,m.feeScheduleDigest,FIXED_ID]);
  if(result.rows.length!==1)throw Error("fixed_stopped_account_review_changed");
  return result.rows[0].id;
}
