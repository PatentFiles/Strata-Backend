import type {Pool} from "@workspace/db";
import {randomUUID} from "node:crypto";
import {assertOwnerArmFence,ownerArmFence,withoutOwnerArmFence} from "../strata/ownerArmContext";
import {readStopExposure} from "../strata/stopExposure";
import {disarmWorkerLease,type PersonalSessionControl} from "../strata/personalExecutionSupervisor";
import {deployedGitSha} from "../strata/deployedGitSha";
import {ProductionLedger} from "./ledger";
import {requireProof as check} from "../v13-production/types";
import {startStrikeLiveBrtiSampler} from "../strike/v4/liveBrtiBuffer";
import {openGtbVenue} from "../strike/v4/ownedExchange";
import {GTB_ID} from "./identity";
import {GtbCustody,grant,type Owner} from "./custody";
import {readTerms} from "./venue";
import {readMarket} from "./feed";
import {beginGtb,endGtb} from "./pulse";
import {createReporter,type DecisionTrace} from "./decisions";

type Task={owner:Owner;stopping:boolean;running?:Promise<void>;timer?:ReturnType<typeof setTimeout>;failures:number};
const refuse=(reason:string)=>({ok:false,workerStarted:false,reason});
type Stop=Parameters<PersonalSessionControl["stop"]>[0];

export function createGtbSession(db:Pool):PersonalSessionControl{
  const report=createReporter();
  const active=new Map<string,Task>();
  const starting=new Set<string>(),canceled=new Set<string>();
  let closing=false,recovering=false;
  const current=(t:Task)=>active.get(t.owner.accountId)===t;
  function forget(t:Task){
    clearTimeout(t.timer);
    if(current(t)){endGtb(t.owner);active.delete(t.owner.accountId);}
  }
  function custody(t:Task){
    return new GtbCustody(db,t.owner,()=>closing||!current(t)||t.stopping||deployedGitSha()!==t.owner.sha);
  }
  async function stop(input:Stop){
    const t=active.get(input.accountId);
    if(starting.has(input.accountId))canceled.add(input.accountId);
    if(!t||t.owner.ownerId!==input.userId)return {workerStopped:!t,managingExposure:false};
    t.stopping=true;
    const r=await disarmWorkerLease(db,input.userId,input.accountId,input.action??"STOP",new Date().toISOString());
    if(r.managingExposure||input.action==="KILL"){
      try{
        const port=await openGtbVenue(db,input.accountId,input.userId);
        await custody(t).cancel(port);
      }catch{console.warn("GTB_CANCEL_READ_PENDING");}
    }
    if(r.entriesBlocked&&!r.managingExposure)forget(t);
    return {workerStopped:r.entriesBlocked&&!r.managingExposure,managingExposure:r.managingExposure};
  }

  async function cycle(t:Task,trace:DecisionTrace){
    const o=t.owner;
    const w=(await db.query(`UPDATE private.kalshi_account_worker_lease SET heartbeat_at=clock_timestamp()
      WHERE execution_account_id=$1 AND owner_user_id=$2::uuid AND state='owned' AND NOT account_kill
        AND holder_id=$3 AND fencing_token=$4 RETURNING arm_requested`,
      [o.accountId,o.ownerId,o.holder,o.fence])).rows;
    if(w.length!==1){forget(t);return;}
    if(!w[0].arm_requested||deployedGitSha()!==o.sha)t.stopping=true;
    const port=await openGtbVenue(db,o.accountId,o.ownerId);
    const c=custody(t);
    if(t.stopping)await c.cancel(port);
    // Every exposure decision uses a full signed snapshot. Resting orders
    // have short exchange-side expiries even if this process disappears.
    const signed=await port.snapshot();
    await c.reconcile(signed);
    if(!current(t)||closing)return;
    if(t.stopping){
      await stop({userId:o.ownerId,accountId:o.accountId});
      return;
    }
    const open=signed.orders.filter(r=>!r.terminal);
    const unresolved=(await db.query(`SELECT 1 FROM public.v13_production_intent
      WHERE account_id=$1 AND gtb_source_id IS NOT NULL AND NOT terminal LIMIT 1`,[o.accountId])).rows.length;
    if(unresolved&&!open.length){trace.reason="gtb_pending";return;} // Never infer nonacceptance from an empty read.
    const market=await readMarket();
    if(typeof market!=="string")trace.observation=market;
    if(open.length){
      const unsafe=typeof market==="string"||Math.abs(market.tape.moveBps)>=6||
        market.tape.closeMs-Date.now()<=20000||open.some(x=>x.request.market!==market.tape.market||
        Number(x.filledHundredths)>0||x.request.limitMicros>(x.request.side==="YES"
          ? market.tape.fairYes : 1000000-market.tape.fairYes)-market.tape.uncertainty-12500);
      if(unsafe||signed.positions.some(x=>BigInt(x.quantityHundredths)!==0n)){
        trace.reason="gtb_cancel_review";
        await c.cancel(port);
      }else trace.reason="gtb_resting";
      return;
    }
    trace.reason="gtb_market_data";
    if(typeof market==="string"||t.stopping||closing||!current(t))return;
    const fees=await readTerms(market.tape.market,market.tape.closeMs);
    // Refresh the book after the metadata round trip so a slow public fetch
    // can never turn an old quote into an executable price.
    const fresh=await readMarket();
    if(typeof fresh==="string"||fresh.tape.market!==fees.market||!current(t)||t.stopping||closing)return;
    trace.reason="gtb_no_size";
    await c.submit(fresh,fees,port,trace);
  }

  function schedule(t:Task,delay:number){
    if(!current(t)||closing)return;
    t.timer=setTimeout(()=>{
      if(!current(t)||closing)return;
      const trace:DecisionTrace={};
      t.running=cycle(t,trace).then(()=>{
        t.failures=0;
        if(current(t)&&!closing&&!t.stopping)report(t.owner,trace);
      }).catch((e:unknown)=>{
        t.failures=Math.min(5,t.failures+1);
        const reason=e instanceof Error&&/^gtb_[a-z_]{2,72}$/.test(e.message)?e.message:"gtb_signed_review_pending";
        if(current(t)&&!closing&&!t.stopping)report(t.owner,{...trace,reason},true);
        if(["gtb_global_stop","gtb_account_or_release_changed","gtb_owner_selection_or_budget_changed"].includes(reason))t.stopping=true;
        if(t.failures===1||t.failures===5)console.warn("GTB_CYCLE",reason);
      }).finally(()=>schedule(t,Math.min(12000,3000*2**t.failures)));
    },delay);
  }

  // Recovery can cancel and reconcile only. No restart silently grants START.
  async function recover(){
    if(recovering||closing)return;
    recovering=true;
    try{
      const holder="gtb-recovery-"+randomUUID();
      const stale=await db.query(`UPDATE private.kalshi_account_worker_lease w SET holder_id=$1,
        fencing_token=w.fencing_token+1,arm_requested=false,heartbeat_at=clock_timestamp(),acquired_at=clock_timestamp()
        FROM private.strata_owner_bot_selection s JOIN public.v13_production_account a
          ON a.id=s.execution_account_id AND a.owner_user_id=s.owner_user_id
        WHERE w.execution_account_id=a.id AND w.owner_user_id=a.owner_user_id AND w.state='owned'
          AND w.holder_id LIKE 'gtb-%' AND NOT w.account_kill AND s.bot_id=$2 AND a.subaccount=1 AND a.exchange_index=2
          AND w.heartbeat_at<clock_timestamp()-interval '60 seconds'
        RETURNING a.id,a.owner_user_id,a.key_fingerprint,s.request_id,s.policy_hash,s.release_sha,w.fencing_token`,[holder,GTB_ID]);
      for(const r of stale.rows){
        if(closing)break;
        const old=active.get(r.id);
        if(old){old.stopping=true;forget(old);}
        const task:Task={owner:{accountId:r.id,ownerId:r.owner_user_id,holder,fence:String(r.fencing_token),
          policy:r.policy_hash,selection:r.request_id,sha:r.release_sha,fingerprint:r.key_fingerprint,stake:0n,feeDigest:""},
          stopping:true,failures:0};
        active.set(r.id,task);beginGtb(task.owner);schedule(task,0);
      }
    }catch{console.warn("GTB_RECOVERY_READ_UNAVAILABLE");}
    finally{recovering=false;}
  }
  const timer=process.env.NODE_ENV==="production"?setInterval(()=>void recover(),20000):undefined;
  timer?.unref();
  return {
    isScheduled:(owner,id)=>active.get(id)?.owner.ownerId===owner,
    async start(input){
      const f=ownerArmFence(),sha=deployedGitSha(),id=input.accountId;
      if(closing||input.action!=="START"||!f||!sha||f.ownerId!==input.userId||f.phase!=="STARTING"||
        f.sha!==sha||f.accountId!==id||active.has(id)||starting.has(id))return refuse("gtb_owner_start_required");
      starting.add(id);
      try{
        const holder="gtb-"+randomUUID();
        startStrikeLiveBrtiSampler();
        const task:Task=await new ProductionLedger(db,id).transaction(async(tx,a)=>{
          await assertOwnerArmFence(tx,input.userId);
          const {p,stake}=await grant(tx,a,input.userId,sha);
          check(BigInt(a.cash_micros)>=stake&&BigInt(a.reserved_micros)===0n&&!await readStopExposure(tx,id),
            "gtb_stake_or_exposure_changed");
          const w=await tx.query(`UPDATE private.kalshi_account_worker_lease SET state='owned',arm_requested=true,
            holder_id=$3,fencing_token=fencing_token+1,heartbeat_at=clock_timestamp(),acquired_at=clock_timestamp(),released_at=NULL
            WHERE execution_account_id=$1 AND owner_user_id=$2::uuid AND state='released' AND NOT account_kill
              AND credential_fingerprint=$4 RETURNING fencing_token`,[id,input.userId,holder,a.key_fingerprint]);
          check(w.rows.length===1&&!closing&&!canceled.has(id),"gtb_start_canceled_or_busy");
          return {owner:{accountId:id,ownerId:input.userId,holder,sha,fence:String(w.rows[0].fencing_token),
            policy:p.policy_hash,selection:p.selection,fingerprint:a.key_fingerprint,stake,feeDigest:a.fee_artifact_digest!},
            stopping:false,failures:0};
        });
        active.set(id,task);beginGtb(task.owner);
        if(closing||canceled.has(id)){
          await stop({userId:input.userId,accountId:id});return refuse("gtb_start_cancelled");
        }
        withoutOwnerArmFence(()=>schedule(task,0));
        return {ok:true,workerStarted:true,reason:"gtb_scheduled"};
      }catch(e){return refuse(e instanceof Error&&/^gtb_[a-z_]+$/.test(e.message)?e.message:"gtb_start_unverified");}
      finally{starting.delete(id);canceled.delete(id);}
    },
    stop,
    async stopOwner(owner,action="STOP"){
      const r=await Promise.all([...active.values()].filter(t=>t.owner.ownerId===owner)
        .map(t=>stop({userId:owner,accountId:t.owner.accountId,action})));
      return {workerStopped:r.every(x=>x.workerStopped),managingExposure:r.some(x=>x.managingExposure)};
    },
    async quiesce(){
      closing=true;clearInterval(timer);
      const tasks=[...active.values()];
      for(const t of tasks){t.stopping=true;clearTimeout(t.timer);}
      await Promise.allSettled(tasks.map(t=>t.running));
      const result=await Promise.all(tasks.filter(current).map(t=>stop({userId:t.owner.ownerId,accountId:t.owner.accountId})));
      return {stopped:result.every(r=>r.workerStopped),managingExposure:result.some(r=>r.managingExposure)};
    },
  };
}
