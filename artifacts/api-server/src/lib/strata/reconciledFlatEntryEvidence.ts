import {economicExitNotDischarged} from './economicExitDischargeScope';
import type {Snapshot} from "../v13-production/types";
import type {EntryGateBlockReason} from "../v13-production/entryGateBlockAudit";

/** Read-only continuation evidence, called only AFTER committed reconciliation.
 * It grants no authority, changes no intent, and never clears a sticky STOP.
 * Unknown submissions, open positions, and remaining reservations stay held.
 */
export async function reconciledFlatEntryEvidence(
 db:{query(sql:string,params:unknown[]):Promise<{rows:Record<string,unknown>[]}>},
 input:{accountId:string;ownerId:string;snapshot:Snapshot;nowMs:number;fence?:{holderId:string;fencingToken:string;fingerprint:string};
  reportBlockReason?:(reason:EntryGateBlockReason)=>void},
):Promise<boolean>{
 const refuse=(reason:EntryGateBlockReason):false=>{
  try { input.reportBlockReason?.(reason); } catch { /* Advisory only. */ }
  return false;
 };
 try {
  const s=input.snapshot,age=input.nowMs-s.observedAtMs;
  if(!s.authenticated||!s.complete||!s.cashExact||s.unexplainedCashActivity)
    return refuse("flat_snapshot_not_authenticated_complete_exact");
  if(!Number.isFinite(age)||age<0||age>15_000)return refuse("flat_snapshot_not_fresh");
  if(!Array.isArray(s.orders)||s.orders.some(o=>o.terminal!==true))
    return refuse("flat_exchange_orders_not_terminal");
  if(!Array.isArray(s.positions)||s.positions.some(p=>p.quantityHundredths!=="0"))
    return refuse("flat_exchange_position_not_zero");
  const result=await db.query(`-- personal-session:reconciled-flat-entry
    SELECT a.reserved_micros::text AS reserved_micros,a.cash_micros::text AS cash_micros,
      a.blocked_reason,a.kill_switch,a.execution_enabled,
      (SELECT count(*)::text FROM v13_production_intent i WHERE i.account_id=a.id
        AND (i.state IN ('PREPARED','DISPATCHED','UNKNOWN') OR NOT i.terminal)${economicExitNotDischarged("i.account_id","i.client_order_id")}) AS unresolved,
      (SELECT count(*)::text FROM private.strata_emergency_exit_reservations r
        WHERE r.execution_account_id=a.id AND r.state IN ('PREPARED','DISPATCHED','UNKNOWN')${economicExitNotDischarged("r.execution_account_id","r.client_order_id")}) AS exits,
      (SELECT count(*)::text FROM v13_production_position p WHERE p.account_id=a.id
        AND (p.quantity_hundredths<>0 OR p.basis_micros<>0)) AS positions
    FROM v13_production_account a WHERE a.id=$1 AND a.owner_user_id=$2::uuid
    ${input.fence?`AND EXISTS (SELECT 1 FROM private.kalshi_account_worker_lease w
      WHERE w.execution_account_id=a.id AND w.owner_user_id=a.owner_user_id
      AND w.holder_id=$3 AND w.fencing_token=$4::bigint AND w.credential_fingerprint=$5
      AND a.key_fingerprint=$5 AND w.state='owned' AND w.arm_requested AND NOT w.account_kill
      AND w.heartbeat_at BETWEEN clock_timestamp()-interval '5 seconds' AND clock_timestamp())`:''}`,
   [input.accountId,input.ownerId,...(input.fence?[input.fence.holderId,input.fence.fencingToken,input.fence.fingerprint]:[])]);
  if(result.rows.length!==1)return refuse("flat_ledger_or_worker_fence_not_confirmed");
  const r=result.rows[0];
  if(r.reserved_micros!=="0")return refuse("flat_reserve_not_zero");
  if(r.cash_micros!==s.cashMicros)return refuse("flat_cash_mismatch");
  if(r.blocked_reason!==null)return refuse("flat_account_blocked");
  if(r.kill_switch!==false)return refuse("flat_account_kill_enabled");
  if(r.execution_enabled!==true)return refuse("flat_account_execution_disabled");
  if(r.unresolved!=="0")return refuse("flat_unresolved_intent");
  if(r.exits!=="0")return refuse("flat_unresolved_protective_exit");
  if(r.positions!=="0")return refuse("flat_ledger_position_not_zero");
  return true;
 }catch{return refuse("flat_evidence_read_failed");}
}
