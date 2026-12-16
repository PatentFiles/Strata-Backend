import {Pool} from "pg";
import {poolConfig} from "@workspace/db";
import {sharedDrainOnly,sharedDrainBoot} from "./sharedMaintenanceMode";
import {check,MaintenanceRefusal} from "./ownerMaintenanceScope";
import {checkBootInventory,collectSharedDrain,readInventory,verifiedDrainBoot} from "./sharedMaintenanceCollector";

// This is a cold mode of the actual API scheduler. No listener, CLI,
// user-supplied trigger, login fallback or transferred authority is added.
function observerConfig(){
 try{
  const url=new URL(process.env.STRATA_SHARED_OBSERVER_DATABASE_URL??"");
  const worker=new URL(process.env.DATABASE_URL??"");
  if(url.username!=="strata_maintenance_observer"||!url.password||!url.hostname||
    url.pathname!=="/postgres"||url.hash||url.host!==worker.host||url.pathname!==worker.pathname||
    worker.username===url.username||!worker.username||
    [...url.searchParams.keys()].some(k=>k!=="sslmode")||url.searchParams.getAll("sslmode").length!==1||
    url.searchParams.get("sslmode")!=="verify-full")throw Error();
  const config=poolConfig(url.href),runtime=poolConfig(worker.href);
  for(const c of [config,runtime]){
   if(!c.ssl||typeof c.ssl!=="object"||c.ssl.rejectUnauthorized!==true)throw Error();
  }
  return {...config,max:1,connectionTimeoutMillis:1200,idleTimeoutMillis:1000,
    application_name:"strata_drain_observer",allowExitOnIdle:true};
 }catch{throw new MaintenanceRefusal("drain_observer_config_refused");}
}
let claimed=false;
export function startSharedDrainScheduler(){
 if(!sharedDrainOnly)return null;
 check(!claimed&&sharedDrainBoot&&process.env.STRATA_SHARED_DRAIN_ENABLED==="true","drain_start_refused");
 const pin=verifiedDrainBoot();
 const config=observerConfig();
 claimed=true;
 const observer=new Pool(config);
 let closed=false,done=false,active:Promise<void>|undefined;
 let closeSession:(()=>void)|undefined;
 let lastDocument:string|undefined,reported=false;
 const seen=new Set<string>();
 const report=(status:string,id?:string,stage?:string)=>{
  // Non-secret challenge and observation correlation only. Never log
  // arguments, a signature, account data, connection errors or file data.
  console.info("STRATA_SHARED_DRAIN",JSON.stringify({status,boot:sharedDrainBoot,
   ...(id?{observationId:id}:{}),...(stage?{stage}:{}),executionAuthority:"NONE"}));
 };
 const live=()=>!closed&&!done;
 const bound=()=>live()&&verifiedDrainBoot()===pin;
 observer.on("error",()=>{closed=true;report("observer_unavailable");});
 async function poll(){
  let id:string|undefined;
  try{
   const input=await readInventory(observer);
   if(!live()||input.document===lastDocument)return;
   lastDocument=input.document;
   reported=false;
   check(bound(),"drain_boot_changed");
   id=checkBootInventory(input);
   if(seen.has(id))return;
   check(seen.size<32,"drain_request_limit");
   seen.add(id);
   const receipt=await collectSharedDrain(observer,input.document,bound,release=>{
    if(closed)release();else closeSession=release;
   });
   done=true;
   report("observation_committed",receipt.observationId);
  }catch(err){
   if(err instanceof MaintenanceRefusal&&err.message==="drain_commit_unknown_read_back_observation"){
    done=true;
    report("read_back_before_retry",id);
   }else if(!reported){
    reported=true;
    const stage=err instanceof MaintenanceRefusal&&[
     "drain_inventory_refused","drain_inventory_changed","drain_boot_changed","drain_database_unverified",
     "drain_observer_scope_unavailable","drain_window_invalid","drain_trust_unverified","drain_tls_unavailable",
     "drain_evidence_expired","drain_observation_refused","drain_observation_changed","drain_worker_scheduled",
     "drain_signed_flat_required","drain_account_changed","maintenance_stopped_flat_scope_required",
     "drain_collector_unavailable","drain_role_connection_unavailable","drain_inventory_unavailable"
    ].includes(err.message)?err.message:"drain_unavailable";
    report(id?"observation_refused":"inventory_unavailable_or_refused",id,stage);
   }
  }
 }
 const timer=setInterval(()=>{
  if(!live()){clearInterval(timer);return;}
  if(!active)active=poll().finally(()=>{active=undefined;});
 },150);
 timer.unref();
 report("awaiting_signed_inventory");
 return {async close(){
  closed=true;
  clearInterval(timer);
  await active;
  closeSession?.();
  await observer.end();
 }};
}
