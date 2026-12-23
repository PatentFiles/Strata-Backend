import { economicExitFinalityEnabled } from "./economicExitDischargeScope";

/**
 * Read-only explanation of old submitted EXITs whose positions already
 * settled economically but whose exchange transport remains UNKNOWN.
 * A verified economic-discharge receipt is NOT proof of cancellation.
 *
 * This diagnostic cannot repair orders, change cash, or authorize ARM/START.
 * The full authenticated, signed cash/history workflow remains mandatory.
 */
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
type Query={query(sql:string,params?:unknown[]):Promise<{rows:Record<string,unknown>[]}>};
const flatCount=(v:unknown)=>Number.isSafeInteger(Number(v))&&Number(v)>=0?Number(v):-1;
export type HistoricalExitRolloutDiagnosis=Readonly<{
  reason:"commissioning_cash_verified_exit_discharge_rollout_disabled" |
    "commissioning_cash_verified_exit_still_requires_signed_history" |
    "commissioning_cash_history_needs_account_review";
  verifiedLegacyExits:number;
  originalTransportUnknown:true;
  tradingAuthorized:false;
  cashWritten:false;
  ordersSubmitted:0;
}>;
export async function diagnoseHistoricalExitRollout(
 db:Query, owner:string, enabled=economicExitFinalityEnabled(),
):Promise<HistoricalExitRolloutDiagnosis|null>{
 if(!UUID.test(owner))return null;
 const query=[
  "WITH owned AS (",
  " SELECT id FROM public.v13_production_account a",
  " WHERE a.owner_user_id=$1::uuid AND a.subaccount=1 AND a.exchange_index=2",
  " AND a.commissioned=true AND a.execution_enabled=false",
  " AND a.kill_switch=true AND a.blocked_reason IS NULL",
 " AND a.reserved_micros=0 LIMIT 2",
  "), pending AS (",
  " SELECT i.*,private.strata_has_economic_exit_discharge(i.account_id,i.client_order_id) AS discharge_verified",
  " FROM public.v13_production_intent i JOIN owned a ON a.id=i.account_id",
  " WHERE (i.terminal IS NOT TRUE OR i.state IN ('PREPARED','DISPATCHED','UNKNOWN')",
  " OR i.reserved_micros<>0)",
  ") SELECT (SELECT count(*)::int FROM owned) AS accounts,",
  " (SELECT count(*)::int FROM pending) AS unresolved,",
  " (SELECT count(*)::int FROM pending i",
  " WHERE i.kind='EXIT' AND i.state IN ('UNKNOWN','DISPATCHED')",
  " AND i.terminal=false AND i.exchange_order_id IS NULL",
  " AND i.filled_hundredths=0 AND i.reserved_micros=0",
  " AND i.discharge_verified IS TRUE) AS canonical_exits,",
  " (SELECT count(*)::int FROM public.v13_production_position p",
  " JOIN owned a ON a.id=p.account_id",
  " WHERE p.quantity_hundredths<>0 OR p.basis_micros<>0) AS open_positions,",
 " (SELECT count(*)::int FROM private.strata_emergency_exit_reservations r",
 " JOIN owned a ON a.id=r.execution_account_id",
 " WHERE r.state IN ('PREPARED','DISPATCHED','UNKNOWN')",
 " AND private.strata_has_economic_exit_discharge(r.execution_account_id,r.client_order_id) IS NOT TRUE)",
 " AS undischarged_exit_markers",
 ].join(" ");
 const response=await db.query(query,[owner]);
 if(response.rows.length!==1)return null;
 const s=response.rows[0]!, accounts=flatCount(s.accounts),
  unresolved=flatCount(s.unresolved),canonical=flatCount(s.canonical_exits),
  positions=flatCount(s.open_positions),
  markers=flatCount(s.undischarged_exit_markers);
 if(accounts!==1||unresolved<1||canonical<1||positions!==0||markers<0)return null;
 const reason=unresolved!==canonical||markers!==0?"commissioning_cash_history_needs_account_review":
  enabled?"commissioning_cash_verified_exit_still_requires_signed_history":
   "commissioning_cash_verified_exit_discharge_rollout_disabled";
 return {reason,verifiedLegacyExits:canonical,originalTransportUnknown:true,
  tradingAuthorized:false,cashWritten:false,ordersSubmitted:0};
}
