import {observePrepareRead,type PrepareReadCapture} from '../v13-production/prepareReadTiming';
import {canonical,digest,requireProof,type Snapshot} from '../v13-production/types';
type Row=Record<string,unknown>;type Query={query(sql:string,args?:unknown[]):Promise<{rows:Row[]}>};
/** Rollout only; false retains the original fail-closed UNKNOWN behavior. A
 * missing migration/function with rollout enabled is a DB failure, never zero. */
export const economicExitFinalityEnabled=()=>process.env.STRATA_ECONOMIC_EXIT_FINALITY_ENABLED==='true';
export function economicExitNotDischarged(account:string,client:string,skipAbsentReceipt=false):string {
 for(const value of [account,client])if(!/^(?:[a-zA-Z_][a-zA-Z0-9_]*\.)?[a-zA-Z_][a-zA-Z0-9_]*$/.test(value))throw Error('economic_discharge_sql_identifier_invalid');
 if(!economicExitFinalityEnabled())return '';
 const proof=`private.strata_has_economic_exit_discharge(${account},${client})`;
 if(!skipAbsentReceipt)return ` AND NOT ${proof}`;
 // This narrow PIN read optimization can only skip a proof that would be false.
 // An absent receipt REMAINS unresolved. An existing receipt always invokes
 // the full canonical proof. Qualified outer aliases prevent accidental inner
 // column binding in the EXISTS subquery; default callers retain exact SQL.
 for(const value of [account,client])if(!/^[a-zA-Z_][a-zA-Z0-9_]*\.[a-zA-Z_][a-zA-Z0-9_]*$/.test(value)||value.startsWith('economic_candidate.'))throw Error('economic_discharge_qualified_outer_alias_required');
 return ` AND NOT CASE WHEN EXISTS(SELECT 1 FROM private.strata_economic_exit_discharge economic_candidate
  WHERE economic_candidate.execution_account_id=${account} AND economic_candidate.client_order_id=${client})
  THEN ${proof} ELSE false END`;
}
/**
 * Only a canonical, recorded economic EXIT discharge can be excluded from
 * owner STOP / bot-change exposure counts. An absent or NULL client ID remains
 * unresolved. This is a reporting/control projection, never ledger mutation,
 * never an authority to release cash, and never a substitute for current
 * positions, reservation balances, or signed exchange evidence.
 *
 * The rollout gate is deliberately identical to reconciliation: older schema
 * installations retain the original conservative checks.
 */
export function unresolvedEconomicExposureSQL(account:string,client:string,kind?:string):string {
 if(!economicExitFinalityEnabled())return '';
 if(kind&&!/^[a-zA-Z_][a-zA-Z0-9_]*\.[a-zA-Z_][a-zA-Z0-9_]*$/.test(kind))
  throw Error('economic_discharge_sql_identifier_invalid');
 // Reuse the already audited indexed-existence shortcut. The canonical
 // verifier's join plan can be expensive; do not invoke it for every status
 // read on an intent that has no immutable discharge candidate.
 const guarded=economicExitNotDischarged(account,client,true);
 if(!kind)return guarded;
 if(!guarded.startsWith(' AND NOT CASE WHEN EXISTS'))
  throw Error('economic_discharge_guard_unverified');
 // A discharge can only retire an EXIT. ENTRY and NULL kinds still block.
 return ` AND (${kind} IS DISTINCT FROM 'EXIT' OR (${guarded.slice(5)}))`;
}
export const BOUNDED_ECONOMIC_CTE=`WITH selected AS MATERIALIZED (
   SELECT d.*,d.xmin::text AS row_revision FROM private.strata_economic_exit_discharge d
    WHERE execution_account_id=$1 ORDER BY request_id LIMIT 1001
  )`;
export const BOUNDED_ECONOMIC_ROWS=`SELECT d.*,CASE WHEN (SELECT count(*) FROM selected)<=1000
    THEN private.strata_has_economic_exit_discharge($1,d.client_order_id)
    ELSE false END AS canonical_verified FROM selected d`;
const BOUNDED_ECONOMIC_PROOF_SQL=`${BOUNDED_ECONOMIC_CTE} ${BOUNDED_ECONOMIC_ROWS} ORDER BY request_id`;
// Use the same bounded canonical proof as a scalar beside other locked
// account facts. Preserve receipt order and the exact nested JSON payload.
// Never treat a missing, non-array or truncated projection as no receipts.
export const ECONOMIC_RECEIPTS_JSON=`(SELECT coalesce(json_agg(d ORDER BY d.request_id),'[]'::json)
 FROM (${BOUNDED_ECONOMIC_ROWS}) d)`;

export function verifiedReceiptArray(account:string,rows:unknown){
 requireProof(Array.isArray(rows),"economic_discharge_receipt_unverified");
 return verifiedEconomicProjection(account,rows);
}

export async function readEconomicExitDischarges(db:Query,account:string,_lock=false,projectCanonical:boolean|"bounded-prepare"=false,prepareReads?:PrepareReadCapture){
 if(!economicExitFinalityEnabled())return [] as Row[];
 // Immutable rows need SELECT only; the owning account lock fences new receipt
 // insertion. Never grant UPDATE merely to issue a redundant FOR SHARE.

 // PREPARE and opted-in first-entry checks batch the proofs. Count only the
 // bounded set first, so histories beyond the existing cap still skip the
 // canonical function entirely. The same account lock fences the writers.
 const sql=projectCanonical==="bounded-prepare"?BOUNDED_ECONOMIC_PROOF_SQL:
  `SELECT d.*,d.xmin::text AS row_revision${projectCanonical?',private.strata_has_economic_exit_discharge($1,d.client_order_id) AS canonical_verified':''}
  FROM private.strata_economic_exit_discharge d
  WHERE execution_account_id=$1 ORDER BY request_id LIMIT 1001`;
 const result=await observePrepareRead(prepareReads,'receipt_rows',()=>db.query(sql,[account]));
 if(!projectCanonical)return verifyEconomicExitDischargeRows(db,account,result.rows,prepareReads);
 return verifiedEconomicProjection(account,result.rows);
}
export function verifiedEconomicProjection(account:string,rows:Row[]){
 requireProof(rows.length<=1000,'economic_discharge_history_capacity');
 // One statement re-evaluates every immutable receipt using the canonical
 // SQL function. The financial writer repeats the proof under the owner lock.
 // Keep the proof-only column outside the original request/history digest.
 return rows.map(({canonical_verified,...d})=>{
  verifiedReceipt(account,d);
  requireProof(canonical_verified===true,'economic_discharge_financial_contradiction');
  return d;
 });
}
function verifiedReceipt(account:string,d:Row){
  const p=typeof d.payload==='string'?JSON.parse(d.payload):d.payload;
  requireProof(p&&typeof p==='object'&&!Array.isArray(p)&&digest(p)===d.payload_digest&&
   p.accountId===account&&p.ownerId===d.owner_user_id&&p.exitId===d.exit_intent_id&&p.parentId===d.entry_intent_id&&
   p.reservationId===d.reservation_id&&p.settlementEventId===d.settlement_event_id&&p.settlementDigest===d.settlement_digest&&
   p.bookingRequestId===d.booking_request_id&&p.bookingDigest===d.booking_digest&&p.transportOutcome==='UNKNOWN'&&p.tradingAuthorized===false&&
   canonical(p.exitRequest)===canonical(d.exit_request)&&p.exitCapabilityDigest===d.exit_capability_digest,
   'economic_discharge_receipt_unverified');
}
export async function verifyEconomicExitDischargeRows(db:Query,account:string,rows:Row[],prepareReads?:PrepareReadCapture){
 requireProof(rows.length<=1000,'economic_discharge_history_capacity');
 for(const d of rows){
  verifiedReceipt(account,d);
  const valid=await observePrepareRead(prepareReads,'canonical_receipt',()=>db.query('SELECT private.strata_has_economic_exit_discharge($1,$2) AS verified',[account,d.client_order_id]));
  requireProof(valid.rows.length===1&&valid.rows[0].verified===true,'economic_discharge_financial_contradiction');
 }
 return rows;
}
export function assertNoEconomicExitContradiction(discharges:Row[],snapshot:{orders:{request:{clientOrderId:string}}[];fills:{clientOrderId:string}[]}){
 const clients=new Set(discharges.map(d=>String(d.client_order_id)));
 requireProof(!snapshot.orders.some(o=>clients.has(o.request.clientOrderId))&&!snapshot.fills.some(f=>clients.has(f.clientOrderId)),
  'economic_discharge_late_order_or_fill_requires_review');
}

export function assertEconomicDischargeSettlements(discharges:Row[],snapshot:Snapshot){
 requireProof(discharges.every(d=>snapshot.settlements.filter(s=>
  `settlement:${s.id}`===d.settlement_event_id&&digest(s)===d.settlement_digest).length===1),
  'economic_discharge_final_settlement_unverified');
}
