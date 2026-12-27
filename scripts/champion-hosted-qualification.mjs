import assert from 'node:assert/strict';import tls from 'node:tls';import {createServer} from 'node:http';
import {createRequire} from 'node:module';import {readFileSync} from 'node:fs';import {fileURLToPath} from 'node:url';import {resolve} from 'node:path';
import {poolConfig} from '../lib/db/src/poolConfig.ts';
import {championIdleSql} from './railway-replacement-guard.mjs';
import {heldWorkerSelected,checkHeldWorker,verifiedWorkerManifest,heldSchemaInstalled} from './held-worker-preflight.mjs';
const root=resolve(fileURLToPath(new URL('..',import.meta.url)));
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
/** No application or signer imports, no owner token, no mutation endpoint. */
export function qualificationConfiguration(env,requireProviderIds=true){
 assert.equal(env.NODE_ENV,'production');assert.equal(env.STRATA_CHAMPION_HOSTED_QUALIFICATION,'true');
 assert.equal(env.STRATA_EXECUTION_RUNTIME_ROLE,'QUALIFICATION');assert.equal(env.STRATA_OFFLINE_ORDERS_DISABLED,'true');
 heldWorkerSelected(env,'QUALIFICATION');
 for(const k of ['LIVE_EXECUTION_ENABLED','V13_PRODUCTION_EXECUTION_ENABLED','FORWARD_TEST_PRODUCTION_WORKER_ENABLED'])assert.equal(env[k],'false');
 for(const k of ['STRATA_RAILWAY_ROUTED_CUTOVER','STRATA_CHAMPION_RECROSS_READ_BATCH_ENABLED','STRATA_CHAMPION_FRESH_AFTER_REFUSAL_ENABLED'])assert.notEqual(env[k],'true');
 assert.ok(!Object.keys(env).some(k=>/^(?:KALSHI_.*(?:PRIVATE_KEY|API_KEY_ID)|SUPABASE_SERVICE_ROLE_KEY)$/.test(k)&&env[k]));
 assert.match(env.RAILWAY_GIT_COMMIT_SHA??'',/^[a-f0-9]{40}$/);assert.ok(typeof env.RAILWAY_GIT_BRANCH==='string'&&env.RAILWAY_GIT_BRANCH.length>0);
 if(requireProviderIds)for(const k of ['RAILWAY_DEPLOYMENT_ID','RAILWAY_SERVICE_ID','RAILWAY_ENVIRONMENT_ID'])assert.match(env[k]??'',uuid);
 const u=new URL(env.DATABASE_URL);assert.match(u.hostname,/^db\.[a-z0-9]{20}\.supabase\.co$/);assert.ok(!u.port||u.port==='5432');
 for(const k of ['host','hostaddr','options','application_name','fallback_application_name','service'])assert.ok(!u.searchParams.has(k));
 return {revision:env.RAILWAY_GIT_COMMIT_SHA,branch:env.RAILWAY_GIT_BRANCH,deployment:env.RAILWAY_DEPLOYMENT_ID,service:env.RAILWAY_SERVICE_ID,environment:env.RAILWAY_ENVIRONMENT_ID};
}
export function qualificationHttp(proof){return (req,res)=>{
 res.setHeader('Cache-Control','no-store');res.setHeader('Content-Type','application/json');
 if(req.method!=='GET'){res.writeHead(405);res.end(JSON.stringify({error:'orders_disabled_no_mutations'}));return;}
 if(req.url!=='/api/healthz'&&req.url!=='/qualification'){res.writeHead(404);res.end(JSON.stringify({error:'qualification_only'}));return;}
 res.writeHead(200);res.end(JSON.stringify(proof));
};}
export async function qualify(env){
 const identity=qualificationConfiguration(env),manifest=verifiedWorkerManifest(identity.revision);
 const held=env.STRATA_DIRECT_HELD_CASH_ENABLED==='true';
 const {Client}=createRequire(new URL('../artifacts/api-server/package.json',import.meta.url))('pg');
 const config=poolConfig(env.DATABASE_URL,env);
 const c=new Client({...config,application_name:'strata_champion_qualification',options:'-c default_transaction_read_only=on',statement_timeout:7000,connectionTimeoutMillis:10000});
 try{
  await c.connect();const sock=c.connection.stream;
  assert.equal(sock.encrypted,true);assert.equal(sock.authorized,true);assert.equal(tls.checkServerIdentity(config.ssl.servername,sock.getPeerCertificate()),undefined);
  await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  const role=await c.query(`SELECT current_user=session_user AND rolcanlogin AND pg_has_role(session_user,'strata_api_runtime','USAGE') AS restricted_login,
   NOT rolsuper AND NOT rolcreaterole AND NOT rolcreatedb AND NOT rolbypassrls AND NOT rolreplication AS restricted,
   current_setting('row_security')='on' AND current_setting('transaction_read_only')='on' AS read_only_rls
   FROM pg_roles WHERE rolname=session_user`);
  assert.equal(role.rows.length,1);assert.ok(Object.values(role.rows[0]).every(v=>v===true));
  const fleet=await c.query(championIdleSql,[env.STRATA_ECONOMIC_EXIT_FINALITY_ENABLED==='true']);assert.equal(fleet.rows.length,1);assert.equal(fleet.rows[0].visible,true);
  const installed=await c.query("SELECT to_regclass('private.strata_champion_price_refusal') IS NOT NULL AS installed");
  let schema=null;
  assert.equal(await heldSchemaInstalled(c),held);
  if(held){
   assert.deepEqual(installed.rows,[{installed:true}]);
   schema=await checkHeldWorker(c);
  }else if(installed.rows[0].installed){const r=await c.query(readFileSync(resolve(root,'docs/qualification/champion-fresh-after-refusal-worker-preflight.sql'),'utf8'));schema=r.rows[0];assert.ok(schema&&Object.values(schema).every(v=>v===true));}
  await c.query('ROLLBACK');
  return {version:'CHAMPION_HOSTED_QUALIFICATION_V1',ok:true,identity,tree:manifest.tree,sourceDigest:manifest.sourceSha256,
   checks:{...role.rows[0],directHostNoPooler:true,databaseTlsAuthorized:true,databaseHostnameVerified:true},championStoppedReadback:fleet.rows[0],
   reviewedSchemaInstalled:installed.rows[0].installed,reviewedSchemaChecks:schema,
   localPromotionConditionsSatisfied:installed.rows[0].installed&&Object.values(fleet.rows[0]).every(v=>v===true),
   signedExchangeFlatnessVerified:false,livePromotionAuthorized:false,ordersSubmitted:0,financialWrites:0};
 }finally{await c.end().catch(()=>{});}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 try{const mode=process.argv[2];assert.ok(['check','serve'].includes(mode)&&process.argv.length===3);
  const proof=await qualify(process.env);console.log(JSON.stringify({event:'champion_hosted_qualification',mode,...proof}));
  if(mode==='serve'){const port=Number(process.env.PORT);assert.ok(Number.isInteger(port)&&port>0&&port<65536);
   const server=createServer(qualificationHttp(proof));server.listen(port,'0.0.0.0');process.once('SIGTERM',()=>server.close());process.once('SIGINT',()=>server.close());}
 }catch(e){console.error(JSON.stringify({event:'champion_hosted_qualification_failed',errorType:e instanceof Error?e.name:'UnknownError'}));process.exitCode=1;}
}
