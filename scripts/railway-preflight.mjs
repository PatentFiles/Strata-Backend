import assert from 'node:assert/strict';
import tls from 'node:tls';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {poolConfig} from '../lib/db/src/poolConfig.ts';
const require=createRequire(new URL('../artifacts/api-server/package.json',import.meta.url));
const {Client}=require('pg');let client,stage='database_tls';
/** Infrastructure readiness only. No account updates, owner approvals, fleet
 * freeze, all-users-stopped condition, old SHA or maintenance-table dependency.
 * Normal runtime account/lease/risk/one-use order checks remain authoritative.
 */
try{
 const config=poolConfig(process.env.DATABASE_URL);assert.equal(config.ssl?.rejectUnauthorized,true);
 client=new Client({...config,application_name:'strata_release_readiness',statement_timeout:6000,connectionTimeoutMillis:10000});
 client.on('error',()=>{process.exitCode=1;});await client.connect();
 const socket=client.connection.stream;assert.equal(socket.encrypted,true);assert.equal(socket.authorized,true);
 assert.equal(tls.checkServerIdentity(config.ssl.servername,socket.getPeerCertificate()),undefined);
 await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');stage='runtime_role';
 const role=await client.query(`SELECT current_user=session_user AS session_matches,
  NOT rolsuper AND NOT rolcreaterole AND NOT rolcreatedb AND NOT rolbypassrls AS restricted,
  pg_has_role(session_user,'strata_api_runtime','USAGE') AS api_role,
  current_setting('row_security')='on' AS row_security
  FROM pg_roles WHERE rolname=session_user`);
 assert.equal(role.rows.length,1);assert.ok(Object.values(role.rows[0]).every(v=>v===true));
 // Reuse the existing native privilege proofs without granting privileges.
 await client.query('ROLLBACK');
 const checks={...role.rows[0]};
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
 console.log(JSON.stringify({event:'railway_readiness',ok:true,checks,ordersSubmitted:0,transfersSubmitted:0,financialWrites:0}));
}catch{console.error(JSON.stringify({event:'railway_readiness_failed',stage}));process.exitCode=1;}
finally{if(client)await client.end().catch(()=>{});}
