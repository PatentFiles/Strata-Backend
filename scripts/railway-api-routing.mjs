import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {verifyReplacementSnapshot} from './railway-replacement-guard.mjs';

const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export function routingEnabled(env){
 // Brady's same-service handoff is Champion-only. An inherited feature flag
 // must never acquire its routing pointer from Warren or the no-worker router.
 if(env.STRATA_EXECUTION_RUNTIME_ROLE==='WARREN'||env.STRATA_EXECUTION_RUNTIME_ROLE==='ROUTER')return false;
 const flag=env.STRATA_RAILWAY_ROUTED_CUTOVER;
 if(flag===undefined||flag==='false')return false;
 assert.equal(flag,'true');
 return true;
}

// The launcher has already verified main, the clean image and Railway SHA.
// Both Champion and Warren use the same @workspace/db pool. Do not rely on
// connection labels under a transaction pooler or a URL overriding PGAPPNAME.
export function routeEnvironment(env,build){
 if(!routingEnabled(env))return env;
 const target=new URL(env.DATABASE_URL);
 assert.match(target.hostname,/^db\.[a-z0-9]{20}\.supabase\.co$/);
 assert.ok(!target.port||target.port==='5432');
 for(const k of ['host','hostaddr','options','application_name','fallback_application_name','service'])
   assert.ok(!target.searchParams.has(k));
 for(const k of ['RAILWAY_DEPLOYMENT_ID','RAILWAY_SERVICE_ID','RAILWAY_ENVIRONMENT_ID'])assert.match(env[k]??'',uuid);
 assert.equal(env.RAILWAY_GIT_COMMIT_SHA,build.revision);
 assert.match(build.revision,/^[0-9a-f]{40}$/);
 assert.match(build.tree,/^[0-9a-f]{40}$/);
 assert.match(build.sourceSha256,/^[0-9a-f]{64}$/);
 return {...env,PGAPPNAME:'strata-api:'+env.RAILWAY_DEPLOYMENT_ID,
  STRATA_RUNTIME_TREE:build.tree,STRATA_RUNTIME_DIGEST:build.sourceSha256};
}

const catalog=`
WITH defs AS (SELECT p.* FROM pg_proc p WHERE p.oid IN
 ('private.strata_route_transition_v1()'::regprocedure,
 'private.strata_route_image_v1(text,uuid,uuid,uuid,text,text,text)'::regprocedure))
SELECT current_user=session_user AND current_setting('row_security')='on'
 AND current_setting('transaction_isolation')='read committed'
 AND current_setting('session_replication_role')='origin'
 AND current_setting('application_name')=$1
 AND NOT pg_is_in_recovery()
 AND pg_has_role(session_user,'strata_api_runtime','USAGE')
 AND NOT pg_has_role(session_user,'strata_api_route_writer','MEMBER')
 AND EXISTS(SELECT FROM pg_roles WHERE rolname='strata_api_route_writer'
     AND NOT (rolcanlogin OR rolsuper OR rolinherit OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls))
 AND NOT has_table_privilege(session_user,'private.strata_api_route_busy_v1','SELECT')
 AND (SELECT count(*)=2 FROM defs d WHERE d.prosecdef
     AND encode(sha256(convert_to(d.prosrc,'UTF8')),'hex')=CASE d.proname
       WHEN 'strata_route_image_v1' THEN '00e09510d402d1254387584a9904b305cdf6fc6b9cf8309c983781f2bd32b6cc'
       WHEN 'strata_route_transition_v1' THEN 'd5b1494dc9a901a592343876f13b211c3846d15c35186bdc8c3cfc339fc81f45' END
     AND d.proowner='strata_api_route_writer'::regrole
     AND d.proconfig=ARRAY['search_path=pg_catalog','row_security=on']
     AND has_function_privilege(session_user,d.oid,'EXECUTE')=(d.proname='strata_route_image_v1'))
 AND (SELECT count(*)=2 FROM pg_class c WHERE c.oid IN ('private.strata_api_route_head_v1'::regclass,
    'private.strata_api_route_images_v1'::regclass) AND c.relowner='strata_api_route_writer'::regrole
    AND c.relrowsecurity AND NOT has_any_column_privilege(session_user,c.oid,'INSERT,UPDATE,SELECT')
    AND NOT has_table_privilege(session_user,c.oid,'TRIGGER,DELETE,TRUNCATE'))
 AND (SELECT count(*)=2 FROM (VALUES
   ('private.kalshi_account_worker_lease'::regclass,'strata_api_route_worker'),
   ('private.strata_owner_arm_attempt'::regclass,'strata_api_route_request')
  ) e(rel,name) JOIN pg_trigger t ON t.tgrelid=e.rel AND t.tgname=e.name
  WHERE t.tgenabled='O' AND t.tgtype=21 AND t.tgqual IS NULL AND t.tgnargs=0 AND t.tgattr=''::int2vector
   AND t.tgfoid='private.strata_route_transition_v1()'::regprocedure) AS trusted`;

// Only administrative routing metadata is written. Account state stays under
// the ordinary owner, worker and financial gates. Callers destroy clients on
// errors including uncertain commits. Retrying the same image is idempotent.
export async function admitRoute(client,env,phase){
 assert.ok(routingEnabled(env)&&['stage','serve'].includes(phase));
 const id=env.RAILWAY_DEPLOYMENT_ID;
 assert.match(id,uuid);
 assert.equal(env.PGAPPNAME,'strata-api:'+id);
 await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
 try{
  await client.query('SET LOCAL search_path=pg_catalog');
  await client.query("SET LOCAL lock_timeout='1s'");
  await client.query("SET LOCAL statement_timeout='5s'");
  const proof=await client.query(catalog,[env.PGAPPNAME]);
  assert.deepEqual(proof.rows,[{trusted:true}]);
  const operation=await client.query('SELECT private.strata_route_image_v1($1,$2,$3,$4,$5,$6,$7) AS mode',
   [phase,id,env.RAILWAY_ENVIRONMENT_ID,env.RAILWAY_SERVICE_ID,env.RAILWAY_GIT_COMMIT_SHA,
    env.STRATA_RUNTIME_TREE,env.STRATA_RUNTIME_DIGEST]);
  const mode=operation.rows[0]?.mode;
  assert.ok(operation.rows.length===1&&(mode==='current'||mode===(phase==='stage'?'staged':'switching')));
  // The routing row's exclusive lock covers this fresh statement through
  // commit. An earlier activation either conflicts with NOWAIT or is visible.
  if(mode==='switching')await verifyReplacementSnapshot(client,env,false);
  await client.query('COMMIT');
  return mode;
 }catch(err){
  await client.query('ROLLBACK').catch(()=>{});
  throw err;
 }
}

export async function activateRoute(pool,env){
 const client=await pool.connect();
 let failed=true;
 try{
  assert.ok(client.connection?.stream?.encrypted===true&&client.connection.stream.authorized===true);
  const mode=await admitRoute(client,env,'serve');
  failed=false;
  return mode;
 }finally{client.release(failed);}
}

// A Railway HTTP health probe is required. A bound socket alone is not
// readiness. No requests or startup callbacks run before a committed handoff.
export function routeListener(app,pool,env){
 if(!routingEnabled(env))return app;
 return {listen(port,host,done){
  let receiving=false;
  const server=createServer((req,res)=>{
   if(!receiving){res.writeHead(503,{'cache-control':'no-store',connection:'close'});res.end();return;}
   app(req,res);
  });
  server.listen(port,host,()=>{
   void activateRoute(pool,env).then(()=>{
    if(server.listening){receiving=true;done();}
   },()=>{server.close();done(new Error('railway_route_not_ready'));});
  });
  return server;
 }};
}
