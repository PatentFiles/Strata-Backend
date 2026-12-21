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
test('native PG: concrete login/gate, exact trigger-only exceptions, never invokes issuer',async()=>{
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
 const probe=()=>readFlexOwnerConnection(restricted,rev);
 try{
  await admin.query('CREATE SCHEMA IF NOT EXISTS private; CREATE ROLE '+login+' LOGIN NOINHERIT; CREATE ROLE '+writer+' NOLOGIN NOINHERIT;');
  assert.equal((await probe()).ok,false);
  await admin.query(triggers.join('\n'));
  await admin.query('CREATE FUNCTION '+gate+' RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET row_security=on AS $gate$'+body+'$gate$;');
  await admin.query('ALTER FUNCTION '+gate+' OWNER TO '+writer+'; REVOKE ALL ON FUNCTION '+gate+' FROM PUBLIC; GRANT USAGE ON SCHEMA private TO '+login+';');
  assert.equal((await probe()).ok,false);
  await admin.query('GRANT EXECUTE ON FUNCTION '+gate+' TO '+login);
  const good=await probe();
  assert.deepEqual(good,{ok:true,reason:'flex_isolated_gate_ready',revision:rev,permissionRecorded:false,
    workerStarted:false,ordersSubmitted:false,executionAuthority:'NONE'});
  await admin.query('CREATE FUNCTION public.fixture_callable() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;');
  assert.equal((await probe()).ok,false,'ordinary PUBLIC callable function refused');
  await admin.query('DROP FUNCTION public.fixture_callable(); CREATE TABLE public.fixture_scope(account_id text); GRANT SELECT(account_id) ON public.fixture_scope TO '+login);
  assert.equal((await probe()).ok,false,'column grant refused');
  await admin.query('DROP TABLE public.fixture_scope; ALTER FUNCTION public.strata_direct_source_immutable() SECURITY DEFINER;');
  assert.equal((await probe()).ok,false,'definer trigger refused');
  await admin.query('ALTER FUNCTION public.strata_direct_source_immutable() SECURITY INVOKER;');
  assert.equal((await probe()).ok,true);
  await admin.query('CREATE OR REPLACE FUNCTION '+gate+' RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET row_security=on AS $gate$'+body+' /* unknown body */$gate$;');
  assert.equal((await probe()).ok,false,'byte-different gate refused with otherwise unchanged roles');
  await admin.query('CREATE OR REPLACE FUNCTION '+gate+' RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET row_security=on AS $gate$'+body+'$gate$;');
  assert.equal((await probe()).ok,true);
  await admin.query('GRANT EXECUTE ON FUNCTION '+gate+' TO '+login+' WITH GRANT OPTION;');
  assert.equal((await probe()).ok,false,'grant option refused');
 }finally{await Promise.all([restricted.end(),admin.end()]);}
});
