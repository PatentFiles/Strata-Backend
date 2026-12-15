import {BOUNDED_ECONOMIC_CTE,BOUNDED_ECONOMIC_ROWS,verifiedEconomicProjection} from "../strata/economicExitDischargeScope";
import {requireProof} from "./types";
import type {PoolClient} from "@workspace/db";

/** Read-only owned-account gate facts from one coherent statement snapshot.
 * Caller already holds its account FOR UPDATE. No lock is added or moved;
 * the separate approved-policy FOR SHARE still follows every gate invocation.
 * No result survives this invocation. Master is observed within this statement,
 * up to one RTT earlier than the former sequential read, never cached.
 */
export const OWNED_GATE_READ_SQL = `
 WITH uncertain AS MATERIALIZED (
   SELECT EXISTS(SELECT 1 FROM v13_production_intent WHERE account_id=$1
     AND state IN ('DISPATCHED','UNKNOWN') AND ($2::text IS NULL OR id<>$2)) AS has_uncertain_order
 ), owned AS MATERIALIZED (
   SELECT has_uncertain_order, CASE WHEN $3::boolean OR NOT has_uncertain_order
     THEN (SELECT owner_user_id::text FROM v13_production_account WHERE id=$1)
     ELSE NULL END AS owner_user_id FROM uncertain
 ), master AS MATERIALIZED (
   SELECT owned.*, CASE WHEN ($3::boolean OR NOT has_uncertain_order) AND owner_user_id=$4::text
     THEN (SELECT coalesce(jsonb_agg(jsonb_build_object('manual_kill_switch',manual_kill_switch,
       'live_execution_enabled',live_execution_enabled)),'[]'::jsonb) FROM live_execution_config)
     ELSE '[]'::jsonb END AS master_rows FROM owned
 ) SELECT master.*, CASE WHEN jsonb_array_length(master_rows)=1
     AND master_rows->0->'manual_kill_switch'='false'::jsonb
     AND master_rows->0->'live_execution_enabled'='true'::jsonb
   THEN (SELECT coalesce(jsonb_agg(jsonb_build_object('policy_hash',p.policy_hash)),'[]'::jsonb)
     FROM v13_live_money_policy p JOIN v13_production_account a
       ON a.policy_id=p.id AND a.id=p.execution_account_id
     WHERE a.id=$1 AND a.owner_user_id::text=$4::text AND p.state='APPROVED')
   ELSE '[]'::jsonb END AS policy_rows FROM master`;

/** After canonical proof, re-read all remaining IDs and master/policy facts
 * together, under the same account lock. Never accept a truncated set. */
export const OWNED_RECHECK_WITH_IDS_SQL = `
 SELECT facts.*,ARRAY(SELECT id::text FROM v13_production_intent
   WHERE account_id=$1 AND state IN ('DISPATCHED','UNKNOWN')
     AND ($2::text IS NULL OR id<>$2) LIMIT 1001) AS remaining_ids
 FROM (${OWNED_GATE_READ_SQL}) facts`;

/** Under account FOR UPDATE, read the initial authority and the bounded
 * canonical receipts in the SAME statement. No lock or policy is supplied
 * by a caller. The separate post-proof recheck remains a new snapshot.
 * Keep receipts in native column types (including int8 and timestamptz).
 */
const FIRST_GATE_SQL=`${BOUNDED_ECONOMIC_CTE}, initial AS MATERIALIZED (${OWNED_GATE_READ_SQL})
 SELECT to_jsonb(f) AS gate_facts,proof.*
 FROM initial f LEFT JOIN LATERAL (
   ${BOUNDED_ECONOMIC_ROWS} WHERE f.has_uncertain_order ORDER BY request_id
 ) proof ON true`;

export async function firstEntryGateRead(tx:PoolClient,account:string,ignore:string|null,owner:string){
 const {rows}=await tx.query(FIRST_GATE_SQL,[account,ignore,false,owner]);
 const facts=rows[0]?.gate_facts;
 requireProof(facts&&typeof facts.has_uncertain_order==="boolean","production_initial_gate_unverified");
 // A single NULL-extended row indicates no discharge. In particular it
 // never clears an unresolved intent. An invalid projection must throw.
 const empty=rows.length===1&&rows[0].request_id===null&&rows[0].canonical_verified===null;
 const receipts=empty?[]:verifiedEconomicProjection(account,rows.map(({gate_facts,...receipt})=>receipt));
 return {facts,receipts};
}
