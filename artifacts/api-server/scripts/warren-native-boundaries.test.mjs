import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync,readdirSync} from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
const root=path.resolve('../..'),native='src/lib/warren-execution/v3/';
function files(dir){return readdirSync(dir,{withFileTypes:true}).flatMap(e=>
 e.isDirectory()?files(path.join(dir,e.name)):[path.join(dir,e.name)]);}
test('native binding has its own reviewed version/hash and cannot assert live qualification',()=>{
 const result=spawnSync(process.execPath,[path.join(root,'scripts/update-warren-native-manifest.mjs'),'--check'],{encoding:'utf8'});
 assert.equal(result.status,0,result.stderr);
 const m=JSON.parse(readFileSync(native+'manifest.json','utf8'));
 assert.equal(m.version,'1.0.0');assert.equal(m.liveActivationReady,false);
 assert.equal(m.productionComposition,'NOT_INSTALLED');assert.equal(m.recordedEvidenceQualified,false);
 assert.equal(m.nativeMoneyTables,'EXISTING_V13_ACCOUNT_INTENT_POSITION_EVENT');
});
test('the native candidate is not imported by a live worker, route, startup or selection flow',()=>{
 const forbidden=[];
 for(const f of files('src')){
  if(f.replaceAll('\\','/').startsWith(native)||!f.endsWith('.ts'))continue;
  const s=readFileSync(f,'utf8');
  if(/warren-execution\/v3|WarrenV3NativeExecution|OwnerSignedV3Transport/.test(s))forbidden.push(f);
 }
 assert.deepEqual(forbidden,[]);
 for(const f of ['../../scripts/railway-launch.mjs','../../scripts/railway-build.mjs']){
  try{assert.doesNotMatch(readFileSync(f,'utf8'),/strata_warren_v3_native_execution\.sql/);}
  catch(e){if(e.code!=='ENOENT')throw e;}
 }
});
test('schema has no funding, strategy-selection, credential, policy or lease mutations',()=>{
 const s=readFileSync(path.join(root,'sql/strata_warren_v3_native_execution.sql'),'utf8');
 assert.doesNotMatch(s,/\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+(?:public\.|private\.)?(?:v13_production_account|strata_owner_bot_selection|kalshi_account_worker_lease|v13_live_money_policy)\b/i);
 assert.match(s,/warren_v3_source_id IS NULL AND/);
 assert.match(s,/No runtime-role grants/);
 assert.doesNotMatch(s,/GRANT\s+.*TO\s+(?:anon|authenticated|service_role|strata_api_runtime)/i);
});
test('the original value-core manifest and no-live status remain unchanged',()=>{
 const result=spawnSync(process.execPath,[path.join(root,'scripts/update-warren-independent-manifest.mjs'),'--check'],{encoding:'utf8'});
 assert.equal(result.status,0,result.stderr);
 const s=readFileSync('src/lib/warren-value/v3/runtimeStatus.ts','utf8');
 assert.match(s,/liveActivationReady:false/);assert.match(s,/NOT_BOUND_FOR_V3/);
});
