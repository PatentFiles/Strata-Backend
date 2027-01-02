import {randomUUID} from "node:crypto";
import {writeLiveDecisionBatch} from "../v13-production/liveDecisionAnalytics";
import {dedicatedTelemetryPool} from "../v13-production/telemetryWriterPool";
import {GTB_ID,GTB_HASH,splitSizing} from "./identity";
import type {Owner} from "./custody";
import type {Observation} from "./feed";
import {gtbPulse,type CycleResult} from "./pulse";

export type DecisionTrace={
  reason?:string; observation?:Observation; pricedAtMs?:number; committedMicros?:string; proposedMicros?:string;
  yesContracts?:number; noContracts?:number; sideCapMicros?:string; yesPaidMicros?:string; noPaidMicros?:string; replies?:("ACK"|"REJECTED"|"UNKNOWN")[];
};
const explain:Record<string,string>={
  gtb_size_below_one:"The remaining side budget cannot cover one whole contract and its fee allowance. No order sent.",
  gtb_no_size:"No whole-contract quote fits the available depth, price and risk limits. No order sent.",
  gtb_budget_used:"A required side has used its fee-inclusive budget for this market. Waiting for the next market.",
  gtb_closing:"Inside the closing window. Waiting for the next market.",
  gtb_fast_move:"BTC moved too quickly for a passive quote. Waiting for a fresh book.",
  gtb_risk:"The proposed quote exceeds remaining cash or risk limits.",
  gtb_position:"Waiting for existing inventory to reconcile before adding exposure.",
  gtb_pending:"An earlier request still needs confirmation. No new order sent.",
  gtb_resting:"Monitoring existing resting orders. No new order sent.",
  gtb_cancel_review:"Checking cancellation and fills against signed exchange history.",
  gtb_rejected:"Kalshi rejected the passive quote. No fill is assumed.",
  gtb_accepted:"Quote acknowledged. Only confirmed fills affect positions.",
  gtb_partial_ack:"Only part of the quote was acknowledged. Checking exchange history.",
  gtb_uncertain:"Order acceptance is uncertain. Awaiting signed history before further exposure.",
  gtb_market_data:"Waiting for a current benchmark and order book.",
  gtb_global_stop:"Trading is disabled. Reconciling outstanding exposure.",
  gtb_recovery:"Checking open orders and settlement while stopping.",
};
const waits=new Set(["gtb_size_below_one","gtb_no_size","gtb_budget_used","gtb_closing","gtb_fast_move","gtb_resting","gtb_cancel_review","gtb_recovery"]);
export function decision(trace:DecisionTrace,error=false):CycleResult{
  const replies=trace.replies;
  const reason=error?trace.reason??"gtb_cycle_error":
    replies?.includes("UNKNOWN")?"gtb_uncertain":
    replies?.includes("ACK")?(replies.includes("REJECTED")?"gtb_partial_ack":"gtb_accepted"):
    replies?.length?"gtb_rejected":trace.reason??"gtb_no_size";
  const missing=["gtb_market_data","gtb_stale","gtb_invalid_book"].includes(reason);
  const detail=explain[reason]??(missing?explain.gtb_market_data!:
    error?"GTB could not complete this cycle. Checking account and market state.":"Waiting for verified account and market conditions.");
  return {reason,detail,
    outcome:error?"ERROR":waits.has(reason)?"PASS":reason==="gtb_accepted"||reason==="gtb_partial_ack"?"QUALIFIED":"BLOCKED",
    phase:error?"ERROR":missing?"AWAITING_MARKET_DATA":
      ["gtb_pending","gtb_uncertain","gtb_recovery","gtb_cancel_review"].includes(reason)?"RECOVERING":"EVALUATING"};
}

export function historyRow(owner:Owner,trace:DecisionTrace,result:CycleResult,at:number){
  const obs=trace.observation,t=obs?.tape;
  return {
    id:randomUUID(),execution_account_id:owner.accountId,owner_user_id:owner.ownerId,
    observed_at:new Date(at).toISOString(),release_commit_sha:owner.sha,
    stage:"OBSERVATION" as const,outcome:result.outcome,reason_code:result.reason,reason_detail:result.detail,
    market_ticker:t?.market??null,direction:"NONE",signal:trace.replies?.length?"WATCH":"PASS",
    direct_source_id:null,policy_hash:owner.policy,policy_revision:null,
    configured_stake_cents:owner.stake>0n?Number(owner.stake/10000n):null,
    allocation_preset:null,strategy_version:splitSizing?"2.0.0":"1.1.0",strategy_parameter_hash:GTB_HASH,
    facts:{botId:GTB_ID,strategyId:GTB_ID,botParameterHash:GTB_HASH,allocation:splitSizing?"equal_cash_50_50":"automatic",
      brti:obs?.brti,strike:obs?.strike,bookAtMs:t?.bookMs,sourceAtMs:t?.sourceMs,
      fairYesPpm:t?.fairYes,uncertaintyPpm:t?.uncertainty,yesBidMicros:t?.yesBid,noBidMicros:t?.noBid,
      // Preserve the inputs needed to distinguish sub-contract sizing from
      // a thin book, adverse price moves and late decisions in offline reviews.
      yesDepth:t?.yesDepth,noDepth:t?.noDepth,adverseYesMicros:t?.adverseYes,
      closeMs:t?.closeMs,pricedAtMs:trace.pricedAtMs,observedSamples:obs?.observedSamples,
      moveBps:t?.moveBps,committedMicros:trace.committedMicros,proposedMicros:trace.proposedMicros,
      contractsPerLeg:splitSizing?undefined:trace.yesContracts??trace.noContracts,sideCapMicros:trace.sideCapMicros,yesPaidMicros:trace.yesPaidMicros,noPaidMicros:trace.noPaidMicros,
      yesContracts:trace.yesContracts,noContracts:trace.noContracts,acknowledgements:trace.replies?.filter(r=>r==="ACK").length}
  };
}
type Row=ReturnType<typeof historyRow>;
// Independent, bounded writer. Retry only durable telemetry IDs, never orders.
// The production writer checks ownership and deduplicates the primary key.
export function createReporter(write:(rows:Row[])=>Promise<number>=async rows=>
  writeLiveDecisionBatch(await dedicatedTelemetryPool(),rows)){
  const queue:{owner:Owner;row:Row}[]=[];
  let writing=false;
  async function drain(){
    if(writing||!queue.length)return;
    writing=true;
    try{
      while(queue.length){
        const batch=queue.slice(0,16);
        try{
          const count=await write(batch.map(v=>v.row));
          queue.splice(0,batch.length);
          for(const {owner} of batch){
            const state=gtbPulse(owner);
            if(state)state.historyDelayed=count!==batch.length;
          }
        }catch{
          for(const {owner} of queue){
            const state=gtbPulse(owner);
            if(state)state.historyDelayed=true;
          }
          console.warn("GTB_HISTORY_UNAVAILABLE");
          break;
        }
      }
    }finally{writing=false;}
  }
  return (owner:Owner,trace:DecisionTrace,error=false,at=Date.now())=>{
    const state=gtbPulse(owner);
    if(!state)return;
    const result=decision(trace,error);
    state.at=at;state.cycles++;state.last=result;
    if(queue.length>=128){state.historyDelayed=true;void drain();return;}
    queue.push({owner,row:historyRow(owner,trace,result,at)});
    void drain();
  };
}
