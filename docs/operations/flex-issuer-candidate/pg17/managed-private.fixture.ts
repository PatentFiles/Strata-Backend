import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {Pool} from 'pg';
import {readFlexOwnerConnection} from '../../../../artifacts/api-server/src/direct-review/flexOwnerConnection';
import {verifyNarrowConnection} from '../../../../artifacts/api-server/src/direct-review/market-reader/hostedReaderMain';
import {checkHostCatalog} from '../../../../artifacts/api-server/src/direct-review/market-reader/trustedReaderHost';
import {reviewedHostBodies} from '../../../../artifacts/api-server/scripts/reader-host-pins.mjs';

const host=process.argv[2]!;
assert.match(host,/^\/private\/tmp\/pgrole615\.[a-zA-Z0-9]{8}$/);
assert.equal(host,process.env.HOME);
assert.equal(process.env.STRATA_OFFLINE_ORDERS_DISABLED,'true');
assert.equal(process.env.NODE_ENV,'test');
for (const k of ['LIVE_EXECUTION_ENABLED','V13_PRODUCTION_EXECUTION_ENABLED','FORWARD_TEST_PRODUCTION_WORKER_ENABLED'])
  assert.equal(process.env[k],'false');
assert.ok(!Object.keys(process.env).some(k=>/^(?:PG|RAILWAY|DATABASE|KALSHI|SUPABASE)/.test(k)));
const source='artifacts/api-server/src/';
const dir=source+'direct-review/market-reader/';
const docs='docs/operations/flex-issuer-candidate/';
const db='v13_disposable_615';
const pools:Pool[]=[];
function connect(user:string,database=db){
 const p=new Pool({host,user,database,max:1,port:5432,connectionTimeoutMillis:1800,
   options:'-c search_path=pg_catalog -c row_security=on'});
 pools.push(p);return p;
}
const text=(name:string)=>readFileSync(name,'utf8');
const reader='strata_private_market_reader_runtime_v1';
const flex='strata_direct_flex_run_service',writer='strata_champion_flex_run_issuer';
const definers=['probe_gate','enroll_gate','reconcile','post_gate','host'].map(k=>'strata_reader_'+k+'_definer_v1');
const all=[reader,...definers,flex,writer];
const results:string[]=[];
async function run(){
 const boot=connect('supabase_admin','postgres');
 assert.deepEqual((await boot.query(`SELECT current_setting('listen_addresses')='' AND
  current_setting('unix_socket_directories')=$1 AND inet_server_addr() IS NULL AND inet_client_addr() IS NULL
  AND current_setting('server_version_num')::int/10000=17 AND current_user='supabase_admin'
  AND session_user=current_user AND current_user::regrole::oid=10
  AND NOT EXISTS(SELECT FROM pg_roles WHERE rolname IN ('v13_test','postgres'))
  AND NOT EXISTS(SELECT FROM pg_database WHERE datname NOT IN ('postgres','template0','template1')) AS ok`,[host])).rows,[{ok:true}]);
 await boot.query('CREATE ROLE postgres LOGIN CREATEROLE NOSUPERUSER NOINHERIT; CREATE ROLE v13_test LOGIN SUPERUSER; CREATE ROLE unrelated NOLOGIN NOINHERIT');
 await boot.query('CREATE DATABASE '+db);
 const admin=connect('v13_test');
 const creator=connect('postgres');
 const q=(sql:string)=>admin.query(sql);
 await q('SET search_path=public; CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;');
 await q(text(source+'lib/strata/fixtures/ownerUnknownRecoveryPlatform.sql'));
 for(const file of ['0000_reviewed_release_schema','0004_c52_entry_policy_and_configured_stake','0009_v13_user_scoped_execution'])
   await q(text('lib/db/drizzle/'+file+'.sql'));
 await q('ALTER TABLE public.v13_production_account ENABLE ROW LEVEL SECURITY');
 await q(text('lib/db/drizzle/0012_kalshi_connection_credentials.sql'));
 for (const name of ['reader-probe-grants','providerOnePost','restrictedReaderProbeGate','restrictedEnrollAndPostGates','restrictedProviderReadGuard'])
   await q(text(dir+name+'.review-only.sql'));
 await q(text(dir+'fixtures/readerScopeRls.disposable.sql'));
 await q(text(dir+'restrictedHostEvidence.review-only.sql'));
 await q(text(dir+'readerGapRecovery.review-only.sql'));
 const gates=reviewedHostBodies(resolve(dir)) as Record<string,string>;
 assert.ok(Object.values(gates).every(h=>/^[a-f0-9]{64}$/.test(h)));
 assert.equal(Object.keys(gates).length,10);
 const pool=connect(reader);
 const service=connect(flex);
 const gate='private.strata_flex_owner_run_issue_v3(uuid,uuid,text,bigint,text,jsonb)';
 const signature=gate.split('(')[0]+'(p_owner uuid,p_request uuid,p_session text,p_expiry bigint,p_release text,p_binding jsonb)';
 const triggers=Array.from(text('lib/db/drizzle/0046_strata_direct_entry_source.sql').matchAll(/CREATE FUNCTION public\.strata_(?:direct_source|intent_source)_immutable\(\) RETURNS trigger\n[^]*?END \$\$;/g),m=>m[0]);
 assert.equal(triggers.length,2);
 await q(triggers.join('\n'));
 await q('CREATE ROLE '+flex+' LOGIN NOINHERIT;CREATE ROLE '+writer+' NOLOGIN NOINHERIT;');
 await q('GRANT USAGE ON SCHEMA private,public TO '+flex+','+writer);
 await q('CREATE FUNCTION '+signature+' RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET row_security=on AS $gate$'+text(docs+'issue-gate-body.sql')+'$gate$;');
 await q('ALTER FUNCTION '+gate+' OWNER TO '+writer+'; REVOKE ALL ON FUNCTION '+gate+' FROM PUBLIC;GRANT EXECUTE ON FUNCTION '+gate+' TO '+flex);
 const check=async()=>{
  const f=await readFlexOwnerConnection(service,'a'.repeat(40));
  assert.equal(f.ok,false);assert.equal(f.issuerReady,false);assert.equal(f.permissionRecorded,false);
  assert.equal(f.ordersSubmitted,false);assert.equal(f.executionAuthority,'NONE');
  return {flex:f.roleVerified,reader:await verifyNarrowConnection(pool,reader),host:await checkHostCatalog(pool,gates)};
 };
 const yes={flex:true,reader:true,host:true};
 assert.deepEqual(await check(),yes,'baseline');
 results.push('standalone');
 await creator.query('CREATE ROLE pg17_auto_reference NOLOGIN NOINHERIT');
 const edge=async(roles:string[])=> (await boot.query(`SELECT count(*)::int AS n, bool_and(m.grantor=10
   AND m.member='postgres'::regrole AND m.admin_option AND NOT m.inherit_option AND NOT m.set_option
   AND NOT pg_has_role(m.member,m.roleid,'SET') AND NOT pg_has_role(m.member,m.roleid,'USAGE')) AS admin_only
   FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.roleid WHERE r.rolname=ANY($1)`,[roles])).rows;
 assert.deepEqual(await edge(['pg17_auto_reference']),[{n:1,admin_only:true}]);
 // The official disposable RLS bootstrap requires zero role memberships. Add
 // the exact same PG17 administrative links only after its checks have passed.
 for(const role of all) await boot.query('GRANT '+role+' TO postgres WITH ADMIN TRUE, INHERIT FALSE, SET FALSE');
 assert.deepEqual(await edge(all),[{n:all.length,admin_only:true}]);
 results.push('matches_native_pg17_creator');
 const managed=await check();
 console.log(JSON.stringify({standalone:yes,managed,orders:0,authority:false}));
 assert.deepEqual(managed,yes,'verified PG17 administrative links');
 results.push('managed_metadata_only');
 for(const role of all){
   const expected=[flex,writer].includes(role)?{flex:false,reader:true,host:true}:
     {flex:true,reader:role===definers[4],host:false};
   for(const [change,restore,name] of [
    ['REVOKE '+role+' FROM postgres','GRANT '+role+' TO postgres WITH ADMIN TRUE, INHERIT FALSE, SET FALSE','missing_creator_link'],
    ['GRANT '+role+' TO postgres WITH ADMIN FALSE','GRANT '+role+' TO postgres WITH ADMIN TRUE','not_admin'],
    ['GRANT '+role+' TO postgres WITH SET TRUE','GRANT '+role+' TO postgres WITH SET FALSE','set'],
    ['GRANT '+role+' TO postgres WITH INHERIT TRUE','GRANT '+role+' TO postgres WITH INHERIT FALSE','inherit'],
    ['GRANT '+role+' TO unrelated WITH INHERIT FALSE, SET FALSE','REVOKE '+role+' FROM unrelated','extra_admin_link'],
    ['GRANT unrelated TO '+role+' WITH INHERIT FALSE, SET FALSE','REVOKE unrelated FROM '+role,'outgoing_role']
   ] as const){
    await boot.query(change);
    try {assert.deepEqual(await check(),expected,role+' '+name);results.push(role+'_'+name);}
    finally {await boot.query(restore);}
   }
 }
 await boot.query('ALTER ROLE postgres NOCREATEROLE');
 try {assert.deepEqual(await check(),{flex:false,reader:false,host:false});results.push('not_managed_creator');}
 finally {await boot.query('ALTER ROLE postgres CREATEROLE');}
 assert.deepEqual(await check(),yes);
 results.push('rechecked_after_restore');
 console.log(JSON.stringify({checks:results.length,cases:results,issuerReady:false,permissionRecorded:false,orders:0,network:'Unix only'}));
}
run().finally(async()=>{for(const p of pools)await p.end();}).catch(e=>{
 console.error(JSON.stringify({failure:e.code||e.name,stage:results.length,assertion:e.code==='ERR_ASSERTION'?e.message.split('\n')[0]:undefined}));process.exitCode=1;
});
