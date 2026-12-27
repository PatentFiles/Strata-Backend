import {checkReplacement} from './railway-replacement-guard.mjs';
import {heldWorkerSelected,checkHeldWorker,verifiedWorkerManifest,heldSchemaInstalled} from './held-worker-preflight.mjs';
import {checkOwnerActivationReadbackSchema} from './owner-activation-readback-preflight.mjs';
import assert from 'node:assert/strict';
import {admitRoute,routingEnabled} from './railway-api-routing.mjs';
import {ATTEMPT_MS,connectReadinessClient,sanitizedReadinessFailure} from './railway-preflight-connect.mjs';
import tls from 'node:tls';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {poolConfig} from '../lib/db/src/poolConfig.ts';
const require=createRequire(new URL('../artifacts/api-server/package.json',import.meta.url));
const {Client}=require('pg');let client,stage='database_connect';
/** Read-only infrastructure and replacement readiness. No account updates,
 * operator-managed SHA pins, owner approvals or changes to execution flags.
 * Normal runtime account/lease/risk/one-use order checks remain authoritative.
 */
try{
 const championRuntime=!['WARREN','ROUTER'].includes(process.env.STRATA_EXECUTION_RUNTIME_ROLE??'COMBINED');
 stage='held_worker_identity';
 const selected=heldWorkerSelected(process.env,'CHAMPION');
 if(selected)assert.equal(process.env.STRATA_DIRECT_HELD_CASH_SHA,process.env.RAILWAY_GIT_COMMIT_SHA);
 stage='database_connect';
 const config=poolConfig(process.env.DATABASE_URL);assert.equal(config.ssl?.rejectUnauthorized,true);
 const applicationName=routingEnabled(process.env)?process.env.PGAPPNAME:'strata_release_readiness';
 client=await connectReadinessClient(()=>{
  const next=new Client({...config,application_name:applicationName,statement_timeout:6000,connectionTimeoutMillis:ATTEMPT_MS});
  next.on('error',()=>{process.exitCode=1;});
  return next;
 });
 stage='database_tls';
 const socket=client.connection.stream;assert.equal(socket.encrypted,true);assert.equal(socket.authorized,true);
 assert.equal(tls.checkServerIdentity(config.ssl.servername,socket.getPeerCertificate()),undefined);
 stage='database_begin';
 await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');stage='runtime_role';
 const role=await client.query(`SELECT current_user=session_user AS session_matches,
  NOT rolsuper AND NOT rolcreaterole AND NOT rolcreatedb AND NOT rolbypassrls AS restricted,
  pg_has_role(session_user,'strata_api_runtime','USAGE') AS api_role,
  current_setting('row_security')='on' AS row_security
  FROM pg_roles WHERE rolname=session_user`);
 assert.equal(role.rows.length,1);assert.ok(Object.values(role.rows[0]).every(v=>v===true));
 const checks={...role.rows[0]};
 stage='held_worker_schema';
 const held=await heldSchemaInstalled(client);
 // Warren and the no-worker router see this same database. Require the
 // installed profile without activating any Champion features for them.
 if(championRuntime)assert.equal(held,selected);
 if(held){
  stage='held_worker_identity';
  verifiedWorkerManifest(process.env.RAILWAY_GIT_COMMIT_SHA);
  stage='held_worker_readiness';
  Object.assign(checks,await checkHeldWorker(client));
 }
 await client.query('ROLLBACK');
 if(process.env.STRATA_EXECUTION_RUNTIME_ROLE==='WARREN'){
  stage='owner_activation_readback_schema';
  Object.assign(checks,await checkOwnerActivationReadbackSchema(client));
 }
 if(!held){
  for(const file of ['direct-native','direct-run','champion-v2']){
   stage=file;
   if(file==='direct-native')await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
   const sql=readFileSync(new URL('../docs/qualification/'+file+'-worker-preflight.sql',import.meta.url),'utf8');
   const raw=await client.query(sql),selects=(Array.isArray(raw)?raw:[raw]).filter(r=>r.command==='SELECT');
   assert.equal(selects.length,1);assert.equal(selects[0].rows.length,1);
   assert.ok(Object.values(selects[0].rows[0]).every(v=>v===true));Object.assign(checks,selects[0].rows[0]);
   if(file==='direct-run')await client.query('ROLLBACK');
  }
  await client.query('ROLLBACK');
 }
 if(championRuntime){
 stage='class_refusal_readiness';
 for(const flag of ['STRATA_CHAMPION_FRESH_AFTER_REFUSAL_ENABLED','STRATA_CHAMPION_RECROSS_READ_BATCH_ENABLED']){
  const value=process.env[flag];
  assert.ok(value===undefined||value==='false'||value==='true');
  if(value==='true'){
   const sha=process.env.RAILWAY_GIT_COMMIT_SHA;
   assert.match(sha??'',/^[a-f0-9]{40}$/);
   for(const key of ['STRATA_DIRECT_CHAMPION_IOC_V2_SHA','STRATA_DIRECT_FIRST_READ_BATCH_SHA',
      'STRATA_NATIVE_ZERO_RECROSS_SHA','STRATA_DIRECT_PRECISION_RELEASE_SHA','STRATA_DIRECT_OWNER_RUN_SHA','STRATA_LIVE_BRTI_SHA'])
    assert.equal(process.env[key],sha);
  }
 }
 if(!held&&process.env.STRATA_CHAMPION_FRESH_AFTER_REFUSAL_ENABLED==='true'){
  await client.query('BEGIN READ ONLY');
  const {rows}=await client.query(readFileSync(new URL('../docs/qualification/champion-fresh-after-refusal-worker-preflight.sql',import.meta.url),'utf8'));
  assert.deepEqual(rows,[{class_refusal_access:true,class_refusal_guards:true,class_refusal_uniqueness:true}]);
  Object.assign(checks,rows[0]);
  await client.query('ROLLBACK');
 }
 stage='incumbent_runtime_idle';
 Object.assign(checks,await checkReplacement(client,process.env));
 }
 // Optional separate transaction stages only a route, never an activation.
 if(routingEnabled(process.env)){
  stage='candidate_routing';
  checks.route=await admitRoute(client,process.env,'stage');
 }
 console.log(JSON.stringify({event:'railway_readiness',ok:true,checks,ordersSubmitted:0,transfersSubmitted:0,financialWrites:0}));
}catch(error){console.error(JSON.stringify(sanitizedReadinessFailure(stage,error)));process.exitCode=1;}
finally{if(client)await client.end().catch(()=>{});}
