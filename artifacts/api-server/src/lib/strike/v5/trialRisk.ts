import {FIXED_ID,FIXED_RULE,TRIAL_LIMITS,V5_TRIAL_ID} from "./spec";

type Query={query(sql:string,params:unknown[]):Promise<{rows:Record<string,unknown>[]}>};
const amount=(value:unknown)=>{
  if(typeof value!=="string"||!/^\d{1,19}$/.test(value))throw Error("v5_trial_risk_unknown");
  return BigInt(value);
};

// No reporting session, date, release, policy or restart filter. The original
// entry owns its position until final settlement. Basis includes entry fees.
// A resting reservation or an uncertain POST also consumes the loss budget.
export async function trialRisk(db:Query,accountId:string,ownerId:string,fixed=false) {
  const row=(await db.query(`SELECT
    coalesce(sum(greatest(0,-p.realized_pnl_micros)),0)::text AS losses,
    coalesce(sum(p.basis_micros+i.reserved_micros),0)::text AS exposure,
    count(*) FILTER (WHERE i.terminal AND i.filled_hundredths>0 AND p.quantity_hundredths=0
      AND p.basis_micros=0 AND i.reserved_micros=0 AND EXISTS
        (SELECT 1 FROM public.v13_production_event e WHERE e.account_id=i.account_id
          AND e.intent_id=i.id AND e.kind='SETTLEMENT'))::int AS completed,
    count(*) FILTER (WHERE p.id IS NULL OR p.basis_micros IS NULL OR p.realized_pnl_micros IS NULL
      OR p.basis_micros<0 OR i.reserved_micros<0 OR i.reserved_micros IS NULL
      OR (p.quantity_hundredths>0 AND p.basis_micros=0))::int AS missing
    FROM public.v13_production_intent i
    LEFT JOIN public.v13_production_position p ON p.id=i.id AND p.account_id=i.account_id
      AND p.market=i.market AND p.side=i.side
    WHERE i.account_id=$1 AND i.kind='ENTRY' AND i.decision->>'strategyId' IN ($3,$4)
      HAVING EXISTS (SELECT 1 FROM public.v13_production_account a
        WHERE a.id=$1 AND a.owner_user_id=$2::uuid)`,[accountId,ownerId,V5_TRIAL_ID,FIXED_ID])).rows[0];
  if(!row||row.missing!==0||typeof row.completed!=="number"||!Number.isSafeInteger(row.completed)||row.completed<0)
    throw Error("v5_trial_ledger_incomplete");
  const loss=amount(row.losses),exposure=amount(row.exposure);
  const left=BigInt(fixed?FIXED_RULE.lossLimitMicros:TRIAL_LIMITS.totalLossMicros)-loss-exposure;
  return {lossMicros:String(loss),exposureMicros:String(exposure),completed:row.completed,
    overLimit:left<0n,remainingMicros:left>0n&&(fixed||row.completed<TRIAL_LIMITS.completedMarkets)?String(left):"0"};
}
export function trialBudget(stake:string,risk:Awaited<ReturnType<typeof trialRisk>>){
  return String([amount(stake),amount(TRIAL_LIMITS.perOrderMicros),amount(risk.remainingMicros)]
    .reduce((a,b)=>a<b?a:b));
}
