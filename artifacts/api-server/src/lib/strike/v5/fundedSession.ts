import type {Pool} from "@workspace/db";
import {randomUUID} from "node:crypto";
import {assertOwnerArmFence,ownerArmFence,withoutOwnerArmFence} from "../../strata/ownerArmContext";
import {readStopExposure} from "../../strata/stopExposure";
import {disarmWorkerLease,type PersonalSessionControl} from "../../strata/personalExecutionSupervisor";
import {deployedGitSha} from "../../strata/deployedGitSha";
import {startStrikeLiveBrtiSampler} from "../v4/liveBrtiBuffer";
import {strikeStartAllocation} from "../v4/startAllocation";
import {approvedStrikeStakeMicros} from "../v4/stakeBudget";
import {openStrikeOwnedExchange} from "../v4/ownedExchange";
import {STRIKE} from "../v4/spec";
import {feeTermsDigest} from "../../warren-value/v3/fees";
import {digest} from "../../warren-value/v3/spec";
import {trialRisk,trialBudget} from "./trialRisk";
import {activeReceipt} from "./fixedRelease";
import {FIXED_ID,FIXED_HASH,FIXED_RULE,type V5Mode,V5_TRIAL_ID,V5_TRIAL_HASH,WARREN_V5_BOT_ID,WARREN_V5_PARAMETER_HASH} from "./spec";
import {liveV5Enabled,type ReleaseScope} from "./modelRelease";
import {REBOUND} from "./confirmedRebound";
import {planV5,type OrderSnapshot} from "./opportunity";
import {PostgresV5Custody} from "./postgresCustody";
import {claimRecoveryOnly} from "./reversalRecovery";
import {reversalMarket} from "./reversalMarket";

type Task=ReleaseScope & {trial:V5Mode;fence:number;holder:string;stopping:boolean;nextReview:number;
  custody:PostgresV5Custody;lastClose:number;exposed:boolean;releaseDigest:string;
  expires:number;timer?:ReturnType<typeof setTimeout>;running?:Promise<void>};
const refuse=(reason:string)=>({ok:false,reason,workerStarted:false});

/** One explicit owner START, one generation of the database lease. After
 * expiry/STOP only authenticated account recovery remains scheduled. */
export function createV5FundedSession(db:Pool):PersonalSessionControl {
  const tasks=new Map<string,Task>();
  let closing=false;
  const current=(t:Task)=>tasks.get(t.accountId)===t;
  async function stop(input:Parameters<PersonalSessionControl["stop"]>[0]) {
    const t=tasks.get(input.accountId);
    if(!t||t.ownerId!==input.userId)return {workerStopped:!t,managingExposure:false};
    t.stopping=true;
    const r=await disarmWorkerLease(db,t.ownerId,t.accountId,input.action??"STOP",new Date().toISOString());
    if(r.entriesBlocked&&!r.managingExposure){clearTimeout(t.timer);tasks.delete(input.accountId);}
    return {workerStopped:r.entriesBlocked&&!r.managingExposure,managingExposure:r.managingExposure};
  }

  async function cycle(t:Task) {
    const stopped=()=>closing||!current(t)||t.stopping||!liveV5Enabled()||
      deployedGitSha()!==t.releaseSha||Date.now()>=t.expires;
    const args=[t.accountId,t.ownerId,t.fence,t.holder];
    const lease=(await db.query(`UPDATE private.kalshi_account_worker_lease SET heartbeat_at=clock_timestamp()
      WHERE execution_account_id=$1 AND owner_user_id=$2::uuid AND fencing_token=$3 AND holder_id=$4
      AND state='owned' AND NOT account_kill RETURNING arm_requested`,args)).rows;
    if(lease.length!==1){if(current(t))tasks.delete(t.accountId);return;}
    if(!lease[0].arm_requested||stopped())t.stopping=true;
    const now=Date.now(), closeMs=Math.ceil(now/900_000)*900_000;
    const due=closeMs-now<=67_000 && closeMs-now>60_000 && t.lastClose!==closeMs;
    if(!t.exposed&&!due&&!t.stopping&&now<t.nextReview)return;
    const receipt=t.stopping?null:await activeReceipt(db,t,
      t.trial==="fixed"?FIXED_HASH:t.trial?V5_TRIAL_HASH:WARREN_V5_PARAMETER_HASH,t.trial,Date.now());
    t.nextReview=now+30_000;
    if(!receipt||receipt.releaseDigest!==t.releaseDigest)t.stopping=true;
    if(!current(t))return;
    if(!t.exposed&&t.stopping){await stop({userId:t.ownerId,accountId:t.accountId});return;}
    if(!t.exposed&&!due)return;
    if(due)t.lastClose=closeMs;
    const exchange=await openStrikeOwnedExchange(db,t.accountId,t.ownerId);
    if(!exchange)throw Error("v5_exchange_unverified");
    const signed=await exchange.snapshot(exchange.identity,0);
    await t.custody.reconcile(signed);
    const state=await t.custody.ledger.transaction(async(tx,a)=>{
      if(a.owner_user_id!==t.ownerId || a.key_fingerprint!==exchange.identity.keyFingerprint)
        throw Error("v5_owner_changed");
      const exposed=BigInt(a.reserved_micros)!==0n||await readStopExposure(tx,a.id);
      const policy=t.stopping?null:(await tx.query(`SELECT max_entry_stake_cents,max_entry_all_in_cents
        FROM public.v13_live_money_policy WHERE id=$1 AND execution_account_id=$2 AND policy_hash=$3
        AND state='APPROVED'`,[a.policy_id,a.id,t.policyHash])).rows[0];
      const stake=policy?approvedStrikeStakeMicros(policy.max_entry_stake_cents,policy.max_entry_all_in_cents):null;
      const available=t.trial&&stake&&!exposed?trialBudget(stake,await trialRisk(tx,a.id,t.ownerId,t.trial==="fixed")):stake;
      return {a,stake,available,exposed};
    });
    t.exposed=state.exposed;
    if(t.exposed||!current(t))return;
    const {a,stake,available}=state;
    if(!stake||!available||available==="0"||!receipt||!a.fee_artifact_digest||receipt.manifest.feeScheduleDigest!==a.fee_artifact_digest||BigInt(a.cash_micros)<BigInt(stake)||
       a.blocked_reason||a.kill_switch||!a.execution_enabled||stopped()){
      await stop({userId:t.ownerId,accountId:t.accountId});return;
    }
    if(!due)return;
    const market=await reversalMarket(exchange,closeMs,stopped);
    if(!market||stopped())return;
    const accountBinding=digest({ownerId:t.ownerId,accountId:t.accountId});
    const terms={version:"WV3_FEE_EVIDENCE" as const,market:market.market,accountBinding,
      verifiedAtMs:market.nowMs,validUntilMs:market.nowMs+REBOUND.maxBookAgeMs,
      scheduleDigest:a.fee_artifact_digest,marketMetadataDigest:market.marketMetadataDigest,
      precision:"DIRECT_0_0001" as const,makerRatePpm:STRIKE.makerRatePpm,
      takerRatePpm:STRIKE.takerRatePpm,settlementFeeMicrosPerHundredth:"0"};
    const input:OrderSnapshot={...market,accountBinding,fees:{...terms,termsDigest:feeTermsDigest(terms)},
      cashMicros:String(a.cash_micros),reservedMicros:String(a.reserved_micros),
      stakeLimitMicros:stake,allocationRemainingMicros:available,exchangeRemainingContracts:t.trial==="fixed"?FIXED_RULE.maximumContracts:REBOUND.maxContracts,
      tradesInMarket:0,lastSubmittedAtMs:null,held:null,activeMaker:null,unresolvedOrder:false,
      stop:false,kill:false,...("fixed" in receipt?{fixedHash:FIXED_HASH}:
        {calibration:receipt.model,taker:receipt.manifest.taker,maker:{...receipt.manifest.taker,verified:false}})};
    if(planV5(input).action!=="BUY_IOC")return;
    // From this point even a thrown network/DB error requires signed recovery.
    t.exposed=true;
    await t.custody.executeReversal(input,exchange,t.fence,stopped);
  }
  function schedule(t:Task,delay:number) {
    if(closing||!current(t))return;
    t.timer=setTimeout(()=>{
      if(closing||!current(t))return;
      t.running=cycle(t).catch(()=>{
        // Never retry a BUY. Only subsequent signed account reads can clear exposure.
        console.warn("V5_CYCLE_UNAVAILABLE",t.exposed?"RECONCILING":"NO_DISPATCH");
      }).finally(()=>schedule(t,t.exposed?3000:2000));
    },delay);
  }
  // Reclaim stale V5 generations for reconciliation only. An active lease
  // heartbeat or a different selected bot excludes the account in SQL.
  let recovering=false;
  async function recover() {
    if(closing||recovering)return;
    recovering=true;
    try {
      for(const scope of await claimRecoveryOnly(db)){
        if(closing)return;
        const previous=tasks.get(scope.accountId);
        if(previous){previous.stopping=true;clearTimeout(previous.timer);}
        const custody=new PostgresV5Custody(db,scope.ownerId,scope.accountId,scope.policyHash,scope.releaseSha,Date.now,scope.trial);
        const t:Task={...scope,custody,expires:0,nextReview:0,lastClose:0,releaseDigest:""};
        tasks.set(t.accountId,t);
        schedule(t,0);
      }
    }catch{console.warn("V5_RECOVERY_READ_UNAVAILABLE");}
    finally{recovering=false;}
  }
  const recoveryTimer=process.env.NODE_ENV==="production" && process.env.STRATA_STRIKE_V5_LIVE_ENABLED==="true"
    ? setInterval(()=>void recover(),15000) : undefined;
  recoveryTimer?.unref();
  return {
    isScheduled:(owner,id)=>tasks.get(id)?.ownerId===owner,
    async start(input) {
      const f=ownerArmFence(),sha=deployedGitSha(),opt=strikeStartAllocation();
      if(closing||input.action!=="START"||!liveV5Enabled()||!f||f.phase!=="STARTING"||
         f.ownerId!==input.userId||f.accountId!==input.accountId||f.sha!==sha||tasks.has(input.accountId))
        return refuse("v5_explicit_qualified_start_required");
      const holder="v5-"+randomUUID();
      const tx=await db.connect();
      try {
        await tx.query("BEGIN");
        await assertOwnerArmFence(tx,f.ownerId);
        const a=(await tx.query(`SELECT a.id,s.bot_id,a.fee_artifact_digest,p.policy_hash,a.cash_micros,p.max_entry_stake_cents,p.max_entry_all_in_cents
          FROM public.v13_production_account a JOIN public.v13_live_money_policy p ON p.id=a.policy_id
          JOIN private.strata_owner_bot_selection s ON s.execution_account_id=a.id AND s.owner_user_id=a.owner_user_id
          WHERE a.id=$1 AND a.owner_user_id=$2::uuid AND s.release_sha=$5
          AND ((s.bot_id=$3 AND s.bot_fingerprint=$4) OR (s.bot_id=$6 AND s.bot_fingerprint=$7) OR (s.bot_id=$8 AND s.bot_fingerprint=$9))
          AND p.execution_account_id=a.id AND p.policy_hash=s.policy_hash AND p.state='APPROVED'
          AND p.created_by=a.owner_user_id::text AND p.approved_by=a.owner_user_id::text
          AND a.subaccount=1 AND a.exchange_index=2 AND a.execution_enabled AND NOT a.kill_switch
          AND a.commissioned AND a.cash_precision_verified AND a.blocked_reason IS NULL AND a.reserved_micros=0
          FOR SHARE OF s,p`,[f.accountId,f.ownerId,WARREN_V5_BOT_ID,WARREN_V5_PARAMETER_HASH,sha,V5_TRIAL_ID,V5_TRIAL_HASH,FIXED_ID,FIXED_HASH])).rows[0];
        if(!a||await readStopExposure(tx,f.accountId))throw Error("v5_owner_not_flat");
        const stake=approvedStrikeStakeMicros(a.max_entry_stake_cents,a.max_entry_all_in_cents);
        if(BigInt(a.cash_micros)<BigInt(stake)||opt&&(opt.policyHash!==a.policy_hash||
           BigInt(opt.ceilingCents)*10_000n!==BigInt(stake)))throw Error("v5_stake_changed");
        const trial:V5Mode=a.bot_id===FIXED_ID?"fixed":a.bot_id===V5_TRIAL_ID;
        if(trial&&trialBudget(stake,await trialRisk(tx,a.id,f.ownerId,trial==="fixed"))==="0")
          throw Error(trial==="fixed"?"fixed_reversal_loss_limit":"v5_trial_budget_exhausted");
        const scope={accountId:f.accountId,ownerId:f.ownerId,releaseSha:sha,policyHash:String(a.policy_hash)};
        const receipt=await activeReceipt(tx,scope,trial==="fixed"?FIXED_HASH:trial?V5_TRIAL_HASH:WARREN_V5_PARAMETER_HASH,trial,Date.now());
        if(!receipt || receipt.manifest.feeScheduleDigest!==a.fee_artifact_digest)throw Error("v5_release_unverified");
        const leased=await tx.query(`UPDATE private.kalshi_account_worker_lease SET state='owned',arm_requested=true,
          holder_id=$3,fencing_token=fencing_token+1,released_at=NULL,heartbeat_at=clock_timestamp(),acquired_at=clock_timestamp()
          WHERE execution_account_id=$1 AND owner_user_id=$2::uuid AND state='released' AND NOT account_kill
          RETURNING fencing_token`,[a.id,f.ownerId,holder]);
        const fence=Number(leased.rows[0]?.fencing_token);
        if(!Number.isSafeInteger(fence)||fence<1||closing)throw Error("v5_lease_unavailable");
        const custody=new PostgresV5Custody(db,f.ownerId,f.accountId,scope.policyHash,sha,Date.now,trial);
        startStrikeLiveBrtiSampler();
        const task:Task={...scope,trial,fence,holder,custody,stopping:false,lastClose:0,nextReview:0,exposed:false,
          releaseDigest:receipt.releaseDigest,expires:receipt.manifest.expiresMs};
        await tx.query("COMMIT");
        tasks.set(a.id,task);
        withoutOwnerArmFence(()=>schedule(task,0));
        return {ok:true,workerStarted:true,reason:"v5_reversal_scheduled"};
      } catch {await tx.query("ROLLBACK");return refuse("v5_start_proof_missing");}
      finally {tx.release();}
    },
    stop,
    async stopOwner(owner,action="STOP"){
      const results=await Promise.all([...tasks.values()].filter(t=>t.ownerId===owner)
        .map(t=>stop({userId:owner,accountId:t.accountId,action})));
      return {workerStopped:results.every(r=>r.workerStopped),managingExposure:results.some(r=>r.managingExposure)};
    },
    async quiesce(){
      closing=true;clearInterval(recoveryTimer);
      const pending=[...tasks.values()];
      for(const t of pending){clearTimeout(t.timer);t.stopping=true;}
      await Promise.allSettled(pending.map(t=>t.running));
      const results=await Promise.all(pending.filter(current).map(t=>stop({userId:t.ownerId,accountId:t.accountId})));
      return {stopped:results.every(r=>r.workerStopped),managingExposure:results.some(r=>r.managingExposure)};
    },
  };
}
