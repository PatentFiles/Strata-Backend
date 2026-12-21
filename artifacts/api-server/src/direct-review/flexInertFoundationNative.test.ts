import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pool} from '@workspace/db';
const u=process.env.V13_DISPOSABLE_DATABASE_URL;
assert.match(u??'',/^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/);
assert.equal(u,process.env.DATABASE_URL);
after(()=>pool.end());
const root=resolve(process.cwd(),'../..');
function file(n:string){return readFileSync(resolve(root,n),'utf8');}
function slice(s:string,a:string,b:string){const start=s.indexOf(a),end=s.indexOf(b,start+a.length);assert(start!==-1&&end!==-1);return s.slice(start,end);}
test('full native schema accepts and reverses inert owner approval foundation without V2 drift',async()=>{
 const x=await pool.connect();
 try{
   await x.query("CREATE SCHEMA IF NOT EXISTS private; CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY); CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE ROLE strata_api_runtime;");
   const arm=file('supabase/migrations/20261125205247_owner_arm_preparation.sql');
   await x.query(arm);
   const v2=file('docs/qualification/champion-v2-install.sql');
   await x.query(slice(v2,'ALTER TABLE public.v13_live_money_policy DROP CONSTRAINT v13_live_money_policy_entry_mode_check','CREATE FUNCTION private.strata_review_policy_guard()'));
   await x.query(slice(v2,'CREATE FUNCTION private.strata_review_policy_guard()','-- Keep all 0052 checks.'));
   await x.query(slice(v2,'CREATE OR REPLACE FUNCTION public.strata_check_owner_held_policy()','CREATE ROLE strata_champion_policy_writer'));
   if((await x.query("SELECT 1 FROM pg_trigger WHERE tgrelid='public.v13_production_account'::regclass AND tgname='strata_check_owner_held_policy'")).rows.length===0)
     await x.query("CREATE TRIGGER strata_check_owner_held_policy BEFORE INSERT OR UPDATE OF owner_held_policy,owner_user_id,id ON public.v13_production_account FOR EACH ROW EXECUTE FUNCTION public.strata_check_owner_held_policy()");
   // The controlled credential/custody relations are external to Drizzle.
   // Install only their named prerequisite shape, not a live credential or actor.
   await x.query("CREATE TABLE private.kalshi_account_worker_lease(id uuid);CREATE TABLE private.strata_durable_owner_fee_state(model_id uuid);CREATE TABLE private.strata_direct_review_custody_v1(id uuid);");
   const watch=async()=>({
      guards:(await x.query(`SELECT c.conname,pg_get_constraintdef(c.oid) shape FROM pg_constraint c WHERE
       c.conrelid IN ('public.v13_live_money_policy'::regclass,'public.v13_production_account'::regclass,'private.strata_owner_arm_attempt'::regclass)
       ORDER BY c.conname`)).rows,
      triggers:(await x.query(`SELECT t.tgname,t.tgenabled,encode(sha256(convert_to(p.prosrc,'UTF8')),'hex') body
       FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid WHERE t.tgname IN ('strata_owner_arm_history_guard','strata_check_owner_held_policy','review_immutable_class') ORDER BY t.tgname`)).rows,
      counts:(await x.query("SELECT (SELECT count(*)::int FROM public.v13_production_account) a,(SELECT count(*)::int FROM public.v13_live_money_policy) p,(SELECT count(*)::int FROM public.v13_production_intent) i")).rows,
   });
   const base=await watch();
   assert.equal(base.triggers.length,3);
   assert.deepEqual(base.counts,[{a:0,p:0,i:0}]);
   await x.query("CREATE ROLE fixture_flex_nobypass NOLOGIN NOINHERIT; ALTER DEFAULT PRIVILEGES GRANT SELECT,INSERT,UPDATE ON TABLES TO fixture_flex_nobypass; ALTER DEFAULT PRIVILEGES GRANT EXECUTE ON FUNCTIONS TO fixture_flex_nobypass;");
   const q=(n:string)=>file('docs/operations/flex-issuer-candidate/'+n);
   await x.query(q('01-default-off-schema.sql'));
   const result=(await x.query(q('03-catalog-read-only.sql'))).rows[0];
   for(const [k,v] of Object.entries(result))assert.equal(v,true,k);
   assert.equal((await x.query("SELECT has_function_privilege('fixture_flex_nobypass','private.strata_flex_closed_registry_immutable_v3()','EXECUTE') AS ok")).rows[0]?.ok,false);
   assert.deepEqual(await watch(),base);
   await x.query("SET ROLE fixture_flex_nobypass");
   await assert.rejects(x.query(q('04-rollback-empty-only.sql')),/rollback_refused_without_complete_row_visibility/);
   await x.query("ROLLBACK; RESET ROLE");
   await x.query("CREATE ROLE strata_direct_flex_run_service NOLOGIN NOINHERIT");
   await assert.rejects(x.query(q('04-rollback-empty-only.sql')),/rollback_refused_after_issuer_or_roles_install/);
   await x.query("ROLLBACK; DROP ROLE strata_direct_flex_run_service");
   await x.query(`INSERT INTO private.strata_champion_flex_staged_receipt_v3
    (nonce,owner_user_id,execution_account_id,release_sha,previous_policy_id,previous_policy_hash,stake_cents,configured_stake_revision,control_epoch,custody_id,owner_session_digest,challenge_digest,fee_artifact_digest,accepted_at)
    VALUES(gen_random_uuid(),gen_random_uuid(),'strata-account-'||repeat('a',24),repeat('b',40),'fixture',repeat('c',64),2001,1,1,gen_random_uuid(),repeat('d',64),repeat('e',64),repeat('f',64),now())`);
   await assert.rejects(x.query(q('04-rollback-empty-only.sql')),/rollback_refused_owner_records_exist/);
   await x.query('ROLLBACK');
   assert.equal((await x.query('SELECT count(*)::int n FROM private.strata_champion_flex_staged_receipt_v3')).rows[0]?.n,1);
   // Test-only cleanup: the signed confirmation record above is synthetic.
   await x.query('TRUNCATE private.strata_champion_flex_active_run_v3,private.strata_champion_flex_ready_v3,private.strata_champion_flex_transition_v3,private.strata_champion_flex_staged_receipt_v3');
   await x.query(q('04-rollback-empty-only.sql'));
   assert.equal((await x.query("SELECT to_regclass('private.strata_champion_flex_active_run_v3') n")).rows[0]?.n,null);
   assert.equal((await x.query("SELECT to_regprocedure('private.strata_flex_closed_registry_immutable_v3()') n")).rows[0]?.n,null);
   assert.deepEqual(await watch(),base);
   console.log('FULL NATIVE: default-off apply + empty rollback; original V2 policy/account/ARM constraints and trigger digests identical; no owner account, intent, gate authority or production row.');
 } finally {x.release();}
});
