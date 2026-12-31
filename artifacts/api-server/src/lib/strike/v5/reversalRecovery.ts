import type {Pool} from "@workspace/db";
import {randomUUID} from "node:crypto";
import {FIXED_ID,V5_TRIAL_ID,WARREN_V5_BOT_ID} from "./spec";

/** A dead V5 process must not lose an in-flight receipt or restart buying.
 * Claim only its stale generation, atomically disabling new submissions.
 * No authorization from a previous release is reused for new orders. */
export async function claimRecoveryOnly(db:Pick<Pool,"query">) {
  const holder="v5-recovery-"+randomUUID();
  const result=await db.query(`UPDATE private.kalshi_account_worker_lease w
    SET holder_id=$1,fencing_token=w.fencing_token+1,arm_requested=false,
        heartbeat_at=clock_timestamp(),acquired_at=clock_timestamp()
    FROM private.strata_owner_bot_selection s
    JOIN public.v13_production_account a ON a.id=s.execution_account_id AND a.owner_user_id=s.owner_user_id
    WHERE w.execution_account_id=a.id AND w.owner_user_id=a.owner_user_id
      AND w.state='owned' AND NOT w.account_kill AND w.holder_id LIKE 'v5-%'
      AND s.bot_id IN ($2,$3,$4) AND a.subaccount=1 AND a.exchange_index=2
      AND w.heartbeat_at<clock_timestamp()-interval '45 seconds'
    RETURNING a.id,a.owner_user_id,s.bot_id,s.policy_hash,s.release_sha,w.fencing_token`,[holder,WARREN_V5_BOT_ID,V5_TRIAL_ID,FIXED_ID]);
  return result.rows.map(r=>({accountId:String(r.id),ownerId:String(r.owner_user_id),holder,
    policyHash:String(r.policy_hash),releaseSha:String(r.release_sha),fence:Number(r.fencing_token),
    trial:r.bot_id===FIXED_ID?"fixed" as const:r.bot_id===V5_TRIAL_ID,stopping:true as const,exposed:true as const}));
}
