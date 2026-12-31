import type { Pool } from "@workspace/db";
import { disarmWorkerLease, type PersonalSessionControl } from "../../strata/personalExecutionSupervisor";
import { deployedGitSha } from "../../strata/deployedGitSha";
import { startStrikeLiveBrtiSampler } from "../v4/liveBrtiBuffer";
import { WARREN_V5_DATA_BOT_ID, WARREN_V5_DATA_PARAMETER_HASH } from "./spec";
import { nextV5ObservationDelay, collectV5DataOnlyCycle, type V5DataAccount } from "./dataOnlyWorker";

/** Owner-controlled ORIGINAL live-data collection. No Kalshi credentials,
 * signed requests, buy/sell, stakes, positions or cash/intent writes.
 * Owner must explicitly select the DATA bot and ARM then START.
 */
const scheduled=new Map<string,V5DataAccount>();
const statistics=new Map<string,{cycles:number,records:number,lastReason:string,lastAtMs:number}>();
let timer:ReturnType<typeof setTimeout>|null=null, busy=false,closing=false;
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const HASH=/^[a-f0-9]{64}$/;
const SHA=/^[a-f0-9]{40}$/;
const key=(o:string,a:string)=>o+":"+a;
const refused=(reason:string)=>({ok:false,reason,workerStarted:false});
const validAccount=(s:string)=>/^[A-Za-z0-9:_-]{1,128}$/.test(s);
export function v5DataCollectionStatus(owner:string,account:string) {
  if(!UUID.test(owner)||!validAccount(account))return null;
  const row=statistics.get(key(owner,account));
  return {mode:"GENUINE_LIVE_DATA_ONLY" as const,scheduled:scheduled.has(key(owner,account)),
    cycles:row?.cycles??0,recordedObservations:row?.records??0,
    lastReason:row?.lastReason??"NOT_STARTED",lastAtMs:row?.lastAtMs??null,
    ordersSubmitted:0 as const,financialWrites:0 as const,credentialsStored:false as const};
}
async function checkSelection(db:Pool,a:V5DataAccount) {
  const sql=[
    "SELECT a.id FROM public.v13_production_account a",
    "JOIN public.v13_live_money_policy p ON p.id=a.policy_id",
    "JOIN private.strata_owner_bot_selection s ON s.execution_account_id=a.id AND s.owner_user_id=a.owner_user_id",
    "JOIN private.kalshi_account_worker_lease w ON w.execution_account_id=a.id AND w.owner_user_id=a.owner_user_id",
    "WHERE a.id=$1 AND a.owner_user_id=$2::uuid AND a.subaccount=1 AND a.exchange_index=2",
    "AND a.execution_enabled=true AND a.kill_switch=false AND a.blocked_reason IS NULL",
    "AND a.reserved_micros=0 AND a.cash_precision_verified=true AND a.commissioned=true",
    "AND p.state='APPROVED' AND p.policy_hash=$3",
    "AND s.bot_id=$4 AND s.bot_fingerprint=$5 AND s.policy_hash=$3 AND s.release_sha=$6",
    "AND w.state='owned' AND w.arm_requested=true AND w.account_kill=false",
    "AND NOT EXISTS(SELECT 1 FROM public.v13_production_intent i WHERE i.account_id=a.id",
    "AND (i.terminal IS NOT TRUE OR i.reserved_micros<>0))",
    "AND NOT EXISTS(SELECT 1 FROM public.v13_production_position pos WHERE pos.account_id=a.id",
    "AND pos.quantity_hundredths<>0) LIMIT 2",
  ].join(" ");
  const r=await db.query(sql,[a.accountId,a.ownerId,a.policyHash,
    WARREN_V5_DATA_BOT_ID,WARREN_V5_DATA_PARAMETER_HASH,deployedGitSha()]);
  return r.rows.length===1;
}
async function cycle(db:Pool){
  if(closing||busy||!scheduled.size)return;
  busy=true;
  try{
    for(const [name,scope] of [...scheduled]){
      if(closing||scheduled.get(name)!==scope)continue;
      try{
        if(!await checkSelection(db,scope)){scheduled.delete(name);continue;}
        const result=await collectV5DataOnlyCycle(scope);
        const previous=statistics.get(name)??{cycles:0,records:0,lastReason:"",lastAtMs:0};
        statistics.set(name,{cycles:previous.cycles+1,
          records:previous.records+Number(result.recorded),
          lastReason:result.reason,lastAtMs:Date.now()});
        if(scheduled.get(name)===scope){
          // A monitoring heartbeat does not acquire a lease or unlock orders.
          await db.query([
            "UPDATE private.kalshi_account_worker_lease SET heartbeat_at=clock_timestamp()",
            "WHERE execution_account_id=$1 AND owner_user_id=$2::uuid",
            "AND state='owned' AND arm_requested=true AND account_kill=false",
            "AND EXISTS(SELECT 1 FROM private.strata_owner_bot_selection s",
            "WHERE s.execution_account_id=$1 AND s.owner_user_id=$2::uuid",
            "AND s.bot_id=$3 AND s.bot_fingerprint=$4 AND s.release_sha=$5)",
          ].join(" "),[scope.accountId,scope.ownerId,
            WARREN_V5_DATA_BOT_ID,WARREN_V5_DATA_PARAMETER_HASH,deployedGitSha()]);
        }
      }catch{
        const previous=statistics.get(name)??{cycles:0,records:0,lastReason:"",lastAtMs:0};
        statistics.set(name,{...previous,cycles:previous.cycles+1,
          lastReason:"DATA_SOURCE_OR_OWNER_UNAVAILABLE",lastAtMs:Date.now()});
      }
    }
  }finally{
    busy=false;
    if(scheduled.size&&!closing)timer=setTimeout(()=>{timer=null;void cycle(db);},nextV5ObservationDelay(Date.now()));
  }
}
function ensureLoop(db:Pool){
  if(closing||timer||busy)return;
  // Existing shared BRTI sampler is safe to call again (idempotent).
  startStrikeLiveBrtiSampler();
  timer=setTimeout(()=>{timer=null;void cycle(db);},0);
}
export function createV5DataOnlyOwnerSession(db:Pool):PersonalSessionControl {
  const stop=async(input:{userId:string;accountId:string;action?:"STOP"|"KILL"})=>{
    const name=key(input.userId,input.accountId);
    if(!scheduled.has(name))return {workerStopped:true,managingExposure:false};
    const result=await disarmWorkerLease(db,input.userId,input.accountId,
      input.action==="KILL"?"KILL":"STOP",new Date().toISOString());
    if(!result.entriesBlocked)return {workerStopped:false,managingExposure:false};
    scheduled.delete(name);
    if(!scheduled.size&&timer){clearTimeout(timer);timer=null;}
    return {workerStopped:true,managingExposure:false};
  };
  return {
    isScheduled(o,a){return scheduled.has(key(o,a));},
    async start(input){
      if(input.action!=="START"||closing)return refused("v5_data_explicit_start_required");
      if(!UUID.test(input.userId)||!validAccount(input.accountId))
        return refused("v5_data_owner_invalid");
      const name=key(input.userId,input.accountId);
      if(scheduled.has(name))return {ok:true,reason:"v5_data_already_scheduled",workerStarted:true};
      const sha=deployedGitSha();
      if(!SHA.test(sha))return refused("v5_data_release_not_verified");
      // One guarded account lease transition, only on deliberate START after
      // owner ARM. Never borrow active Champion/V4 leases or unsettled funds.
      const sql=[
        "UPDATE private.kalshi_account_worker_lease w",
        "SET state='owned',arm_requested=true,account_kill=false,heartbeat_at=clock_timestamp(),released_at=NULL",
        "FROM public.v13_production_account a",
        "JOIN public.v13_live_money_policy p ON p.id=a.policy_id",
        "JOIN private.strata_owner_bot_selection s ON s.execution_account_id=a.id AND s.owner_user_id=a.owner_user_id",
        "WHERE w.execution_account_id=a.id AND w.owner_user_id=a.owner_user_id",
        "AND a.id=$1 AND a.owner_user_id=$2::uuid",
        "AND a.subaccount=1 AND a.exchange_index=2 AND a.execution_enabled=true",
        "AND a.kill_switch=false AND a.commissioned=true AND a.cash_precision_verified=true",
        "AND a.blocked_reason IS NULL AND a.reserved_micros=0",
        "AND p.state='APPROVED' AND p.policy_hash=s.policy_hash",
        "AND s.bot_id=$3 AND s.bot_fingerprint=$4 AND s.release_sha=$5",
        "AND w.state='released' AND w.arm_requested=false AND w.account_kill=false",
        "AND NOT EXISTS(SELECT 1 FROM public.v13_production_intent i WHERE i.account_id=a.id",
        "AND (i.terminal IS NOT TRUE OR i.reserved_micros<>0))",
        "AND NOT EXISTS(SELECT 1 FROM public.v13_production_position pos WHERE pos.account_id=a.id",
        "AND pos.quantity_hundredths<>0) RETURNING a.id,p.policy_hash",
      ].join(" ");
      const rows=(await db.query(sql,[input.accountId,input.userId,
        WARREN_V5_DATA_BOT_ID,WARREN_V5_DATA_PARAMETER_HASH,sha])).rows;
      if(rows.length!==1||!HASH.test(String(rows[0]?.policy_hash)))
        return refused("v5_data_owner_arm_or_selection_not_ready");
      scheduled.set(name,{ownerId:input.userId,accountId:input.accountId,
        policyHash:String(rows[0].policy_hash)});
      ensureLoop(db);
      return {ok:true,reason:"v5_live_data_collection_scheduled",workerStarted:true};
    },
    stop,
    async stopOwner(owner,action="STOP"){
      const targets=[...scheduled.values()].filter(x=>x.ownerId===owner);
      const completed=await Promise.all(targets.map(x=>stop({
        userId:owner,accountId:x.accountId,action})));
      return {workerStopped:completed.every(x=>x.workerStopped),managingExposure:false};
    },
    async quiesce(){closing=true;scheduled.clear();
      if(timer)clearTimeout(timer);timer=null;
      return {stopped:true,managingExposure:false};},
  };
}
/** Restart resumes only accounts whose owner previously STARTed, not ARM-only. */
export async function recoverV5DataOnlySessions(db:Pool) {
  if(closing)return {resumed:0};
  const sha=deployedGitSha();
  if(!SHA.test(sha))return {resumed:0};
  const sql=[
    "SELECT a.id,a.owner_user_id::text AS owner_id,p.policy_hash",
    "FROM public.v13_production_account a",
    "JOIN public.v13_live_money_policy p ON p.id=a.policy_id",
    "JOIN private.strata_owner_bot_selection s ON s.execution_account_id=a.id",
    "AND s.owner_user_id=a.owner_user_id",
    "JOIN private.kalshi_account_worker_lease w ON w.execution_account_id=a.id",
    "AND w.owner_user_id=a.owner_user_id",
    "WHERE s.bot_id=$1 AND s.bot_fingerprint=$2 AND s.release_sha=$3",
    "AND s.policy_hash=p.policy_hash AND p.state='APPROVED'",
    "AND a.subaccount=1 AND a.exchange_index=2 AND a.commissioned=true",
    "AND a.cash_precision_verified=true AND a.execution_enabled=true",
    "AND a.kill_switch=false AND a.blocked_reason IS NULL AND a.reserved_micros=0",
    "AND w.state='owned' AND w.arm_requested=true AND w.account_kill=false",
    "AND NOT EXISTS(SELECT 1 FROM public.v13_production_intent i WHERE i.account_id=a.id",
    "AND (i.terminal IS NOT TRUE OR i.reserved_micros<>0))",
    "AND NOT EXISTS(SELECT 1 FROM public.v13_production_position pos WHERE pos.account_id=a.id",
    "AND pos.quantity_hundredths<>0)",
  ].join(" ");
  const rows=(await db.query(sql,[WARREN_V5_DATA_BOT_ID,
    WARREN_V5_DATA_PARAMETER_HASH,sha])).rows;
  for(const a of rows){
    if(UUID.test(String(a.owner_id))&&HASH.test(String(a.policy_hash))&&
      validAccount(String(a.id))){
      scheduled.set(key(String(a.owner_id),String(a.id)),
        {ownerId:String(a.owner_id),accountId:String(a.id),
          policyHash:String(a.policy_hash)});
    }
  }
  if(scheduled.size)ensureLoop(db);
  return {resumed:scheduled.size};
}
