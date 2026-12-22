import assert from 'node:assert/strict';

/** Read-only deployment check. The code must not ship ahead of the lookup
 * indexes or durable progress trigger required by the ARM repair. */
export async function checkOwnerActivationReadbackSchema(db) {
 const result=await db.query(`SELECT
  EXISTS(SELECT 1 FROM pg_catalog.pg_index i
   WHERE i.indexrelid=to_regclass('public.strata_owner_activation_readback_lookup_v1')
     AND i.indrelid=to_regclass('public.v13_production_observation')
     AND i.indisvalid AND i.indisready) AS activation_lookup_index,
  EXISTS(SELECT 1 FROM pg_catalog.pg_index i
   WHERE i.indexrelid=to_regclass('private.strata_owner_latest_strike_decision_v1')
     AND i.indrelid=to_regclass('private.strata_live_decision_log_v1')
     AND i.indisvalid AND i.indisready) AS strike_decision_lookup_index,
  EXISTS(SELECT 1 FROM pg_catalog.pg_attribute
   WHERE attrelid=to_regclass('private.strata_owner_arm_attempt')
     AND attname='progress_events' AND atttypid='jsonb'::regtype AND NOT attisdropped)
    AS arm_progress_column,
  EXISTS(SELECT 1 FROM pg_catalog.pg_trigger
   WHERE tgrelid=to_regclass('private.strata_owner_arm_attempt')
     AND tgname='strata_owner_arm_progress_v1' AND tgenabled='O' AND NOT tgisinternal)
    AS arm_progress_trigger`);
 assert.equal(result.rows.length,1,'owner_activation_readback_schema_unverified');
 for(const value of Object.values(result.rows[0]))
  assert.equal(value,true,'owner_activation_readback_schema_unverified');
 return result.rows[0];
}
