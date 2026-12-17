import assert from 'node:assert/strict';

/**
 * Deployment rejection only. Never called from API startup or health checks:
 * recovery must remain accessible after process loss. A pending promotion is
 * unsafe even when an owned lease is stale, unarmed or managing protection.
 * This statement observes one snapshot, NOT a lock through Railway cutover.
 * Keep automatic deploys paused and exclude concurrent starts and promotions.
 * It grants no permission, makes no financial changes and cannot prove venue
 * flatness or substitute for the operator's signed reconciliation check.
 */
export const idleSql = `
WITH inventory(rel) AS (VALUES
 ('private.kalshi_account_worker_lease'::regclass),
 ('private.strata_owner_arm_attempt'::regclass),
 ('public.v13_production_account'::regclass),
 ('public.v13_production_position'::regclass),
 ('public.v13_production_intent'::regclass),
 ('private.strata_emergency_exit_reservations'::regclass),
 ('private.strata_manual_profit_withdrawals'::regclass),
 ('private.strata_auto_withdrawal_maintenance'::regclass)
)
SELECT
 -- An empty result under owner-filtered RLS is not fleet evidence. Require
 -- the existing unconditional trusted API SELECT policy on every input.
 NOT pg_is_in_recovery() AND current_setting('transaction_read_only')='on'
 AND current_setting('row_security')='on' AND current_user=session_user
 AND pg_has_role(session_user,'strata_api_runtime','USAGE')
 AND EXISTS (SELECT FROM pg_roles WHERE rolname=session_user AND NOT
   (rolsuper OR rolcreaterole OR rolcreatedb OR rolbypassrls OR rolreplication))
 AND NOT EXISTS (SELECT FROM inventory i WHERE NOT row_security_active(i.rel)
   OR NOT EXISTS (SELECT FROM pg_policy p WHERE p.polrelid=i.rel
     AND p.polcmd IN ('*','r') AND p.polpermissive
     AND 'strata_api_runtime'::regrole::oid=ANY(p.polroles)
     AND pg_get_expr(p.polqual,p.polrelid)='true')
   OR EXISTS (SELECT FROM pg_policy p WHERE p.polrelid=i.rel
     AND p.polcmd IN ('*','r') AND NOT p.polpermissive)) AS visible,
 NOT EXISTS (SELECT FROM private.kalshi_account_worker_lease
   WHERE arm_requested IS DISTINCT FROM false OR
   ((state='released' AND NOT account_kill) OR (state='killed' AND account_kill)) IS NOT TRUE) AS workers_idle,
 NOT EXISTS (SELECT FROM private.strata_owner_arm_attempt r
   JOIN public.v13_production_account a ON a.id=r.execution_account_id
   WHERE r.control_epoch=a.owner_control_epoch AND r.state IN ('PREPARING','STARTING','READY')
   AND r.expires_at>statement_timestamp()) AS starts_idle,
 NOT EXISTS (SELECT FROM public.v13_production_account WHERE reserved_micros IS DISTINCT FROM 0)
 AND NOT EXISTS (SELECT FROM public.v13_production_position WHERE quantity_hundredths IS DISTINCT FROM 0
   OR basis_micros IS DISTINCT FROM 0) AS capital_idle,
 NOT EXISTS (SELECT FROM public.v13_production_intent i
   WHERE i.reserved_micros IS DISTINCT FROM 0 OR
   ((i.terminal IS DISTINCT FROM true OR i.state IN ('PREPARED','DISPATCHED','UNKNOWN'))
    AND CASE WHEN $1::boolean AND i.kind='EXIT' AND i.state IN ('DISPATCHED','UNKNOWN')
      AND i.exchange_order_id IS NULL AND i.terminal=false AND i.client_order_id IS NOT NULL
      THEN private.strata_has_economic_exit_discharge(i.account_id,i.client_order_id) IS DISTINCT FROM true
      ELSE true END)) AS intents_idle,
 NOT EXISTS (SELECT FROM private.strata_emergency_exit_reservations x
   WHERE x.state IN ('PREPARED','DISPATCHED','UNKNOWN')
   AND CASE WHEN $1::boolean AND x.state='UNKNOWN' AND x.client_order_id IS NOT NULL
     THEN private.strata_has_economic_exit_discharge(x.execution_account_id,x.client_order_id) IS DISTINCT FROM true
     ELSE true END) AS protective_idle,
 NOT EXISTS (SELECT FROM private.strata_manual_profit_withdrawals
   WHERE state IN ('prepared','attempted','pending','uncertain'))
 AND NOT EXISTS (SELECT FROM private.strata_auto_withdrawal_maintenance
   WHERE state IS DISTINCT FROM 'completed') AS withdrawals_idle`;

/** The independent Champion service must not drain or gate Warren.
 * Exclusion requires the exact DB-owned Warren selection and matching owner.
 * Unknown accounts or bot ids stay in the protected Champion set. */
export const championIdleSql=idleSql
 .replace('WITH inventory(rel) AS (VALUES',`WITH excluded_warren AS (
   SELECT a.id FROM public.v13_production_account a
   JOIN private.strata_owner_bot_selection b ON b.execution_account_id=a.id AND b.owner_user_id=a.owner_user_id
   WHERE b.bot_id='warren-buffett-delayed-cross-v1'
 ), inventory(rel) AS (VALUES ('private.strata_owner_bot_selection'::regclass),`)
 .replace('WHERE arm_requested IS DISTINCT FROM false OR',
  "WHERE NOT EXISTS(SELECT FROM excluded_warren w WHERE w.id=private.kalshi_account_worker_lease.execution_account_id) AND (arm_requested IS DISTINCT FROM false OR")
 .replace('IS NOT TRUE) AS workers_idle','IS NOT TRUE)) AS workers_idle')
 .replace('WHERE r.control_epoch=a.owner_control_epoch',"WHERE NOT EXISTS(SELECT FROM excluded_warren w WHERE w.id=a.id) AND r.control_epoch=a.owner_control_epoch")
 .replace('WHERE reserved_micros IS DISTINCT FROM 0)',"WHERE NOT EXISTS(SELECT FROM excluded_warren w WHERE w.id=public.v13_production_account.id) AND reserved_micros IS DISTINCT FROM 0)")
 .replace('WHERE quantity_hundredths IS DISTINCT FROM 0',"WHERE NOT EXISTS(SELECT FROM excluded_warren w WHERE w.id=public.v13_production_position.account_id) AND (quantity_hundredths IS DISTINCT FROM 0")
 .replace('OR basis_micros IS DISTINCT FROM 0) AS capital_idle','OR basis_micros IS DISTINCT FROM 0)) AS capital_idle')
 .replace('WHERE i.reserved_micros IS DISTINCT FROM 0 OR',"WHERE NOT EXISTS(SELECT FROM excluded_warren w WHERE w.id=i.account_id) AND (i.reserved_micros IS DISTINCT FROM 0 OR")
 .replace('ELSE true END)) AS intents_idle','ELSE true END))) AS intents_idle')
 .replace("WHERE x.state IN ('PREPARED','DISPATCHED','UNKNOWN')", "WHERE NOT EXISTS(SELECT FROM excluded_warren w WHERE w.id=x.execution_account_id) AND x.state IN ('PREPARED','DISPATCHED','UNKNOWN')")
 .replace("WHERE state IN ('prepared','attempted','pending','uncertain')", "WHERE NOT EXISTS(SELECT FROM excluded_warren w WHERE w.id=private.strata_manual_profit_withdrawals.execution_account_id) AND state IN ('prepared','attempted','pending','uncertain')")
 .replace("WHERE state IS DISTINCT FROM 'completed'", "WHERE NOT EXISTS(SELECT FROM excluded_warren w WHERE w.id=private.strata_auto_withdrawal_maintenance.execution_account_id) AND state IS DISTINCT FROM 'completed'");
export const replacementReadSql=env=>env.STRATA_EXECUTION_RUNTIME_ROLE==='CHAMPION'?championIdleSql:idleSql;

const expected = Object.freeze({
 visible:true, workers_idle:true, starts_idle:true, capital_idle:true,
 intents_idle:true, protective_idle:true, withdrawals_idle:true,
});

export async function checkReplacement(client, env) {
 // Do not reuse an earlier privilege-check snapshot. No lock on owner rows.
 await client.query('BEGIN READ ONLY');
 try {
  await client.query('SET LOCAL search_path=pg_catalog');
  await client.query("SET LOCAL lock_timeout='1s'");
  await client.query("SET LOCAL statement_timeout='5s'");
  return await verifyReplacementSnapshot(client,env,true);
 } finally {
  await client.query('ROLLBACK');
 }
}

export async function verifyReplacementSnapshot(client,env,readOnly){
 // The startup handoff may only change the routing row. Use the very same
 // availability predicate as read-only preflight under its exclusive lock.
 const base=replacementReadSql(env);
 const sql=readOnly?base:base.replace("current_setting('transaction_read_only')='on'",
                                          "current_setting('transaction_read_only')='off'");
 if(!readOnly)assert.notEqual(sql,base);
 const result=await client.query(sql,[env.STRATA_ECONOMIC_EXIT_FINALITY_ENABLED==='true']);
 assert.deepEqual(result.rows,[expected]);
 return expected;
}
