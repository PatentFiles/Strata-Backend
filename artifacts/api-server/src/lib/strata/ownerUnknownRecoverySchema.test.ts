import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {activityTables,migrationManifest,schemaRoot,sourceManifest} from './ownerUnknownRecoverySchema.fixture';

test('full-schema manifest covers every checked-in migration and sidecar, including both 0043s',()=>{
 const manifest=sourceManifest();assert.equal(manifest.length,78);
 assert.equal(manifest.filter(m=>m.path==='sql/strata_warren_v3_native_execution.sql').length,1);
 assert.equal(manifest.filter(m=>m.path==='lib/db/drizzle/0052_owner_hold_to_settlement.sql').length,1);
 assert.equal(manifest.filter(m=>m.path==='lib/db/drizzle/0053_strike_owner_selection.sql').length,1);
 assert.equal(manifest.filter(m=>m.path==='lib/db/drizzle/0054_warren_strike_bot_selection.sql').length,1);
 assert.equal(manifest.filter(m=>m.path==='lib/db/drizzle/0055_strike_selection_runtime_delete.sql').length,1);
 assert.equal(manifest.filter(m=>m.path==='lib/db/drizzle/0056_strata_history_sessions.sql').length,1);
 assert.equal(manifest.filter(m=>m.path==='lib/db/drizzle/0057_history_session_policy_initplans.sql').length,1);
 assert.equal(manifest.filter(m=>m.path==='lib/db/drizzle/0051_owner_topup_verified_failed_receipt.sql').length,1);
 assert.equal(manifest.filter(m=>m.path==='lib/db/drizzle/0050_strata_live_decision_history.sql').length,1);
 assert.equal(manifest.filter(m=>m.path==='lib/db/drizzle/0049_strata_platform_official_fee_capture.sql').length,1);
 assert.equal(manifest.filter(m=>m.path==='lib/db/drizzle/0048_strata_one_kalshi_connection_per_owner.sql').length,1);
 assert.equal(manifest.filter(m=>m.path.includes('/0043_')).length,2);
 assert.ok(manifest.every(m=>/^[a-f0-9]{64}$/.test(m.sha256)));
});
test('dependency ordering preserves fee, protective and trace function prerequisites',()=>{
 const order=(a:string,b:string)=>assert.ok(migrationManifest.findIndex(n=>n.endsWith(a))<migrationManifest.findIndex(n=>n.endsWith(b)),`${a} before ${b}`);
 order('strata_fee_source_policy_independent_reviews.sql','0035_fee_trigger_search_path_hardening.sql');
 order('strata_in_app_protective_release_approval.sql','0044_v13_signal_decision_trace.sql');
 order('strata_protective_exit_local_no_send.sql','strata_protective_exit_fractional_quantity.sql');
 const finalFenceNoSend='strata_protective_exit_final_fence_no_send_reason.sql';
 assert.equal(migrationManifest.filter(p=>p==='sql/'+finalFenceNoSend).length,1);
 order('strata_protective_exit_fractional_quantity.sql',finalFenceNoSend);
 order('0043_strata_continuous_execution_grants.sql','maintenance-hardening-20261028.sql');
 order('strata_in_app_protective_release_approval.sql','held-consent-deadlines.sql');
 assert.equal(migrationManifest.filter(p=>p==='sql/held-consent-deadlines.sql').length,1);
 const settled='strata_owner_settled_cash_recovery_commit_fence.sql';
 assert.equal(migrationManifest.filter(p=>p==='sql/'+settled).length,1);
 order('0000_reviewed_release_schema.sql',settled);
 order('0013_kalshi_account_worker_lease.sql',settled);
 order('0046_strata_direct_entry_source.sql','strata_warren_v3_native_execution.sql');
 order('0052_owner_hold_to_settlement.sql','strata_warren_v3_native_execution.sql');
});
test('all independent activity tables have checked-in nondeferred account FKs',()=>{
 const sql=migrationManifest.map(p=>readFileSync(resolve(schemaRoot,p),'utf8')).join('\n');
 for(const table of activityTables){
  const ddl=sql.match(new RegExp(`CREATE TABLE IF NOT EXISTS private\\.${table} \\(([\\s\\S]*?)\\n\\);`))?.[1];
  assert.ok(ddl,table);assert.match(ddl,/execution_account_id text (?:PRIMARY KEY |NOT NULL |UNIQUE )*REFERENCES public\.v13_production_account\(id\)/,table);
 }
});
test('platform prerequisites cannot substitute synthetic trading tables or grant browser authority',()=>{
 const sql=readFileSync(resolve(schemaRoot,'artifacts/api-server/src/lib/strata/fixtures/ownerUnknownRecoveryPlatform.sql'),'utf8');
 assert.equal((sql.match(/CREATE TABLE/g)||[]).length,5);
 assert.doesNotMatch(sql,/CREATE TABLE\s+(?:public\.|private\.)?(?:v13_|strata_|kalshi_)/i);
 assert.doesNotMatch(sql,/GRANT\s+.*\s+TO\s+(?:anon|authenticated|service_role)/i);
});
