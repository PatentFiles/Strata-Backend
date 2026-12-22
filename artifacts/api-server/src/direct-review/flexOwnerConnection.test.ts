import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {Pool} from 'pg';
import {planFlexOwnerConnection,readFlexOwnerConnection} from './flexOwnerConnection';
import type {IssuerScope} from './config';
const rev='a'.repeat(40);
const login='strata_direct_flex_run_service', writer='strata_champion_flex_run_issuer';
const gate='private.strata_flex_owner_run_issue_v3(uuid,uuid,text,bigint,text,jsonb)';
const declaration=gate.slice(0,gate.indexOf('('))+
 '(p_owner uuid,p_request uuid,p_session text,p_expiry bigint,p_release text,p_binding jsonb)';
const legacy={user:'strata_direct_review_service',host:'db.aaaaaaaaaaaaaaaaaaaa.supabase.co',database:'postgres',port:5432,
  password:'fixture-existing-not-a-credential',ssl:{rejectUnauthorized:true,servername:'db.aaaaaaaaaaaaaaaaaaaa.supabase.co'}};
const env={STRATA_FLEX_OWNER_PREFLIGHT_SHA:rev,STRATA_FLEX_OWNER_ISSUER_DB_PASSWORD:'fixture-dedicated-not-a-credential',
  RAILWAY_GIT_COMMIT_SHA:rev,RAILWAY_GIT_BRANCH:'main'};
const scope={runMode:true,binding:{issuerRevision:rev,authIssuer:'https://aaaaaaaaaaaaaaaaaaaa.supabase.co/auth/v1'}} as IssuerScope;
test('default-off and narrowly binds same-release one-shot to dedicated verified TLS',()=>{
 assert.equal(planFlexOwnerConnection({},'--service-preflight',legacy,scope),null);
 const good=planFlexOwnerConnection(env,'--service-preflight',legacy,scope);
 assert.equal(good?.poolConfig.user,login);
 assert.equal(good?.poolConfig.max,1);
 assert.notEqual(good?.poolConfig.password,legacy.password);
 for(const [m,e,l] of [
   ['--serve-managed',env,legacy],['--preflight',env,legacy],
   ['--service-preflight',{...env,STRATA_FLEX_OWNER_PREFLIGHT_SHA:'b'.repeat(40)},legacy],
   ['--service-preflight',{...env,RAILWAY_GIT_BRANCH:'not-main'},legacy],
   ['--service-preflight',{...env,STRATA_FLEX_OWNER_ISSUER_DB_PASSWORD:legacy.password},legacy],
   ['--service-preflight',{...env,PGHOST:'untrusted'},legacy],
   ['--service-preflight',{...env,STRATA_FLEX_OWNER_ISSUER_ENABLED:'true'},legacy],
   ['--service-preflight',env,{...legacy,ssl:{rejectUnauthorized:false,servername:legacy.host}}],
   ['--service-preflight',env,{...legacy,connectionString:'postgresql://fixture.invalid/not-used'}],
 ] as const)assert.throws(()=>planFlexOwnerConnection(e,m,l,scope),/configuration_refused/);
});
test('metadata only: one client, read-only, rollback, and denial on catalog or cleanup failure',async t=>{
 for(const scenario of ['role denied','no rows','multiple rows','wrong types','contradictory','catalog failure','rollback failure'] as const){
  await t.test(scenario,async()=>{
   const seen:string[]=[];
   const client={
    async query(sql:string){
     if(sql.startsWith('WITH login AS')){
      seen.push('role');
      return {rows:[{allowed:scenario!=='role denied'}]};
     }
     if(sql.startsWith('WITH registry AS')){
      seen.push('registry');
      if(scenario==='catalog failure')throw Error('catalog refusal');
      const row={present:true,inert:true};
      return {rows:scenario==='no rows'?[]:scenario==='multiple rows'?[row,row]:
       scenario==='wrong types'?[{present:'true',inert:'true'}]:
       scenario==='contradictory'?[{present:false,inert:true}]:[row]};
     }
     seen.push(sql);
     if(sql==='ROLLBACK'&&scenario==='rollback failure')throw Error('rollback refusal');
     return {rows:[]};
    },
    release(destroy:boolean){seen.push(destroy?'destroy':'release');},
   };
   const pool={async connect(){seen.push('connect');return client;}} as unknown as Pool;
   const failed=scenario==='catalog failure'||scenario==='rollback failure';
   const verified=!failed&&scenario!=='role denied';
   assert.deepEqual(await readFlexOwnerConnection(pool,rev),{
    ok:false,issuerReady:false,roleVerified:verified,registry:'unverified',
    reason:verified?'flex_registry_unverified':'flex_isolated_gate_unverified',
    revision:rev,permissionRecorded:false,workerStarted:false,ordersSubmitted:false,executionAuthority:'NONE',
   });
   assert.deepEqual(seen,['connect','BEGIN ISOLATION LEVEL READ COMMITTED READ ONLY',
    "SET LOCAL lock_timeout='2s'","SET LOCAL statement_timeout='5s'",'role',
    ...(scenario==='role denied'?[]:['registry']),'ROLLBACK',failed?'destroy':'release']);
  });
 }
});
test('native PG: concrete login/gate, exact trigger-only exceptions, never invokes issuer',async t=>{
 const path=process.env.V13_DISPOSABLE_DATABASE_URL??'';
 assert.match(path,/^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/);
 assert.equal(path,process.env.DATABASE_URL);
 const url=new URL(path); url.username=login;
 const admin=new Pool({connectionString:path}), restricted=new Pool({connectionString:url.href,
  options:'-c search_path=pg_catalog -c row_security=on'});
 const body=readFileSync('../../docs/operations/flex-issuer-candidate/issue-gate-body.sql','utf8');
 assert.equal(createHash('sha256').update(body).digest('hex'),'7c64f246bb37146eaa7a83e572837bc5ffaece29c9261a49d3f3c7d5067b1110');
 const src=readFileSync('../../lib/db/drizzle/0046_strata_direct_entry_source.sql','utf8');
 const triggers=[...src.matchAll(/CREATE FUNCTION public\.strata_(?:direct_source|intent_source)_immutable\(\) RETURNS trigger\n[^]*?END \$\$;/g)].map(x=>x[0]);
 assert.equal(triggers.length,2);
 const probe=async()=>{
  const result=await readFlexOwnerConnection(restricted,rev);
  assert.equal(result.ok,false);
  assert.equal(result.issuerReady,false);
  assert.equal(result.executionAuthority,'NONE');
  assert.equal(result.permissionRecorded,false);
  if(!result.roleVerified){
   assert.equal(result.registry,'unverified');
   assert.equal(result.reason,'flex_isolated_gate_unverified');
  }
  return result;
 };
 try{
  await admin.query('CREATE SCHEMA IF NOT EXISTS private; CREATE ROLE '+login+' LOGIN NOINHERIT; CREATE ROLE '+writer+' NOLOGIN NOINHERIT;');
  assert.equal((await probe()).roleVerified,false);
  await admin.query(triggers.join('\n'));
  const installFixture=async(signature:string)=>{
   await admin.query('CREATE FUNCTION '+signature+' RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET row_security=on AS $gate$'+body+'$gate$;');
   await admin.query('ALTER FUNCTION '+gate+' OWNER TO '+writer+'; REVOKE ALL ON FUNCTION '+gate+' FROM PUBLIC;');
  };
  await admin.query('GRANT USAGE ON SCHEMA private TO '+login+','+writer+'; GRANT USAGE ON SCHEMA public TO '+writer);
  // regprocedure and prosrc alone cannot distinguish swapped UUID inputs or an
  // unnamed signature. PL/pgSQL can accept both definitions without executing.
  for(const [signature,why] of [
   [gate,'missing parameter names'],
   [declaration.replace('p_owner uuid,p_request uuid','p_request uuid,p_owner uuid'),'swapped owner/request'],
   [declaration.replace('p_binding jsonb','p_binding jsonb DEFAULT NULL'),'optional binding'],
  ] as const){
   await installFixture(signature);
   await admin.query('GRANT EXECUTE ON FUNCTION '+gate+' TO '+login);
   assert.equal((await probe()).roleVerified,false,why);
   await admin.query('DROP FUNCTION '+gate);
  }
  await installFixture(declaration);
  assert.equal((await probe()).roleVerified,false,'no execute privilege');
  await admin.query('GRANT EXECUTE ON FUNCTION '+gate+' TO '+login);
  for(const role of [login,writer]){
   await admin.query('REVOKE USAGE ON SCHEMA private FROM '+role);
   assert.equal((await probe()).roleVerified,false,'missing private schema usage for '+role);
   await admin.query('GRANT USAGE ON SCHEMA private TO '+role);
  }
  const expectCatalog=async(registry:'missing_or_partial'|'inert'|'unverified')=>{
   assert.deepEqual(await probe(),{ok:false,issuerReady:false,roleVerified:true,registry,
     reason:'flex_registry_'+registry,revision:rev,permissionRecorded:false,workerStarted:false,
     ordersSubmitted:false,executionAuthority:'NONE'});
  };
  await t.test('correct restricted login and gate, missing registry',()=>expectCatalog('missing_or_partial'));
  await t.test('partial registry remains unavailable',async()=>{
   await admin.query('CREATE TABLE private.strata_champion_flex_staged_receipt_v3(id uuid)');
   await expectCatalog('missing_or_partial');
  });
  await t.test('four names alone never prove a callable issuer',async()=>{
   await admin.query(`CREATE TABLE private.strata_champion_flex_transition_v3(id uuid);
    CREATE TABLE private.strata_champion_flex_ready_v3(id uuid);
    CREATE TABLE private.strata_champion_flex_active_run_v3(execution_authority boolean NOT NULL)`);
   await expectCatalog('unverified');
  });
  const active='private.strata_champion_flex_active_run_v3';
  const guard='flex_active_installed_inert';
  await t.test('wrong guard body and unvalidated constraint are unverified',async()=>{
   await admin.query('ALTER TABLE '+active+' ADD CONSTRAINT '+guard+' CHECK (execution_authority IS NOT NULL)');
   await expectCatalog('unverified');
   await admin.query('ALTER TABLE '+active+' DROP CONSTRAINT '+guard);
   await admin.query('ALTER TABLE '+active+' ADD CONSTRAINT '+guard+' CHECK (execution_authority IS FALSE) NOT VALID');
   await expectCatalog('unverified');
  });
  await t.test('validated inert constraint is recognized and still denied',async()=>{
   await admin.query('ALTER TABLE '+active+' VALIDATE CONSTRAINT '+guard);
   await expectCatalog('inert');
   const rows=await admin.query('SELECT count(*)::int AS count FROM '+active);
   assert.equal(rows.rows[0].count,0);
  });
  await admin.query('CREATE FUNCTION public.fixture_callable() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;');
  assert.equal((await probe()).roleVerified,false,'ordinary PUBLIC callable function refused');
  await admin.query('DROP FUNCTION public.fixture_callable(); CREATE TABLE public.fixture_scope(account_id text); GRANT SELECT(account_id) ON public.fixture_scope TO '+login);
  assert.equal((await probe()).roleVerified,false,'column grant refused');
  await admin.query('DROP TABLE public.fixture_scope; ALTER FUNCTION public.strata_direct_source_immutable() SECURITY DEFINER;');
  assert.equal((await probe()).roleVerified,false,'definer trigger refused');
  await admin.query('ALTER FUNCTION public.strata_direct_source_immutable() SECURITY INVOKER;');
  assert.equal((await probe()).roleVerified,true);
  await admin.query('CREATE OR REPLACE FUNCTION '+declaration+' RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET row_security=on AS $gate$'+body+' /* unknown body */$gate$;');
  assert.equal((await probe()).roleVerified,false,'byte-different gate refused with otherwise unchanged roles');
  await admin.query('CREATE OR REPLACE FUNCTION '+declaration+' RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET row_security=on AS $gate$'+body+'$gate$;');
  assert.equal((await probe()).roleVerified,true);
  await admin.query('GRANT EXECUTE ON FUNCTION '+gate+' TO '+login+' WITH GRANT OPTION;');
  assert.equal((await probe()).roleVerified,false,'grant option refused');
 }finally{await Promise.all([restricted.end(),admin.end()]);}
});
