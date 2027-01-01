import {GTB_ID} from '../gtb/identity';
import {strikeStartAllocation} from '../strike/v4/startAllocation';
import type {PersonalSessionControl} from './personalExecutionSupervisor';
import {ownedRuntimeBot,CHAMPION_RUNTIME_BOT,STRIKE_RUNTIME_BOT,WARREN_RUNTIME_BOT,V5_DATA_RUNTIME_BOT,V5_RUNTIME_BOT,TRIAL_RUNTIME_BOT,FIXED_RUNTIME_BOT,type RuntimeBotId,type RuntimeScopeDb} from './ownedRuntimeScope';
type Start=Parameters<PersonalSessionControl['start']>[0];
type Pending={owner:string;cancelled:boolean;engine?:PersonalSessionControl};
const refused=(reason:string)=>({ok:false,reason,workerStarted:false});
/** One routing boundary. Upgraded Warren uses STRIKE V4. Legacy delayed-cross
 * never starts and never falls back to Champion or STRIKE. */
const unavailableStrike:PersonalSessionControl={isScheduled:()=>false,start:async()=>({ok:false,reason:'strike_engine_unavailable',workerStarted:false}),
 stop:async()=>({workerStopped:true,managingExposure:false}),stopOwner:async()=>({workerStopped:true,managingExposure:false}),
 quiesce:async()=>({stopped:true,managingExposure:false})};
export function createBotRuntimeRouter(db:RuntimeScopeDb,champion:PersonalSessionControl,warren:PersonalSessionControl,
 strike:PersonalSessionControl=unavailableStrike,v5Data:PersonalSessionControl=unavailableStrike,v5:PersonalSessionControl=unavailableStrike,
 gtb:PersonalSessionControl=unavailableStrike):PersonalSessionControl{
 const engines=[champion,warren,strike,v5Data,v5,gtb] as const,pending=new Map<string,Pending>();
 let closing=false;const ownerStops=new Map<string,number>();
 const active=(owner:string,account:string)=>engines.filter(e=>e.isScheduled(owner,account));
 const select=(bot:RuntimeBotId)=>bot===GTB_ID?gtb:bot===STRIKE_RUNTIME_BOT?strike:bot===V5_DATA_RUNTIME_BOT?v5Data:(bot===V5_RUNTIME_BOT||bot===TRIAL_RUNTIME_BOT||bot===FIXED_RUNTIME_BOT)?v5:bot===CHAMPION_RUNTIME_BOT?champion:null;
 return {
  isScheduled:(owner,account)=>active(owner,account).length>0,
  async start(input:Start){
   if(closing)return refused('bot_runtime_shutting_down');
   if(ownerStops.has(input.userId))return refused('bot_runtime_owner_stopping');
   if(input.action!=='START'&&input.action!=='ARM')return refused('bot_runtime_action_invalid');
   if(pending.has(input.accountId))return refused('bot_runtime_start_in_progress');
   const pin:Pending={owner:input.userId,cancelled:false};pending.set(input.accountId,pin);
   try{
    const bot=await ownedRuntimeBot(db,input.userId,input.accountId);
    if(bot===GTB_ID&&gtb===unavailableStrike)return refused('gtb_engine_unavailable');
    if(bot===WARREN_RUNTIME_BOT)return refused('warren_strike_upgrade_required');
    if(strikeStartAllocation()&&bot!==STRIKE_RUNTIME_BOT&&bot!==V5_RUNTIME_BOT&&bot!==TRIAL_RUNTIME_BOT&&bot!==FIXED_RUNTIME_BOT)return refused('strike_selection_required');
    const chosen=select(bot);
    if(!chosen)return refused('strike_engine_unavailable');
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
