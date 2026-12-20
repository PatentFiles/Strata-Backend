import type {PersonalSessionControl} from './personalExecutionSupervisor';
import {ownedRuntimeBot,CHAMPION_RUNTIME_BOT,WARREN_RUNTIME_BOT,type RuntimeBotId,type RuntimeScopeDb} from './ownedRuntimeScope';
type Start=Parameters<PersonalSessionControl['start']>[0];
type Pending={owner:string;cancelled:boolean;engine?:PersonalSessionControl};
const refused=(reason:string)=>({ok:false,reason,workerStarted:false});
/** One routing boundary, two independent implementation/state graphs. Shared
 * owner-account locks conserve actual cash. No balances or journal rows are
 * duplicated, and a switch never moves another bot's open position. */
export function createBotRuntimeRouter(db:RuntimeScopeDb,champion:PersonalSessionControl,warren:PersonalSessionControl):PersonalSessionControl{
 const engines=[champion,warren] as const,pending=new Map<string,Pending>();
 let closing=false;const ownerStops=new Map<string,number>();
 const active=(owner:string,account:string)=>engines.filter(e=>e.isScheduled(owner,account));
 const select=(bot:RuntimeBotId)=>bot===WARREN_RUNTIME_BOT?warren:champion;
 return {
  isScheduled:(owner,account)=>active(owner,account).length>0,
  async start(input:Start){
   if(closing)return refused('bot_runtime_shutting_down');
   if(ownerStops.has(input.userId))return refused('bot_runtime_owner_stopping');
   if(input.action!=='START'&&input.action!=='ARM')return refused('bot_runtime_action_invalid');
   if(pending.has(input.accountId))return refused('bot_runtime_start_in_progress');
   const pin:Pending={owner:input.userId,cancelled:false};pending.set(input.accountId,pin);
   try{
    if(process.env.STRATA_STRIKE_V4_LIVE_ENABLED==='true'){
     const strike=await db.query(`SELECT strategy_id FROM private.strata_owner_strike_selection WHERE owner_user_id=$1::uuid AND execution_account_id=$2`,[input.userId,input.accountId]).catch(()=>({rows:[]}));
     if(strike.rows[0]?.strategy_id==='strike-quantitative-v4')return refused('strike_runtime_selected');
    }
    const chosen=select(await ownedRuntimeBot(db,input.userId,input.accountId));
    if(pin.cancelled)return refused('bot_runtime_start_cancelled');
    const scheduled=active(input.userId,input.accountId);
    if(scheduled.some(e=>e!==chosen))return refused('bot_runtime_other_engine_active');
    pin.engine=chosen;
    return await chosen.start(input);
   }catch(error){
    const message=error instanceof Error?error.message:'';
    if(/^bot_runtime_[a-z_]+$/.test(message))return refused(message);
    return refused('bot_runtime_routing_unavailable');
   }finally{if(pending.get(input.accountId)===pin)pending.delete(input.accountId);}
  },
  async stop(input){
   const pin=pending.get(input.accountId);
   if(pin&&pin.owner!==input.userId)return {workerStopped:false,managingExposure:false};
   if(pin)pin.cancelled=true;
   const targets=new Set(active(input.userId,input.accountId));if(pin?.engine)targets.add(pin.engine);
   // Do not consult a changed/invalid selection for STOP: stop the actual
   // running instance. An unresolved startup remains cancellation-fenced.
   if(!targets.size)return {workerStopped:true,managingExposure:false};
   const results=await Promise.all([...targets].map(e=>e.stop(input)));
   return {workerStopped:results.every(r=>r.workerStopped),managingExposure:results.some(r=>r.managingExposure===true)};
  },
  async stopOwner(owner,action='STOP'){
   ownerStops.set(owner,(ownerStops.get(owner)??0)+1);
   try{
    for(const pin of pending.values())if(pin.owner===owner)pin.cancelled=true;
    const results=await Promise.allSettled(engines.map(e=>e.stopOwner(owner,action)));
    const done=results.flatMap(r=>r.status==='fulfilled'?[r.value]:[]);
    return {workerStopped:done.length===engines.length&&done.every(r=>r.workerStopped),
      managingExposure:done.some(r=>r.managingExposure===true)};
   }finally{const n=ownerStops.get(owner)!-1;if(n)ownerStops.set(owner,n);else ownerStops.delete(owner);}
  },
  async quiesce(){
   closing=true;
   for(const pin of pending.values())pin.cancelled=true;
   const results=await Promise.all(engines.map(e=>e.quiesce?e.quiesce():Promise.resolve({stopped:false,managingExposure:true})));
   return {stopped:results.every(r=>r.stopped),managingExposure:results.some(r=>r.managingExposure)};
  },
  retireSettledStoppedTask(owner,account,fence){
   const targets=active(owner,account);if(targets.length!==1)return false;
   return targets[0].retireSettledStoppedTask?.(owner,account,fence)===true;
  },
 };
}
