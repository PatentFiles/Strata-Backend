import test from 'node:test';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import fs,{readFileSync} from 'node:fs';
import Module,{syncBuiltinESMExports} from 'node:module';
import {heldWorkerSelected,checkHeldWorker,heldSchemaInstalled} from './held-worker-preflight.mjs';
import {qualificationConfiguration,qualify} from './champion-hosted-qualification.mjs';
import {releaseEnvironment,releaseFeatures} from './railway-launch.mjs';
import {championIdleSql} from './railway-replacement-guard.mjs';

const doc=file=>readFileSync(new URL('../docs/qualification/'+file,import.meta.url),'utf8');
const heldSql=doc('held-cash-candidate/heldWorkerPreflight.sql');
const old=['direct-native','direct-run','champion-v2','champion-fresh-after-refusal'].map(n=>doc(n+'-worker-preflight.sql'));
const names=['worker_isolated','issuer_scoped','binding_guarded','worker_cannot_issue','receipt_read_only',
 'policy_gate_pinned','held_gate_pinned','held_policy_guarded','restricted_login','registry_read_only',
 'issuer_pins','registration_guards','class_refusal_access','class_refusal_guards','class_refusal_uniqueness'];
const row=Object.fromEntries(names.map(k=>[k,true]));
const result={command:'SELECT',fields:names.map(name=>({name})),rows:[row]};
const sha='b'.repeat(40),id='11111111-2222-4333-8444-555555555555',host='db.'+'a'.repeat(20)+'.supabase.co';
const build={version:'STRATA_BUILD_V1',executionAuthority:'NONE',revision:sha,tree:'c'.repeat(40),sourceSha256:'d'.repeat(64),dirty:false,provenance:'git-at-build'};
const pins=['STRATA_DIRECT_CHAMPION_IOC_V2_SHA','STRATA_DIRECT_FIRST_READ_BATCH_SHA','STRATA_NATIVE_ZERO_RECROSS_SHA',
 'STRATA_DIRECT_PRECISION_RELEASE_SHA','STRATA_DIRECT_OWNER_RUN_SHA','STRATA_LIVE_BRTI_SHA'];
const flags=releaseFeatures.filter(([pin])=>pins.includes(pin)).map(([,flag])=>flag);
const base={NODE_ENV:'production',RAILWAY_GIT_BRANCH:'main',RAILWAY_GIT_COMMIT_SHA:sha,DATABASE_URL:'postgres://'+host+'/postgres',
 STRATA_DIRECT_HELD_CASH_ENABLED:'true',STRATA_OFFLINE_ORDERS_DISABLED:'true',LIVE_EXECUTION_ENABLED:'false',
 V13_PRODUCTION_EXECUTION_ENABLED:'false',FORWARD_TEST_PRODUCTION_WORKER_ENABLED:'false'};
const champion=releaseEnvironment({...base,STRATA_EXECUTION_RUNTIME_ROLE:'CHAMPION',
 ...Object.fromEntries(flags.map(f=>[f,'true']))},build);
const legacy=env=>({...env,STRATA_DIRECT_HELD_CASH_ENABLED:undefined,STRATA_DIRECT_HELD_CASH_SHA:undefined});
const qualifier={...base,STRATA_EXECUTION_RUNTIME_ROLE:'QUALIFICATION',STRATA_CHAMPION_HOSTED_QUALIFICATION:'true',
 RAILWAY_DEPLOYMENT_ID:id,RAILWAY_SERVICE_ID:id,RAILWAY_ENVIRONMENT_ID:id,...Object.fromEntries(pins.map(p=>[p,sha]))};

test('the release selects only the exact opted-in profile, with qualification remaining orders-disabled',()=>{
 assert.equal(flags.length,6);
 assert.equal(champion.STRATA_DIRECT_HELD_CASH_SHA,sha);
 assert.equal(qualificationConfiguration({...base,STRATA_EXECUTION_RUNTIME_ROLE:'QUALIFICATION',STRATA_CHAMPION_HOSTED_QUALIFICATION:'true'},false).revision,sha);
 for(const flag of ['false','','TRUE',undefined])assert.throws(()=>releaseEnvironment({...champion,STRATA_DIRECT_HELD_CASH_ENABLED:flag},build));
 assert.throws(()=>releaseEnvironment({...champion,STRATA_DIRECT_HELD_CASH_SHA:'c'.repeat(40)},build));
 assert.throws(()=>releaseEnvironment(champion,{...build,executionAuthority:'GRANTED'}));
 assert.equal(heldWorkerSelected(legacy(champion),'CHAMPION'),false);
 assert.equal(heldWorkerSelected(champion,'CHAMPION'),true);
 assert.equal(qualificationConfiguration(qualifier).revision,sha);
 for(const pin of ['STRATA_DIRECT_HELD_CASH_SHA','RAILWAY_GIT_COMMIT_SHA',...pins]){
  for(const value of ['',sha.toUpperCase(),'e'.repeat(40),...(pin==='STRATA_DIRECT_HELD_CASH_SHA'?[]:[undefined])]){
   assert.throws(()=>heldWorkerSelected({...champion,[pin]:value},'CHAMPION'));
   if(value!==undefined||pin==='RAILWAY_GIT_COMMIT_SHA')assert.throws(()=>qualificationConfiguration({...qualifier,[pin]:value}));
  }
 }
 for(const f of flags)assert.throws(()=>heldWorkerSelected({...champion,[f]:'false'},'CHAMPION'));
 for(const role of ['WARREN','ROUTER','QUALIFICATION','COMBINED',undefined])
  assert.throws(()=>heldWorkerSelected({...champion,STRATA_EXECUTION_RUNTIME_ROLE:role},'CHAMPION'));
 for(const key of ['STRATA_CHAMPION_FRESH_AFTER_REFUSAL_ENABLED','STRATA_CHAMPION_RECROSS_READ_BATCH_ENABLED',
  'STRATA_RAILWAY_ROUTED_CUTOVER','LIVE_EXECUTION_ENABLED','V13_PRODUCTION_EXECUTION_ENABLED','FORWARD_TEST_PRODUCTION_WORKER_ENABLED'])
  assert.throws(()=>qualificationConfiguration({...qualifier,[key]:'true'}));
});

test('native and refusal probes differ only in the four installed function pins',()=>{
 const changes=[...doc('held-cash-candidate/heldRecross.fragment.sql').matchAll(/'([0-9a-f]{64})',\s*'([0-9a-f]{64})'/g)];
 assert.equal(changes.length,4);
 for(const original of [old[0],old[3]]){
  let block=original.replace(/^--.*$/gm,'').trim().slice(0,-1);
  for(const [,before,after] of changes)block=block.replace(before,after);
  assert.ok(heldSql.includes(block));
 }
 for(const profile of old)for(const [,name] of profile.matchAll(/ AS ([a-z_]+)(?:,|;|\n)/g))
  assert.ok(names.includes(name),name);
});

// PG resolves regrole and regclass literals before evaluating OR. The old
// held profile has no link or queue dependency in this catalog probe.
// Missing managed objects must leave the linked profile false. Require
// precisely the same ownership, RLS and privilege checks as the installer.
test('optional linked profile defers only managed owner and queue name lookup',()=>{
 const strict=doc('held-cash-candidate/technicalLink.check.sql').trim();
 const linked=strict.replaceAll("'postgres'::regrole","pg_catalog.to_regrole('postgres')")
  .replace("'private.strata_held_cash_request_v1'::regclass","pg_catalog.to_regclass('private.strata_held_cash_request_v1')");
 assert.equal(heldSql.split(linked).length,2);
 assert.ok(!heldSql.includes("'postgres'::regrole"));
 assert.ok(!heldSql.includes("'private.strata_held_cash_request_v1'::regclass"));
});

test('all 15 results must independently be present, unique and literally true',async()=>{
 const check=reply=>checkHeldWorker({query:async sql=>sql===heldSql?reply:{rows:[{queue_isolated:true}]}});
 assert.deepEqual(await check(result),row);
 for(const key of names)for(const value of [false,null,undefined,1,'true'])
  await assert.rejects(check({...result,rows:[{...row,[key]:value}]}));
 for(const rows of [[],[{}],[{...row,extra:true}],[row,row]])await assert.rejects(check({...result,rows}));
 await assert.rejects(check({...result,fields:[...result.fields,result.fields[0]]}));
 await assert.rejects(check([result,result]));
});

// Exercise both actual entry points with an in-memory driver and image. No
// database connection, real process configuration, listener or credential.
test('both launchers use one read-only held proof, retain legacy selection and never downgrade a failed check',async t=>{
 const read=fs.readFileSync,previousEnv=process.env,previousCode=process.exitCode;
 let image=build,installed=true,paired=true,queue=true,reply=result,queries=[],events=[],counter=0,profile=heldSql;
 const idle={visible:true,workers_idle:true,starts_idle:true,capital_idle:true,intents_idle:true,protective_idle:true,withdrawals_idle:true};
 class Client{
  connection={stream:{encrypted:true,authorized:true,getPeerCertificate:()=>({subjectaltname:'DNS:'+host})}};
  on(){} async connect(){} async end(){}
  async query(sql){
   queries.push(sql);
   if(sql.includes(' AS variants'))return {rows:[{variants:paired?2:0,expected:paired?2:0}]};
   if(sql.includes(' AS queue_isolated'))return {rows:[{queue_isolated:queue}]};
   if(sql.includes(' AS activation_lookup_index'))return {rows:[{activation_lookup_index:true}]};
   if(sql===heldSql)return reply;
   if(sql===championIdleSql)return {rows:[idle]};
   if(sql.includes(' AS installed'))return {rows:[{installed}]};
   if(sql.includes('FROM pg_roles WHERE rolname=session_user'))return {rows:[{restricted:true}]};
   if(old.includes(sql))return {command:'SELECT',rows:[sql===old[3]?
    {class_refusal_access:true,class_refusal_guards:true,class_refusal_uniqueness:true}:{legacy:true}]};
   assert.match(sql,/^(BEGIN .*READ ONLY|ROLLBACK|SET LOCAL )/);
  }
 }
 t.mock.method(Module,'createRequire',()=>name=>{assert.equal(name,'pg');return {Client}});
 t.mock.method(fs,'readFileSync',(file,...args)=>{
  if(String(file).endsWith('/build-manifest.json'))return JSON.stringify(image);
  if(String(file).endsWith('/heldWorkerPreflight.sql'))return profile;
  return read(file,...args);
 });
 for(const key of ['log','error'])t.mock.method(console,key,s=>events.push(JSON.parse(s)));
 syncBuiltinESMExports();
 const railway=async env=>{
  process.env={...env};process.exitCode=0;queries=[];events=[];
  await import('./railway-preflight.mjs?fixture='+(++counter));
  return events[0];
 };
 try{
  const enabled=await railway({...champion,STRATA_CHAMPION_FRESH_AFTER_REFUSAL_ENABLED:'true'});
  assert.equal(enabled.ok,true);assert.equal(enabled.checks.held_gate_pinned,true);
  assert.equal(queries.filter(q=>q===heldSql).length,1);assert.ok(!queries.some(q=>old.includes(q)));
  assert.ok(queries.indexOf(heldSql)<queries.indexOf('ROLLBACK')&&queries.includes(championIdleSql));
  assert.equal(queries[0],'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  paired=false;
  const oldDeployment=await railway({...legacy(champion),STRATA_CHAMPION_FRESH_AFTER_REFUSAL_ENABLED:'true'});
  assert.equal(oldDeployment.ok,true);assert.deepEqual(queries.filter(q=>old.includes(q)),old);assert.ok(!queries.includes(heldSql));
  for(const role of ['WARREN','ROUTER']){
   const peer={...legacy(champion),STRATA_EXECUTION_RUNTIME_ROLE:role};
   for(const pairedStatus of [false,true]){
    paired=pairedStatus;
    const ready=await railway(peer);
    assert.equal(ready.ok,true);
    assert.equal(queries.some(q=>q.includes(' AS activation_lookup_index')),role==='WARREN');
    assert.equal(queries.includes(heldSql),paired);
    assert.equal(queries.includes(championIdleSql),false);
    assert.equal(queries.includes(old[0]),!paired);
    assert.equal(ready.ordersSubmitted,0);
   }
   assert.equal((await railway({...champion,STRATA_EXECUTION_RUNTIME_ROLE:role})).stage,'held_worker_identity');
   assert.deepEqual(queries,[]);
  }
  assert.equal((await railway(legacy(champion))).stage,'held_worker_schema');
  paired=false;
  assert.equal((await railway(champion)).stage,'held_worker_schema');
  await assert.rejects(qualify(qualifier));
  paired=true;
  await assert.rejects(qualify(legacy(qualifier)));
  queries=[];
  const proof=await qualify(qualifier);
  assert.deepEqual(proof.reviewedSchemaChecks,row);assert.equal(proof.livePromotionAuthorized,false);
  assert.equal(queries.at(-2),heldSql);assert.equal(queries.at(-1),'ROLLBACK');
  paired=false;
  assert.equal((await qualify(legacy(qualifier))).reviewedSchemaChecks.class_refusal_access,true);
  paired=true;
  assert.equal(queries.at(-2),old[3]);
  installed=false;await assert.rejects(qualify(qualifier));installed=true;
  queue=false;
  await assert.rejects(qualify(qualifier));
  assert.equal((await railway(champion)).stage,'held_worker_readiness');
  assert.ok(!queries.includes(heldSql)&&!queries.some(q=>old.includes(q)));
  queue=true;
  reply={...result,rows:[{...row,registration_guards:false}]};
  await assert.rejects(qualify(qualifier));
  assert.equal((await railway(champion)).stage,'held_worker_readiness');
  assert.ok(!queries.some(q=>old.includes(q)||q===championIdleSql));
  reply=result;profile=heldSql+' ';
  await assert.rejects(qualify(qualifier));
  assert.equal((await railway(champion)).stage,'held_worker_readiness');
  assert.ok(!queries.some(q=>q.includes('native_profile')||old.includes(q)));
  profile=heldSql;
  image={...build,revision:'e'.repeat(40)};
  await assert.rejects(qualify(qualifier));
  assert.equal((await railway(champion)).stage,'held_worker_identity');assert.ok(!queries.includes(heldSql));
 }finally{
  process.env=previousEnv;process.exitCode=previousCode;t.mock.restoreAll();syncBuiltinESMExports();
 }
});

test('a missing signature or an overload cannot be mistaken for the paired schema',async()=>{
 const read=rows=>heldSchemaInstalled({query:async()=>({rows})});
 assert.equal(await read([{variants:2,expected:2}]),true);
 assert.equal(await read([{variants:0,expected:0}]),false);
 for(const rows of [[],[{}],[{variants:1,expected:1}],[{variants:3,expected:2}],[{variants:1,expected:0}],[{variants:2,expected:1}],[{variants:0,expected:1}],[{variants:1,expected:1},{variants:1,expected:1}]])
  await assert.rejects(read(rows));
});

test('the private issuer and worker pin the same reviewed cash queue body',()=>{
 const sql=doc('held-cash-candidate/heldCashQueue.review.sql');
 const pieces=sql.split('$cash$');
 assert.equal(pieces.length,3);
 const digest=createHash('sha256').update(pieces[1]).digest('hex');
 for(const file of ['./held-worker-preflight.mjs','../artifacts/api-server/src/direct-review/heldGatePreflight.ts']){
  const source=readFileSync(new URL(file,import.meta.url),'utf8');
  assert.ok(source.includes('private.strata_held_cash_queue_v1(uuid,jsonb,uuid,text,jsonb)'));
  assert.ok(source.includes(digest));
 }
});
