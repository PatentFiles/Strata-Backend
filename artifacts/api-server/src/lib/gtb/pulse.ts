import type {Owner} from "./custody";
import type {UserExecutionView} from "../strata/userExecutionScope";

// Status is local to the worker and its exact lease. No TTL refresh on reads,
// market ticks or successful History writes. A restarted task starts at zero.
export type CycleResult={
  reason:string; detail:string; outcome:"PASS"|"QUALIFIED"|"BLOCKED"|"ERROR";
  phase:"EVALUATING"|"AWAITING_MARKET_DATA"|"RECOVERING"|"ERROR";
};
type Pulse={ownerId:string; holder:string; fence:string; cycles:number;
  at:number|null; last:CycleResult|null; historyDelayed:boolean};
const active=new Map<string,Pulse>();
export function beginGtb(owner:Owner){
  const state:Pulse={ownerId:owner.ownerId,holder:owner.holder,fence:owner.fence,
    cycles:0,at:null,last:null,historyDelayed:false};
  active.set(owner.accountId,state);
}
export function gtbPulse(o:Pick<Owner,"ownerId"|"accountId"|"holder"|"fence">){
  const state=active.get(o.accountId);
  return state?.ownerId===o.ownerId&&state.holder===o.holder&&state.fence===o.fence?state:null;
}
export function endGtb(o:Owner){
  if(gtbPulse(o))active.delete(o.accountId);
}
export function projectGtb(view:UserExecutionView,accountId:string,ownerId:string,holder:string|null,
  fence:string|null,now:number){
  const local=active.get(accountId);
  if(local?.ownerId!==ownerId)return false;
  const current=gtbPulse({accountId,ownerId,holder:holder??"",fence:fence??""});
  const age=now-Date.parse(view.workerHeartbeatAt??"");
  const expired=!current||!Number.isFinite(age)||age < -2000||age>=25000||
    (current.at!==null&&now-current.at>=25000);
  view.workerPhase=expired?"STALE":view.workerArmRequested===false||view.financialHoldReason!=null
    ?"RECOVERING":current.last?.phase??"SCHEDULED";
  view.workerCycleCount=current?.cycles??0;
  view.lastStrikeDecisionReason=null;
  view.lastStrikeEvaluationAt=null;
  view.gtbActivity={at:current?.at?new Date(current.at).toISOString():null,
    detail:current?.last?.detail??null,historyDelayed:current?.historyDelayed??false};
  return true;
}
