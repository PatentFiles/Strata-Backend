import {privateOriginalSavePort} from "../../../../artifacts/api-server/src/direct-review/privateOriginalSavePort";
import { savedStakePostgresPort } from "../../../../artifacts/api-server/src/direct-review/savedStakePostgresPort";
// REVIEW FIXTURE ONLY. No service installation, active permission, venue or trade code.
import {privateSavedStakeAction} from "../../../../artifacts/api-server/src/direct-review/privateSavedStakeAction";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { createConnection } from "node:net";
import { Client, Pool } from "pg";
import { generateKeyPair, SignJWT } from "jose";
import { V13_CHAMPION_PARAMETER_SET,V13_CHAMPION_PARAMETER_HASH,V13_ENTRY_POLICY_VERSION } from "@workspace/v13-strategy";
import { amendOwnedStakePolicy,OWNER_STAKE_POLICY_CONFIRM } from "../../../../artifacts/api-server/src/lib/strata/ownerStakePolicyAmendment";
import { approvedFromRow } from "../../../../artifacts/api-server/src/lib/strata/approvedPolicyRow";
import { computeV13LiveMoneyPolicyHash } from "../../../../artifacts/api-server/src/lib/v13LiveMoneyRisk";
import { verifySupabaseAccessToken,createStrataAccess } from "../../../../artifacts/api-server/src/lib/strata/supabaseAuth";
const owner="11111111-1111-4111-8111-111111111111", account="strata-account-"+"1".repeat(24);
const session="55555555-5555-4555-8555-555555555555", other="44444444-4444-4444-8444-444444444444";
const sha="a".repeat(40), tree="b".repeat(40), backend="c".repeat(64);
const preset="strata-cash-all-in-allocation-100pct-v1", origin="https://synthetic.invalid";
const docs='docs/operations/flex-issuer-candidate';
const host=process.argv[2];
const cases:string[]=[];
const pass=(name:string)=>cases.push(name);
const all:Client[]=[];
async function isolated(user:string) {
 const c=new Client({user,host,database:"postgres",port:5432,connectionTimeoutMillis:3000});
 await c.connect(); all.push(c);
 const auth=(await c.query(`SELECT session_user=current_user AND current_user=$1 AND
   current_database()='postgres' AND inet_client_addr() IS NULL AND inet_server_addr() IS NULL AND
   $2::text IS NOT NULL AND
   current_setting('server_version_num')::int/10000=17 AND current_setting('session_replication_role')='origin' ok`,[user,host])).rows;
 assert.deepEqual(auth,[{ok:true}]);
 if(user==='fixture_setup')assert.deepEqual((await c.query("SELECT current_setting('listen_addresses')='' AND current_setting('unix_socket_directories')=$1 ok",[host])).rows,[{ok:true}]);
 return c;
}
async function main(){
 assert.match(host,/^\/private\/tmp\/flex611\.[A-Za-z0-9]{8}$/);
 assert.equal(process.env.NODE_ENV,'test');
 assert.equal(process.env.LIVE_EXECUTION_ENABLED,'false');
 assert.equal(process.env.STRATA_OFFLINE_ORDERS_DISABLED,'true');
 assert.equal(process.env.V13_PRODUCTION_EXECUTION_ENABLED,'false');
 assert.equal(process.env.DATABASE_URL,undefined);
 for(const addr of ['127.0.0.1','::1']) {
  const code=await new Promise(resolve=>{
   const s=createConnection({host:addr,port:5432});
   s.once('error',(err:any)=>resolve(err.code));s.once('connect',()=>{s.destroy();resolve('forbidden')});
  });
  assert.equal(code,'EPERM'); pass('tcp_denied_'+(addr==='::1'?'v6':'v4'));
 }
 const setup=await isolated('fixture_setup');
 const raw=async (file:string)=>setup.query(readFileSync(docs+'/'+file,'utf8'));
 await raw('pg17/saved-terms-fixture.sql');
 await raw('saved-terms-evidence.review.sql');
 await raw('pg17/restricted-save.fixture.sql');
 await raw('saved-terms-reader.review.sql');
 const closed=(await setup.query(`SELECT
   NOT has_function_privilege('fixture_direct','strata_saved_terms_review.review(uuid,text,bigint,text,bigint,uuid,text,text,text,jsonb,text)','EXECUTE')
   AND NOT has_function_privilege('fixture_api','strata_saved_terms_review.review(uuid,text,bigint,text,bigint,uuid,text,text,text,jsonb,text)','EXECUTE')
   AND NOT has_schema_privilege('fixture_api','strata_saved_terms_review','USAGE')
   AND NOT has_schema_privilege('fixture_direct','strata_saved_terms_review','USAGE')
   AND NOT EXISTS (SELECT FROM pg_roles WHERE rolname IN ('strata_saved_terms_reader_v1','strata_saved_terms_sealer_v1'))
   AND NOT EXISTS (SELECT FROM pg_policy WHERE polrelid='strata_saved_terms_review.attested'::regclass)
   AND (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid='strata_saved_terms_review.attested'::regclass)
   AS ok`)).rows;
 assert.deepEqual(closed,[{ok:true}]);pass('default_denied_no_roles_or_grants');
 await raw('pg17/saved-reader.fixture.sql');
 await raw('saved-terms-capture.review.sql');
 assert.equal((await setup.query("SELECT NOT has_schema_privilege('fixture_api','strata_saved_terms_capture','USAGE') AND NOT EXISTS(SELECT FROM pg_roles WHERE rolname IN ('strata_saved_terms_submit_v1','strata_saved_terms_writer_v1')) ok")).rows[0].ok,true);
 pass('capture_closed_by_default');
 await raw('pg17/saved-capture.fixture.sql');
 const inspector=await isolated('strata_saved_terms_reader_v1');
 for(const table of ['private.strata_owner_saved_terms_v1','private.strata_direct_review_custody_v1',
    'public.strata_configured_stake','strata_saved_terms_review.attested']){
   await assert.rejects(()=>inspector.query('SELECT * FROM '+table),(e:any)=>e.code==='42501');
 }
 await assert.rejects(()=>inspector.query('INSERT INTO strata_saved_terms_review.attested DEFAULT VALUES'),
   (e:any)=>e.code==='42501');
 pass('restricted_login_has_only_gate');
 const call='SELECT strata_saved_terms_review.review(NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL)';
 const disallowed=await isolated('fixture_api');
 await assert.rejects(()=>disallowed.query(call),(e:any)=>e.code==='42501');
 pass('api_cannot_call_gate');
 const seed=async()=>{
  const p={id:'initial',execution_account_id:account,version:1,state:'APPROVED',strategy_version:'V1.3',
    strategy_parameter_set_id:V13_CHAMPION_PARAMETER_SET.id,strategy_parameter_hash:V13_CHAMPION_PARAMETER_HASH,
    entry_policy_version:V13_ENTRY_POLICY_VERSION,champion_selection_review_id:'synthetic',
    champion_selection_evidence_hash:'b'.repeat(64),champion_selected_by:owner,champion_selected_at:'2026-01-01T00:00:00Z',
    capital_limit_cents:4500,max_entry_stake_cents:1500,max_entry_all_in_cents:1500,max_open_positions:1,
    max_daily_loss_cents:4500,max_total_loss_cents:4500,max_quote_age_ms:1000,max_fee_evidence_age_ms:1000,
    fee_policy_version:'standing-fee-v1',fee_source_url:'https://synthetic.invalid/schedule',
    fee_formula_version:'standard-quadratic-0.07-v1',require_full_depth:true,entry_time_in_force:'IOC',
    entry_limit_source:'SIGNAL_REFERENCE_OFFER',created_by:owner,approved_by:owner,approved_at:'2026-01-01T00:00:00Z'};
  const old=approvedFromRow(p); assert(old);
  const record={...p,policy_hash:computeV13LiveMoneyPolicyHash(old)};
  await setup.query('INSERT INTO public.v13_live_money_policy('+Object.keys(record).join(',')+') VALUES ('+
    Object.keys(record).map((_,i)=>'$'+(i+1)).join(',')+')',Object.values(record));
 };
 await seed();
 const service=(await setup.query('SELECT id,service_binding FROM private.strata_direct_review_custody_v1')).rows[0]!;
 const api=await isolated("fixture_api");
 const keys=await generateKeyPair('ES256'); const expires=Math.floor(Date.now()/1000)+120;
 process.env.SUPABASE_URL=origin;
 process.env.RAILWAY_GIT_COMMIT_SHA=sha;
 process.env.STRATA_OWNER_SAVED_TERMS_SHA=sha;
 // Exercise the handler chain in process. Only the HTTP request and response
 // objects are simulated. JOSE, the transaction, both DB roles and ACLs are real.
 let syntheticResponse:EventEmitter|undefined;
 const privateRequest=async(port:Parameters<typeof privateSavedStakeAction>[2],body:unknown,
     fault:'other'|'low'|'origin'|'proxy'|'twice'|'unbound'|'external'|'none'='none')=>{
   const token=await new SignJWT({role:'authenticated',aal:fault==='low'?'aal1':'aal2',
       session_id:fault==='other'?other:fault==='unbound'?undefined:session})
     .setProtectedHeader({alg:'ES256'}).setSubject(owner).setIssuer(origin+'/auth/v1')
     .setAudience('authenticated').setExpirationTime(expires).sign(keys.privateKey);
   const headers:Record<string,string>={authorization:'Bearer '+token,host:'127.0.0.1:18482',
       origin:fault==='origin'?'https://synthetic.invalid':'http://127.0.0.1:18482'};
   if(fault==='proxy')headers.forwarded='for=unknown';
   const get=(k:string)=>headers[k.toLowerCase()];
   const req={method:'POST',originalUrl:'/rounding/direct/owner/saved-terms/'+port.action,
     headersDistinct:{authorization:fault==='twice'?[token,token]:[token],host:[headers.host],origin:[headers.origin]},
     socket:{destroyed:false,remoteAddress:fault==='external'?'192.0.2.1':'127.0.0.1'},aborted:false,
     body,header:get,get,is:(m:string)=>m==='application/json'};
   let status=200, reply:any;
   const res=Object.assign(new EventEmitter(),{locals:{},set(){return this},
     status(n:number){status=n;return this},json(x:any){assert.equal(reply,undefined);reply=x}});
   syntheticResponse=res;
   const handlers=privateSavedStakeAction({custodyId:service.id,binding:service.service_binding,tree,backendDigest:backend},
     async()=>keys.publicKey,port);
   const run=async(i:number):Promise<void>=>{
     let next:Promise<void>|undefined;
     await handlers[i]!(req as any,res as any,()=>{next=run(i+1)});
     if(next)await next;
   };
   try{await run(0);assert(reply);return {status,reply}}finally{res.emit('close')}
 };
 const saveBody={accountId:account,expectedRevision:1,cents:2503,confirmation:OWNER_STAKE_POLICY_CONFIRM,
   presetId:preset,presetRevision:1,capitalBudgetCents:2503};
 let ownerWrites=0;
 const savePort:Extract<Parameters<typeof privateSavedStakeAction>[2],{action:'save'}>={
   action:'save',save:async(subject,input)=>{
     ownerWrites++;
     return amendOwnedStakePolicy({connect:async()=>({query:(q,args)=>api.query(q,args),release(){}})},
       subject,input.accountId,input.cents,input.expectedRevision,input.confirmation,
       {presetId:input.presetId,presetRevision:input.presetRevision,capitalBudgetCents:input.capitalBudgetCents});
   }
 };

 const scope={custodyId:service.id,binding:service.service_binding,tree,backendDigest:backend};
 // Separate fresh cluster. This is a negative test using the real V2 policy
 // and HOLD guards with a synthetic durable standing predecessor. No owner
 // permission, signed decision or live account is inserted.
 if(process.argv[3]==='held'){
   const pdf=readFileSync('attached_assets/0_kalshi-fee-schedule_1790474920034.pdf');
   const durable=await import('../../../../artifacts/api-server/src/lib/strata/historicalOwnerFeeBaseline');
   const {createHash}=await import('node:crypto');
   assert.equal(createHash('sha256').update(pdf).digest('hex'),durable.HISTORICAL_BASELINE_SHA256);
   const model='92222222-2222-4222-8222-222222222222';
   const policy='class-v2-'+sha+'-'+'e'.repeat(64);
   const previous=await setup.query("SELECT * FROM public.v13_live_money_policy WHERE id='initial'");
   const held={...previous.rows[0],id:policy,version:2,supersedes_policy_id:'previous',
     fee_policy_version:durable.HISTORICAL_FEE_VERSION,
     fee_source_url:'strata-durable-owner-fee://'+model,
     entry_limit_source:'DIRECT_CHAMPION_IOC_V2:SCOUT=520000:CONFIRM=530000:NATIVE_ZERO=1'};
   const mapped=approvedFromRow(held);assert(mapped);
   const hash=computeV13LiveMoneyPolicyHash(mapped);
   await setup.query("UPDATE public.v13_live_money_policy SET id=$1,version=2,supersedes_policy_id=$2,fee_policy_version=$3,fee_source_url=$4,entry_limit_source=$5,policy_hash=$6",
     [policy,'previous',held.fee_policy_version,held.fee_source_url,held.entry_limit_source,hash]);
   await setup.query("UPDATE public.v13_production_account SET policy_id=$1,execution_enabled=true,fee_artifact_digest=$2,owner_held_policy=$3",
     [policy,durable.HISTORICAL_BASELINE_SHA256,JSON.stringify({name:'HOLD_TO_SETTLEMENT_V1',ownerId:owner,accountId:account,policyId:policy,policyHash:hash})]);
   await setup.query(`CREATE ROLE service_role NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE anon NOLOGIN;
     CREATE ROLE strata_direct_review_service NOLOGIN; CREATE ROLE strata_api_runtime NOLOGIN;
     CREATE TABLE private.strata_durable_owner_fee_model(model_id uuid,owner_user_id uuid,execution_account_id text,
      release_commit_sha text,approved_policy_hash text,source_capture_id bigint,official_source_digest text,
      source_kind text,historical_baseline_id text,policy_version text,formula_version text,
      effective_date date,confirmation text,genuine_source_verified boolean);
     CREATE TABLE private.strata_durable_owner_fee_state(model_id uuid,entry_revoked boolean,known_publication_change boolean);
     CREATE TABLE private.strata_durable_historical_baseline(baseline_id text,original_bytes bytea,
      content_sha256 text,effective_date date,formula_version text);
     ALTER TABLE public.v13_live_money_policy ADD CONSTRAINT v13_live_money_policy_entry_mode_check CHECK(entry_time_in_force='IOC');
     GRANT SELECT, UPDATE(baseline_id) ON private.strata_durable_historical_baseline TO strata_saved_terms_submit_v1;
     GRANT SELECT, UPDATE(model_id) ON private.strata_durable_owner_fee_model,private.strata_durable_owner_fee_state TO strata_saved_terms_submit_v1;`);
   await setup.query("INSERT INTO private.strata_durable_owner_fee_state VALUES($1,false,false)",[model]);
   await setup.query("INSERT INTO private.strata_durable_historical_baseline VALUES($1,$2,$3,'2026-07-07',$4)",
     [durable.HISTORICAL_BASELINE_ID,pdf,durable.HISTORICAL_BASELINE_SHA256,held.fee_formula_version]);
   await setup.query("INSERT INTO private.strata_durable_owner_fee_model VALUES($1,$2,$3,$4,$5,NULL,$6,$7,$8,$9,$10,'2026-07-07',$11,false)",
     [model,owner,account,sha,hash,durable.HISTORICAL_BASELINE_SHA256,durable.HISTORICAL_SOURCE_KIND,
      durable.HISTORICAL_BASELINE_ID,held.fee_policy_version,held.fee_formula_version,durable.HISTORICAL_MODEL_CONFIRM]);
   const ddl=readFileSync('docs/qualification/champion-v2-install.sql','utf8');
   const from=ddl.indexOf('CREATE TABLE private.strata_class_review_v2 (');
   const to=ddl.indexOf('CREATE ROLE strata_champion_policy_writer NOLOGIN');
   assert(from>0&&to>from);
   await setup.query(ddl.slice(from,to));
   await setup.query('GRANT SELECT ON private.strata_class_review_v2 TO strata_saved_terms_submit_v1');
   await setup.query(`INSERT INTO strata_saved_terms_capture.release_witness
     SELECT id,service_binding->>'issuerRevision',repeat('b',40),repeat('c',64),service_binding,valid_until
     FROM private.strata_direct_review_custody_v1`);
   process.env.STRATA_DURABLE_HISTORICAL_BASELINE_ENABLED='true';
   delete process.env.STRATA_OWNER_SAVED_TERMS_SHA;
   const writer=await isolated('strata_saved_terms_submit_v1');
   let reason='', reachedInsert=false, reachedCapture=false;
   const port=privateOriginalSavePort(scope,{connect:async()=>({
     query:async(q,args)=>{
       reachedInsert ||=q.startsWith('INSERT INTO public.v13_live_money_policy');
       reachedCapture ||=q.startsWith('SELECT strata_saved_terms_capture.capture');
       try{return await writer.query(q,args);}
       catch(e:any){reason=e.message;throw e;}
     },release(){}
   })});
   const state=async()=>JSON.stringify((await setup.query(`SELECT to_jsonb(a) actor,to_jsonb(s) stake,to_jsonb(p) policy,
     (SELECT jsonb_agg(t) FROM private.strata_owner_sha_approvals t) approvals,
     (SELECT jsonb_agg(m) FROM private.strata_durable_owner_fee_model m) fees,
     (SELECT count(*) FROM public.v13_production_observation) records,
     (SELECT count(*) FROM private.strata_owner_saved_terms_v1) facts,
     (SELECT count(*) FROM public.v13_production_intent) intents
     FROM public.v13_production_account a JOIN public.v13_live_money_policy p ON p.id=a.policy_id
     JOIN public.strata_configured_stake s ON s.execution_account_id=a.id`)).rows);
   const before=await state();
   const refusal=await privateRequest(port,saveBody);
   assert.equal(refusal.status,503);
   assert(reachedInsert && !reachedCapture);
   assert.equal(reason,'new_owner_policy_required');
   pass('durable_v2_policy_requires_distinct_review');
   assert.equal(await state(),before); pass('held_owner_and_approvals_unchanged');
   await assert.rejects(()=>writer.query("UPDATE public.v13_production_account SET policy_id='not-a-policy'"),/owner_held_policy_immutable/);
   assert.equal(await state(),before); pass('v2_hold_retarget_denied');
   console.log(JSON.stringify({cases,passed:cases.length,held:true,reason,pg:(await setup.query("SHOW server_version")).rows[0].server_version,
       originalSaveFacts:0,authority:false,orders:0}));
   return;
 }
 const createPool=(user:string)=>new Pool({user,host,database:"postgres",port:5432,max:1,connectionTimeoutMillis:3000});
 const db=createPool('strata_saved_terms_reader_v1'), wrong=createPool('fixture_api');
 try {
  assert.throws(()=>savedStakePostgresPort(wrong,scope,'preview'));pass('refuse_api_session');
  const prior=process.env.STRATA_OFFLINE_ORDERS_DISABLED;
  process.env.STRATA_OFFLINE_ORDERS_DISABLED='false';
  assert.throws(()=>savedStakePostgresPort(db,scope,'preview'));pass('missing_managed_contract_closed');
  process.env.STRATA_OFFLINE_ORDERS_DISABLED=prior;
  const port=(action:'preview'|'confirm')=>savedStakePostgresPort(db,scope,action);
  const preview={action:'preview',issuer:port('preview')} as const;
  const confirm={action:'confirm',issuer:port('confirm')} as const;
  const req={accountId:account,revision:2};
  const expectStatus=async(request:ReturnType<typeof privateRequest>,code:number,name:string)=>{
    const {status,reply}=await request;
    assert.equal(status,code,name);
    assert.equal(reply.tradingAuthorized,false);
    assert.equal(reply.releaseAuthorized,false);
    assert.equal(reply.executionAuthority,'NONE');
    pass(name);
    return reply;
  };
  await expectStatus(privateRequest(preview,req),403,'no_original_save');
  // A real amendment and matching audit without the original capture cannot be
  // recovered with a login, a matching amount, or a fresh preview request.
  delete process.env.STRATA_OWNER_SAVED_TERMS_SHA;
  const legacy=await expectStatus(privateRequest(savePort,{...saveBody,cents:2001,capitalBudgetCents:2001}),
    200,'uncaptured_amendment');
  assert.equal(legacy.revision,2);
  assert.deepEqual((await setup.query(`SELECT (SELECT count(*) FROM private.strata_owner_saved_terms_v1)=0
    AND EXISTS(SELECT FROM public.strata_configured_stake WHERE revision=2 AND configured_stake_cents=2001)
    AND EXISTS(SELECT FROM public.v13_production_observation WHERE kind='OWNER_STAKE_RELEASE_INVALIDATED'
     AND payload->'stakeCents'='2001'::jsonb) AS ok`)).rows,[{ok:true}]);
  await expectStatus(privateRequest(preview,req),403,'existing_amount_plus_audit_is_not_proof');
  // Check original SAVE before a detached inspection, with no fallback and
  // no bearer/session proof accepted from the request body.
  const writer=await isolated('strata_saved_terms_submit_v1');
  const inputs={...saveBody,expectedRevision:2};
  let fault='', calls=0, txSeen='';
  const connection=(client:Client)=>({connect:async()=>({query:async(q:string,args?:unknown[])=>{
   if(q.startsWith('BEGIN'))txSeen='';
   if(q.startsWith('SELECT strata_saved_terms_capture.capture')){
    calls++;
    if(fault==='revision')args![3]=4;
   }
   const result=await client.query(q,args);
   if(q.startsWith('SELECT strata_saved_terms_capture.capture')){
     if(fault==='close')syntheticResponse!.emit('close');
     if(fault==='release')process.env.RAILWAY_GIT_COMMIT_SHA='9'.repeat(40);
     if(fault==='bad_reply')result.rows[0].proof.execution_authority=true;
   }
   if(q.startsWith('SELECT pg_backend_pid()')){
     if(txSeen && fault==='tx')result.rows[0].xid='0';
     txSeen=result.rows[0]?.xid;
   }
   return result;
  },release(){}})});
  const dedicated=privateOriginalSavePort(scope,connection(writer));
  const original=async()=>JSON.stringify((await setup.query(`SELECT to_jsonb(a) actor,to_jsonb(s) stake,
    (SELECT jsonb_agg(p ORDER BY p.id) FROM public.v13_live_money_policy p) policies,
    (SELECT jsonb_agg(v ORDER BY v.id) FROM public.v13_production_observation v) observations,
    (SELECT jsonb_agg(c ORDER BY c.approval_id) FROM private.strata_owner_sha_approvals c) prior,
    (SELECT count(*)::int FROM private.strata_owner_saved_terms_v1) saves
   FROM public.v13_production_account a JOIN public.strata_configured_stake s ON s.execution_account_id=a.id`)).rows);
  const reject=async(label:string,port=dedicated,body=inputs)=>{
    const before=await original();
    await expectStatus(privateRequest(port,body),503,label);
    assert.equal(await original(),before,label+' transaction changed');
  };
  for(const table of ['private.strata_owner_saved_terms_v1','strata_saved_terms_capture.release_witness',
    'private.strata_direct_review_custody_v1','private.kalshi_connection_credentials']){
    await assert.rejects(()=>writer.query('SELECT * FROM '+table),(e:any)=>e.code==='42501');
  }
  pass('writer_login_no_evidence_or_credentials');
  assert.throws(()=>privateOriginalSavePort({...scope,tree:'9'.repeat(40)},connection(writer)));pass('tree_pin');
  assert.notEqual(scope.backendDigest,scope.binding.issuerSourceDigest);
  assert.throws(()=>privateOriginalSavePort({...scope,backendDigest:scope.binding.issuerSourceDigest},connection(writer)));
  pass('private_owner_digest_cannot_stand_in_for_api_build');
  assert.throws(()=>privateOriginalSavePort({...scope,binding:{...scope.binding,issuerSourceDigest:backend}},connection(writer)));
  pass('api_digest_cannot_stand_in_for_private_owner_build');
  await reject('missing_release_witness');
  await setup.query(`INSERT INTO strata_saved_terms_capture.release_witness
    SELECT id,service_binding->>'issuerRevision',repeat('b',40),repeat('c',64),service_binding,valid_until
    FROM private.strata_direct_review_custody_v1`);
  await reject('mismatched_issuer_digest',privateOriginalSavePort(
   {...scope,binding:{...scope.binding,issuerSourceDigest:'9'.repeat(64)}},connection(writer)));
  await reject('ordinary_api_cannot_stage', privateOriginalSavePort(scope,connection(api)));
  await reject('reader_cannot_stage',privateOriginalSavePort(scope,connection(inspector)));
  await reject('stale_revision',dedicated,{...inputs,expectedRevision:1});
  for(const name of ['close','release','revision','tx','bad_reply']){
    fault=name;
    try{await reject('capture_rollback_'+name);}
    finally{fault='';process.env.RAILWAY_GIT_COMMIT_SHA=sha;}
  }
  assert.equal((await privateRequest(dedicated,inputs,'low')).status,401);pass('aal1_rejected');
  await expectStatus(privateRequest(dedicated,inputs,'unbound'),403,'unbound_rejected');
  for(const [change,restore,label] of [
    ["UPDATE private.kalshi_connection_credentials SET revoked_at=clock_timestamp() WHERE role='verification'","UPDATE private.kalshi_connection_credentials SET revoked_at=NULL",'revoked_second_key'],
    ["UPDATE private.strata_direct_review_custody_v1 SET revoked_at=clock_timestamp()","UPDATE private.strata_direct_review_custody_v1 SET revoked_at=NULL",'revoked_slot'],
    ["INSERT INTO private.strata_owner_arm_attempt VALUES('strata-account-'||repeat('1',24),7,'READY')","DELETE FROM private.strata_owner_arm_attempt",'active_ready'],
    ["ALTER FUNCTION strata_saved_terms_capture.capture RENAME TO missing_capture","ALTER FUNCTION strata_saved_terms_capture.missing_capture RENAME TO capture",'absent_capture_gate'],
    ["UPDATE public.v13_production_account SET execution_enabled=true","UPDATE public.v13_production_account SET execution_enabled=false",'saved_enabled_not_eligible'],
    ["UPDATE public.v13_production_account SET kill_switch=true","UPDATE public.v13_production_account SET kill_switch=false",'saved_kill_not_eligible'],
    ["ALTER ROLE strata_saved_terms_submit_v1 INHERIT","ALTER ROLE strata_saved_terms_submit_v1 NOINHERIT",'submitter_inherited'],
    ["GRANT SELECT ON private.strata_owner_saved_terms_v1 TO strata_saved_terms_submit_v1","REVOKE SELECT ON private.strata_owner_saved_terms_v1 FROM strata_saved_terms_submit_v1",'submitter_acl_drift']
  ]){
    await setup.query(change);
    try{await reject(label);}finally{await setup.query(restore);}
  }
  const saved=await expectStatus(privateRequest(dedicated,inputs),200,'original_save');
  req.revision=3;
  assert.equal(saved.revision,3);assert.equal(ownerWrites,1);
  assert(calls>=6);
  await reject('save_replay',dedicated,{...inputs,expectedRevision:3});
  const facts=await expectStatus(privateRequest(preview,req),200,'phase_bound_preview');
  assert.equal(facts.cents,2503);assert.equal(facts.reviewRecorded,false);
  const check={...req,cents:2503,previewDigest:facts.previewDigest,confirmation:'VERIFY_SAVED_TERMS_ONLY_V1'};
  await expectStatus(privateRequest({action:'confirm',issuer:preview.issuer},check),403,'refuse_wrong_phase');
  await expectStatus(privateRequest(confirm,check,'other'),403,'refuse_other_session');
  await expectStatus(privateRequest(confirm,{...check,revision:2}),403,'refuse_wrong_revision');
  await expectStatus(privateRequest(confirm,{...check,cents:2502}),403,'reject_and_rollback_wrong_amount');
  await expectStatus(privateRequest(confirm,{...check,previewDigest:'1'.repeat(64)}),403,'refuse_forged_digest');
  for(const [change,revert,label] of [
    ["UPDATE public.v13_production_account SET owner_control_epoch=8","UPDATE public.v13_production_account SET owner_control_epoch=7",'control_epoch_changed'],
    ["UPDATE private.kalshi_account_worker_lease SET fencing_token=4","UPDATE private.kalshi_account_worker_lease SET fencing_token=3",'lease_fence_changed'],
    ["UPDATE private.strata_direct_review_custody_v1 SET revoked_at=clock_timestamp()","UPDATE private.strata_direct_review_custody_v1 SET revoked_at=NULL",'custody_revoked'],
    ["UPDATE private.strata_direct_review_custody_v1 SET verification_fingerprint=repeat('d',64)","UPDATE private.strata_direct_review_custody_v1 SET verification_fingerprint=repeat('f',64)",'independent_fingerprint_changed'],
    ["UPDATE public.v13_production_account SET reserved_micros=1","UPDATE public.v13_production_account SET reserved_micros=0",'reserve_appeared'],
    ['ALTER ROLE strata_saved_terms_reader_v1 INHERIT','ALTER ROLE strata_saved_terms_reader_v1 NOINHERIT','inherited_identity'],
    ['ALTER TABLE strata_saved_terms_review.attested NO FORCE ROW LEVEL SECURITY','ALTER TABLE strata_saved_terms_review.attested FORCE ROW LEVEL SECURITY','weak_rls'],
    ['ALTER TABLE strata_saved_terms_review.attested DISABLE TRIGGER no_edit','ALTER TABLE strata_saved_terms_review.attested ENABLE TRIGGER no_edit','immutable_trigger_lost'],
    ['GRANT SELECT ON strata_saved_terms_review.attested TO strata_saved_terms_reader_v1','REVOKE SELECT ON strata_saved_terms_review.attested FROM strata_saved_terms_reader_v1','direct_acl_drift'],
    ['ALTER FUNCTION strata_saved_terms_review.review RENAME TO missing_review','ALTER FUNCTION strata_saved_terms_review.missing_review RENAME TO review','absent_gate'],
  ]){
    await setup.query(change);
    try {await expectStatus(privateRequest(confirm,check),403,label);}
    finally {await setup.query(revert);}
  }
  const ddl=(await setup.query("SELECT pg_get_functiondef(p.oid) src FROM pg_proc p JOIN pg_namespace n ON p.pronamespace=n.oid WHERE n.nspname='strata_saved_terms_review' AND p.proname='review'")).rows[0].src as string;
  const changed=ddl.replace("DECLARE x record;","DECLARE  x record;");
  assert.notEqual(ddl,changed);
  await setup.query(changed);
  try {await expectStatus(privateRequest(confirm,check),403,'source_hash_drift');}
  finally {await setup.query(ddl);}
  const sealCount=async()=>Number((await setup.query("SELECT count(*) n FROM strata_saved_terms_review.attested")).rows[0].n);
  assert.equal(await sealCount(),0);pass('none_committed_on_denial');
  const simultaneous=createPool('strata_saved_terms_reader_v1');
  try {
   const otherPort=savedStakePostgresPort(simultaneous,scope,'confirm');
   const race=await Promise.all([privateRequest(confirm,check),privateRequest({action:'confirm',issuer:otherPort},check)]);
   assert.deepEqual(race.map(r=>r.status).sort(),[200,403]);
   assert.equal(race.filter(r=>r.reply.reviewRecorded===true).length,1);
   assert(race.every(r=>r.reply.tradingAuthorized===false && r.reply.executionAuthority==='NONE' && r.reply.releaseAuthorized===false));
   pass('concurrent_single_confirmation');
  } finally {await simultaneous.end();}
  await expectStatus(privateRequest(confirm,check),403,'consumed_no_retry');
  assert.equal(await sealCount(),1);
  await assert.rejects(()=>setup.query('UPDATE private.strata_owner_saved_terms_v1 SET execution_authority=true'),/saved_terms_append_only/);
  pass('original_evidence_immutable');
  assert.equal((await setup.query("SELECT count(*)::int n FROM private.strata_owner_saved_terms_v1")).rows[0].n,1);
  pass('no_backfill_for_legacy_revision');
 } finally {await Promise.all([db.end(),wrong.end()]);}
 const unchanged=(await setup.query(`SELECT NOT a.execution_enabled AND a.reserved_micros=0 AND a.cash_micros=50000000
  AND NOT w.arm_requested AND w.state='released' AND NOT EXISTS(
   SELECT FROM strata_saved_terms_review.attested t JOIN private.strata_owner_saved_terms_v1 x USING(nonce)
   WHERE t.execution_authority IS NOT FALSE OR x.execution_authority IS NOT FALSE
   OR t.save_xid<>x.save_xid OR x.save_xid::xid<>x.xmin OR t.attested_xid=t.save_xid)
  AND NOT EXISTS(SELECT FROM public.v13_production_intent)
  AND NOT EXISTS(SELECT FROM public.v13_production_position) AS ok FROM public.v13_production_account a
   JOIN private.kalshi_account_worker_lease w ON w.execution_account_id=a.id`)).rows;
 assert.deepEqual(unchanged,[{ok:true}]);pass('no_authority_or_orders_retained_save_xids');
 await assert.rejects(()=>setup.query('DELETE FROM strata_saved_terms_review.attested'),/saved_terms_append_only/);pass('immutable_seal');
 console.log(JSON.stringify({cases,passed:cases.length,pg:(await setup.query("SHOW server_version")).rows[0].server_version,
   originalSaveFacts:1,independentConfirmations:1,confirmedResponses:1,authority:false,transport:'Unix only',orders:0}));
}
main().catch(e=>{console.error('refused',e.code||'invalid_fixture',cases.length,cases.at(-1));process.exitCode=1})
 .finally(async()=>{for(const c of all)await c.end()});
