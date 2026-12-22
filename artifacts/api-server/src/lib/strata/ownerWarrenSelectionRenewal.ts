import {randomUUID} from "node:crypto";
import {pool} from "@workspace/db";
import {STRIKE_WARREN_BOT,STRIKE_WARREN_BOT_HASH} from "../strategies/warrenStrikeIdentity";
import {hasRecordedOwnerPolicyApproval} from "../strategies/ownerApprovedPolicyRenewal";
import {ownerArmFence,assertOwnerArmFence} from "./ownerArmContext";
import {armTransaction,requireArm,type ArmDatabase} from "./ownerArmStore";

type Scope={ownerId:string;accountId:string;releaseSha:string;policyHash:string;botId:string;botRevision:number};
const SHA=/^[a-f0-9]{40}$/;

/** Exact-owner ARM release renewal only. Preserve the previously approved
 * bot, selection fingerprint and financial terms. Never START or place orders.
 * The account and original ARM control epoch are verified transactionally. */
export async function renewWarrenReleaseOnArm(scope:Scope,db:ArmDatabase=pool):Promise<void>{
  if(scope.botId!==STRIKE_WARREN_BOT)return; // C52/C53 stays independent.
  const f=ownerArmFence();
  requireArm(f?.phase==="PREPARING"&&f.ownerId===scope.ownerId&&f.accountId===scope.accountId&&
    f.sha===scope.releaseSha&&SHA.test(scope.releaseSha),"owner_arm_bot_release_fence_unverified");
  await armTransaction(db,async tx=>{
    await assertOwnerArmFence(tx,scope.ownerId); // Account lock, then attempt lock.
    const rows=(await tx.query(`SELECT s.bot_id,s.bot_fingerprint,s.policy_hash,s.release_sha,
      s.revision::text,a.kill_switch,a.execution_enabled,a.reserved_micros::text,
      a.blocked_reason,p.id AS policy_id,p.state AS policy_state,p.policy_hash AS approved_policy_hash,
      w.state AS lease_state,w.arm_requested,w.account_kill
      FROM private.strata_owner_bot_selection s
      JOIN public.v13_production_account a ON a.id=s.execution_account_id
        AND a.owner_user_id=s.owner_user_id
      JOIN public.v13_live_money_policy p ON p.id=a.policy_id
        AND p.execution_account_id=a.id AND p.created_by=a.owner_user_id::text
        AND p.approved_by=a.owner_user_id::text
      JOIN private.kalshi_account_worker_lease w ON w.execution_account_id=a.id
        AND w.owner_user_id=a.owner_user_id
      WHERE s.execution_account_id=$1 AND s.owner_user_id=$2::uuid
      FOR UPDATE OF s`,[scope.accountId,scope.ownerId])).rows;
    requireArm(rows.length===1,"owner_arm_bot_release_scope_unverified");
    const s=rows[0]!;
    const sameBot=s.bot_id===STRIKE_WARREN_BOT&&s.bot_fingerprint===STRIKE_WARREN_BOT_HASH;
    const samePolicy=s.policy_hash===scope.policyHash&&s.approved_policy_hash===scope.policyHash&&s.policy_state==="APPROVED";
    // A previous explicit owner risk SAVE can supersede the bot's selected
    // policy without changing the selected algorithm. Verify its immutable
    // consent receipt and exact old/new policy chain *inside* this fenced tx.
    const approvedChange=!samePolicy&&s.approved_policy_hash===scope.policyHash&&s.policy_state==="APPROVED"&&
      await hasRecordedOwnerPolicyApproval(tx,{owner:scope.ownerId,account:scope.accountId,
        policyId:String(s.policy_id),policyHash:scope.policyHash,selectedPolicyHash:String(s.policy_hash)});
    const stopped=s.kill_switch===true&&s.execution_enabled===false&&
      s.blocked_reason===null&&String(s.reserved_micros)==="0"&&s.arm_requested===false&&
      ((s.lease_state==="released"&&s.account_kill===false)||
       (s.lease_state==="killed"&&s.account_kill===true));
    requireArm(sameBot&&(samePolicy||approvedChange)&&stopped,"owner_arm_bot_release_terms_unverified");
    const revision=Number(s.revision);
    requireArm(Number.isSafeInteger(revision)&&revision>0,"owner_arm_bot_release_revision_unverified");
    if(s.release_sha===scope.releaseSha&&samePolicy){
      requireArm(revision===scope.botRevision,"owner_arm_bot_release_revision_changed");
      return;
    }
    requireArm(SHA.test(String(s.release_sha))&&revision+1===scope.botRevision,
      "owner_arm_bot_release_review_changed");
    const old=String(s.release_sha);
    // Both saved selection tables must agree on the immutable old bot/release.
    const strike=(await tx.query(`SELECT strategy_id,release_sha
      FROM private.strata_owner_strike_selection
      WHERE execution_account_id=$1 AND owner_user_id=$2::uuid FOR UPDATE`,
      [scope.accountId,scope.ownerId])).rows;
    requireArm(strike.length===1&&strike[0]!.strategy_id===STRIKE_WARREN_BOT&&
      strike[0]!.release_sha===old,"owner_arm_bot_release_binding_unverified");
    const updated=await tx.query(`UPDATE private.strata_owner_bot_selection
      SET release_sha=$3,policy_hash=$9,revision=revision+1,approved_at=clock_timestamp()
      WHERE execution_account_id=$1 AND owner_user_id=$2::uuid
        AND bot_id=$4 AND bot_fingerprint=$5 AND policy_hash=$6
        AND release_sha=$7 AND revision=$8 RETURNING revision::text`,
      [scope.accountId,scope.ownerId,scope.releaseSha,STRIKE_WARREN_BOT,
       STRIKE_WARREN_BOT_HASH,s.policy_hash,old,revision,scope.policyHash]);
    requireArm(updated.rows.length===1&&Number(updated.rows[0]!.revision)===scope.botRevision,
      "owner_arm_bot_release_commit_unverified");
    const bound=await tx.query(`UPDATE private.strata_owner_strike_selection
      SET release_sha=$3,selected_at=clock_timestamp()
      WHERE execution_account_id=$1 AND owner_user_id=$2::uuid
        AND strategy_id=$4 AND release_sha=$5 RETURNING strategy_id`,
      [scope.accountId,scope.ownerId,scope.releaseSha,STRIKE_WARREN_BOT,old]);
    requireArm(bound.rows.length===1,"owner_arm_bot_release_binding_unverified");
    // Retain the prior history. Append a release renewal row, never a new bot.
    const audit=await tx.query(`INSERT INTO private.strata_owner_bot_selection_history
      (id,execution_account_id,owner_user_id,revision,from_bot_id,to_bot_id,
       bot_fingerprint,policy_hash,release_sha)
      VALUES($1::uuid,$2,$3::uuid,$4,$5,$5,$6,$7,$8) RETURNING id`,
      [randomUUID(),scope.accountId,scope.ownerId,revision+1,STRIKE_WARREN_BOT,
       STRIKE_WARREN_BOT_HASH,scope.policyHash,scope.releaseSha]);
    requireArm(audit.rows.length===1,"owner_arm_bot_release_audit_unverified");
  });
}
