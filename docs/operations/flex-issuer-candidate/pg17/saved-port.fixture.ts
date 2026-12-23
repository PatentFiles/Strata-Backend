import { privateBuildDenials, managedBootstrap, installAsManagedCreator, exposeOriginalTriggers, checkDrift } from "./managed-catalog.fixture";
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
 const creator=process.argv[3]==='managed' ? await managedBootstrap(isolated,host) : null;
 const setup=await isolated('fixture_setup');
 const raw=async (file:string)=>{
   const sql=readFileSync(docs+'/'+file,'utf8');
   return setup.query(creator && ['pg17/saved-reader.fixture.sql','pg17/saved-capture.fixture.sql'].includes(file)
     ? await installAsManagedCreator(creator,sql) : sql);
 };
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
 if(creator){await privateBuildDenials(setup);pass('private_binding_jsonb_order_exact_types_and_keys');pass('exact_private_owner_profile_only');await exposeOriginalTriggers(setup,creator);pass('pg17_managed_creator_and_exact_triggers');}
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
 if(['held','preview','binding','binding-positive','cash-preview','cash-binding'].includes(process.argv[3]!)){
   const pdf=readFileSync('attached_assets/0_kalshi-fee-schedule_1790474920034.pdf');
   const durable=await import('../../../../artifacts/api-server/src/lib/strata/historicalOwnerFeeBaseline');
   const {createHash}=await import('node:crypto');
   assert.equal(createHash('sha256').update(pdf).digest('hex'),durable.HISTORICAL_BASELINE_SHA256);
   const model='92222222-2222-4222-8222-222222222222';
   // An isolated input projection. No live approval, signing operation or
   // runtime authority. Only the original V2 retention format is modeled.
   const bindFixture=['binding','binding-positive','cash-binding'].includes(process.argv[3]!), projection=process.argv[3]!=='held';
   const originSha='d'.repeat(40),oldSlot='a0000000-0000-4000-8000-000000000001';
   const diagnostic={deploymentId:'a0000000-0000-4000-8000-000000000002',diagnosticSha:'2'.repeat(40),
     observedAtMs:Date.parse('2026-11-30T00:00:00Z'),keyMetadataDigest:'1'.repeat(64),balanceResponseDigest:'2'.repeat(64),
     receiptDigest:''};
   diagnostic.receiptDigest=createHash('sha256').update(JSON.stringify({
     kind:'DIRECT_SCOPE_REVIEW_ONLY_V1',executionAuthority:'NONE',accountId:account,subaccount:1,exchangeIndex:2,
     executionFingerprint:'b'.repeat(64),verificationFingerprint:'f'.repeat(64),
     observedAtMs:diagnostic.observedAtMs,ok:true,balanceResponseDigest:diagnostic.balanceResponseDigest,
     keyMetadataDigest:diagnostic.keyMetadataDigest})).digest('hex');
   const {controlledRunRules,policyDigest}=await import('../../../../artifacts/api-server/src/lib/strata/directRoundingReviewEvidence');
   if(projection)await setup.query("UPDATE private.kalshi_connection_credentials SET verified_at='2026-11-29T00:00:00Z'");
   const identities=(await setup.query("SELECT id,role,extract(epoch from verified_at)::text AS stamp FROM private.kalshi_connection_credentials ORDER BY role")).rows;
   const receipt={version:'DIRECT_CHAMPION_IOC_V2:SCOUT=520000:CONFIRM=530000:NATIVE_ZERO=1',
     owner,account,previous:'previous',hash:'8'.repeat(64),sha:originSha,rules:controlledRunRules,documentation:policyDigest,
     diagnostic:diagnostic.receiptDigest,custody:oldSlot,source:'5'.repeat(64),feeDigest:durable.HISTORICAL_BASELINE_SHA256,
     feeVersion:durable.HISTORICAL_FEE_VERSION,formula:'standard-quadratic-0.07-v1',
     champion:V13_CHAMPION_PARAMETER_SET.id,parameters:V13_CHAMPION_PARAMETER_HASH,brtiMs:3000,quoteMs:1000,previousFeeMs:1000,feeMs:1000,
     feeConsent:null,scoutMicros:520000,confirmMicros:530000,observedOffer:'IMMUTABLE_QUALIFICATION',
     sizing:'WORST_PRICE_ALL_IN',timeInForce:'IOC',native:'ONE_DISTINCT_SIGNED_TERMINAL_ZERO_SAME_CLASS',
     hold:'HOLD_TO_SETTLEMENT_V1',entryCents:1500,capitalCents:4500,connection:'22222222-2222-4222-8222-222222222222',
     provider:'33333333-3333-4333-8333-333333333333',epoch:'4',executionId:identities[0].id,verificationId:identities[1].id,
     executionAt:identities[0].stamp,verificationAt:identities[1].stamp,execution:'b'.repeat(64),verification:'f'.repeat(64),
     confirmation:'APPROVE_CHAMPION_CEILING_V2_WITH_HOLD',issued:'2026-11-30T23:59:45.000Z',
     nonce:model,aal:'aal2',action:'approve',previousModel:'a0000000-0000-4000-8000-000000000003',successorModel:model,
     modelOrigin:sha,baseline:durable.HISTORICAL_BASELINE_ID,modelConsent:'BIND_SAME_HISTORICAL_FEE_SOURCE_TO_CHAMPION_POLICY_V1'};
   const decision=(await setup.query("SELECT encode(sha256(convert_to($1::jsonb::text,'UTF8')),'hex') AS digest",[receipt])).rows[0].digest;
   const policy=projection?'class-v2-'+originSha+'-'+decision:'class-v2-'+sha+'-'+'e'.repeat(64);

   const previous=await setup.query("SELECT * FROM public.v13_live_money_policy WHERE id='initial'");
   const held={...previous.rows[0],id:policy,version:2,supersedes_policy_id:'previous',
     fee_policy_version:durable.HISTORICAL_FEE_VERSION,
     fee_source_url:'strata-durable-owner-fee://'+model,
     entry_limit_source:'DIRECT_CHAMPION_IOC_V2:SCOUT=520000:CONFIRM=530000:NATIVE_ZERO=1'};
   if(projection)held.approved_at='2026-12-01T00:00:00Z';
   const mapped=approvedFromRow(held);assert(mapped);
   const hash=computeV13LiveMoneyPolicyHash(mapped);
   await setup.query("UPDATE public.v13_live_money_policy SET id=$1,version=2,supersedes_policy_id=$2,fee_policy_version=$3,fee_source_url=$4,entry_limit_source=$5,policy_hash=$6,approved_at=$7",
     [policy,'previous',held.fee_policy_version,held.fee_source_url,held.entry_limit_source,hash,held.approved_at]);
   await setup.query("UPDATE public.v13_production_account SET policy_id=$1,execution_enabled=$4,kill_switch=$5,fee_artifact_digest=$2,owner_held_policy=$3",
     [policy,durable.HISTORICAL_BASELINE_SHA256,JSON.stringify({name:'HOLD_TO_SETTLEMENT_V1',ownerId:owner,accountId:account,policyId:policy,policyHash:hash}),!bindFixture,bindFixture]);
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
   if(projection){
    const {previewHeldTerms,previewHeldWalletStake,recheckHeldFixture}=await import('../../../../artifacts/api-server/src/direct-review/heldStakePreview');
    const revStart=ddl.indexOf('CREATE TABLE private.strata_class_revocation_v2 (');
    const revEnd=ddl.indexOf('GRANT SELECT(id,email_confirmed_at,banned_until)',revStart);
    assert(revStart>0&&revEnd>revStart);
    await setup.query(ddl.slice(revStart,revEnd));
    await setup.query(`INSERT INTO private.strata_class_review_v2
       (policy_id,account_id,owner_id,predecessor,previous_hash,policy_hash,release_sha,decision,evidence,confirmed_at)
       VALUES ($1,$2,$3,'previous',$4,$5,$6,$7,$8,'2026-12-01T00:00:00Z')`,[policy,account,owner,receipt.hash,hash,originSha,decision,receipt]);
    await setup.query(`ALTER TABLE private.strata_durable_historical_baseline ADD COLUMN source_kind text
        DEFAULT 'OWNER_ATTESTED_HISTORICAL_BASELINE';
      ALTER TABLE private.strata_durable_owner_fee_state ADD COLUMN monitor_state text DEFAULT 'unchanged';
      ALTER TABLE private.strata_durable_owner_fee_model ADD COLUMN approved_at timestamptz DEFAULT '2026-12-01T00:00:00Z';
      ALTER TABLE public.v13_production_account ADD COLUMN evidence_digest text DEFAULT repeat('8',64);
      CREATE TABLE private.strata_runtime_auth_user_v1(id uuid,email_confirmed_at timestamptz,banned_until timestamptz);
      INSERT INTO private.strata_runtime_auth_user_v1 SELECT owner_user_id,now(),NULL FROM public.v13_production_account;
      CREATE TABLE private.strata_durable_fee_release_authorization(model_id uuid,owner_user_id uuid,
        execution_account_id text,original_release_sha text,release_commit_sha text,policy_hash text,source_digest text,state text);
      CREATE TABLE private.strata_railway_official_fee_capture_v5(capture_id bigint PRIMARY KEY,execution_account_id text,
        content_sha256 text,effective_date date,canonical_url text,source_kind text,captured_at timestamptz,
        expires_at timestamptz,original_bytes bytea,byte_length integer,policy_version text);
      CREATE TABLE private.strata_durable_fee_publication_observation(model_id uuid,source_capture_id bigint,
        source_digest text,result text);
      CREATE TABLE private.strata_platform_official_fee_capture_v1 (content_sha256 text);
      UPDATE public.strata_configured_stake SET risk_capital_cents=4500,risk_preset_id='strata-fixed-15-no-loss-cap-v1';`);
    await setup.query(`INSERT INTO private.strata_railway_official_fee_capture_v5 VALUES
      (77,$1,$2,'2026-07-07','https://kalshi.com/docs/kalshi-fee-schedule.pdf','railway_canonical_https_direct',
      now()-interval '1 minute',now()+interval '50 minutes',$3,$4,'issuer_pdf_55m_signed_api_recheck_v2')`,
      [account,durable.HISTORICAL_BASELINE_SHA256,pdf,pdf.length]);
    await setup.query("INSERT INTO private.strata_durable_fee_publication_observation VALUES($1,77,$2,'unchanged')",
      [model,durable.HISTORICAL_BASELINE_SHA256]);
    await setup.query(`INSERT INTO private.strata_durable_owner_fee_model
      SELECT $1,owner_user_id,execution_account_id,release_commit_sha,$2,source_capture_id,official_source_digest,
      source_kind,historical_baseline_id,policy_version,formula_version,effective_date,confirmation,genuine_source_verified,
      '2026-11-29T00:00:00Z' FROM private.strata_durable_owner_fee_model`,[receipt.previousModel,receipt.hash]);
    await setup.query('INSERT INTO private.strata_durable_owner_fee_state VALUES($1,true,false)',[receipt.previousModel]);
    await setup.query(`UPDATE private.strata_direct_review_custody_v1 SET service_binding=
      service_binding||jsonb_build_object('diagnostic',$1::jsonb,'documentationPolicyDigest',$2::text)`,[diagnostic,policyDigest]);
    await setup.query(`INSERT INTO private.strata_direct_review_custody_v1 SELECT $1,account_id,owner_user_id,financial_account_id,
      provider_connection_id,execution_fingerprint,service_binding||jsonb_build_object('issuerRevision',$2::text,'issuerSourceDigest',repeat('5',64)),
      '2026-11-30T00:00:01Z','2026-12-01T00:01:00Z',configured_at,verification_fingerprint FROM private.strata_direct_review_custody_v1`,[oldSlot,originSha]);
    await setup.query("UPDATE public.v13_production_account SET reconciled_at=clock_timestamp()");
    const trust={custody:service.id,revision:sha,tree,backendDigest:backend,issuerDigest:'e'.repeat(64),authIssuer:origin+'/auth/v1'};
    const input={accountId:account,expectedRevision:1,stakeCents:2503};
    const snapshot=async()=>JSON.stringify((await setup.query(`SELECT to_jsonb(a) owner,to_jsonb(s) stake,to_jsonb(p) policy,
      (SELECT jsonb_agg(g) FROM private.strata_class_review_v2 g) reviews,
      (SELECT jsonb_agg(f ORDER BY f.model_id) FROM private.strata_durable_owner_fee_model f) fees,
      (SELECT jsonb_agg(ds ORDER BY ds.model_id) FROM private.strata_durable_owner_fee_state ds) fee_status,
      (SELECT jsonb_agg(w) FROM private.kalshi_account_worker_lease w) lease,
      (SELECT jsonb_agg(sa) FROM private.strata_owner_sha_approvals sa) approvals,
      (SELECT count(*) FROM private.strata_owner_saved_terms_v1) saves,
      (SELECT count(*) FROM public.v13_production_intent) intents
      FROM public.v13_production_account a JOIN public.strata_configured_stake s ON s.execution_account_id=a.id
      JOIN public.v13_live_money_policy p ON p.id=a.policy_id`)).rows);
    const prior=await snapshot();
    const access=createStrataAccess({verifyToken:token=>verifySupabaseAccessToken(token,
      {supabaseUrl:origin,keys:async()=>keys.publicKey}),roleOf:async()=>null});
    const wallet=(amount:any)=>({
      configuredStakeCents:amount.stakeCents,revision:amount.expectedRevision,
      policyConfirmation:'I_APPROVE_MY_OWN_STAKE_RISK_POLICY_REVISION',
      presetSelection:{presetId:amount.presetId,presetRevision:amount.presetRevision,capitalBudgetCents:amount.capitalBudgetCents},
    });
    const inspect=async(body:any=input,change?:(row:any)=>void,pins=trust,subject=owner,realPin=false,cut=false,
      original?:Awaited<ReturnType<typeof previewHeldTerms>>)=>{
      const token=await new SignJWT({role:'authenticated',aal:'aal2',session_id:session}).setProtectedHeader({alg:'ES256'})
       .setSubject(subject).setIssuer(origin+'/auth/v1').setAudience('authenticated').setExpirationTime(expires).sign(keys.privateKey);
      const req={header:()=> 'Bearer '+token,socket:{destroyed:false},aborted:false};
      const res=Object.assign(new EventEmitter(),{locals:{} as any});
      let result:Awaited<ReturnType<typeof previewHeldTerms>>|undefined;
      let error:unknown;
      let read:Promise<void>|undefined;
      await access.requireUser(req as any,res as any,()=>{read=(async()=>{
       // The recheck uses the locked-stage isolation contract. The preview
       // stays read-only, and this synthetic replay always rolls back.
       await setup.query(original?'BEGIN ISOLATION LEVEL READ COMMITTED':
         'BEGIN ISOLATION LEVEL SERIALIZABLE READ ONLY');
       try{
        const snapshotPort:Parameters<typeof previewHeldTerms>[0]={query:async(sql,args)=>{
         const r=await setup.query(sql,args);
         if(change&&r.rows[0])change(r.rows[0]);
         if(cut)res.emit('close');
         return r;
        }};
        result=original
          ?(await recheckHeldFixture(snapshotPort,pins,res.locals.strata.subject,body,diagnostic,original)).preview
          :body?.walletBody!==undefined||body?.presetId!==undefined
          ?await previewHeldWalletStake(snapshotPort,pins,res.locals.strata.subject,input.accountId,
            body.walletBody??wallet(body),realPin?undefined:diagnostic)
          :await previewHeldTerms(snapshotPort,pins,res.locals.strata.subject,body,realPin?undefined:diagnostic);
       }catch(e){error=e;}finally{await setup.query('ROLLBACK');}
      })();});
      await read;res.emit('close');
      if(error)throw error;
      assert(result);return result;
    };
    if(bindFixture){
     const {exerciseBinding}=await import('./held-binding.fixture');
     const staged=readFileSync(docs+'/01-default-off-schema.sql','utf8');
     const start=staged.indexOf('CREATE TABLE private.strata_champion_flex_staged_receipt_v3 (');
     const stop=staged.indexOf('CREATE TABLE private.strata_champion_flex_transition_v3 (');
     assert(start>0&&stop>start);
     await setup.query(staged.slice(start,stop));
     await setup.query(`ALTER TABLE private.strata_champion_flex_staged_receipt_v3 ENABLE ROW LEVEL SECURITY;
       ALTER TABLE private.strata_champion_flex_staged_receipt_v3 FORCE ROW LEVEL SECURITY;
       CREATE TRIGGER fixture_no_change BEFORE UPDATE OR DELETE ON private.strata_champion_flex_staged_receipt_v3
       FOR EACH ROW EXECUTE FUNCTION private.strata_immutable_class_receipt();`);
     await exerciseBinding({setup,api,connect:()=>isolated('fixture_setup'),access,keys,expires,diagnostic,trust,
       input,session,owner,other,origin,inspect,snapshot,prior,pass,decision});
     console.log(JSON.stringify({cases,passed:cases.length,pg:(await setup.query('SHOW server_version')).rows[0].server_version,
       mode:process.argv[3],syntheticOnly:true,staged:1,policiesChanged:0,permissionsIssued:0,orders:0}));
     return;
    }
    const first=await inspect();
    assert(Object.isFrozen(first)&&Object.isFrozen(first.proposed)&&first.ownerDecisionRequired&&
      !first.executionAuthority&&!first.tradingAuthorized&&!first.releaseAuthorized&&!first.decisionRecorded&&!first.policyChanged);
    assert.equal(first.previousCents,1500);
    assert.deepEqual([first.proposed.stakeCents,first.proposed.allInCents,first.proposed.stakeRevision,first.proposed.policyVersion],[2503,2503,2,3]);
    assert.equal(first.proposed.capitalCents,4500);assert.equal(first.proposed.hold,'HOLD_TO_SETTLEMENT_V1');
    assert.equal(first.proposed.maxTotalLossCents,4500);assert.equal(first.proposed.maxDailyLossCents,4500);
    assert.notEqual(first.previewDigest,decision);assert.notEqual(first.nonce,model);
    assert.notEqual((await inspect()).previewDigest,first.previewDigest);pass('fresh_unconsented_preview_2503');
    for(const cents of [500,2001,4500]){
      const next=await inspect({...input,stakeCents:cents});
      assert.equal(next.proposed.allInCents,cents);assert.equal(next.proposed.capitalCents,4500);
      assert.equal(next.proposed.scoutMicros,520000);assert.equal(next.proposed.confirmMicros,530000);
      pass('eligible_terms_'+cents);
    }
    const blocked=async(name:string,...args:Parameters<typeof inspect>)=>{
     await assert.rejects(()=>inspect(...args),/held_terms_unverified|owner_arm_current_session_required/);pass(name);
    };
    for(const cents of [0,499,1500,4501,2503.1])await blocked('amount_'+String(cents),{...input,stakeCents:cents});
    // Isolate this batch from the original negatives. Each cluster uses one
    // genuine five-second synthetic observation, including both API requests.
    if(process.argv[3]==='cash-preview'){
     // A separate explicit all-in review selects one fee-inclusive budget. The
     // fixture has $50 of signed cash and the original fixed $15/$45 policy.
     const adjustable=(cents:number)=>({...input,stakeCents:cents,capitalBudgetCents:cents,
       presetId:'strata-cash-all-in-allocation-100pct-v1',presetRevision:1});
     for(const cents of [500,1500,2001,2503,4500,4501,5000]){
       const next=await inspect(adjustable(cents));
       const t=next.proposed;
       assert.equal(next.contract,'PREVIEW_ONLY_HELD_CHAMPION_CASH_V4');
       assert.notEqual(next.required,first.required);
       assert.deepEqual([t.stakeCents,t.capitalCents,t.allInCents,t.maxDailyLossCents,t.maxTotalLossCents],
         [cents,cents,cents,cents,cents]);
       assert.deepEqual([t.stakeRevision,t.policyVersion,t.hold,t.scoutMicros,t.confirmMicros,t.brtiMs,t.quoteMs,t.feeMs],
         [2,3,'HOLD_TO_SETTLEMENT_V1',520000,530000,3000,first.proposed.quoteMs,first.proposed.feeMs]);
       assert.deepEqual([next.ownerDecisionRequired,next.decisionRecorded,next.policyChanged,next.executionAuthority,
         next.releaseAuthorized,next.tradingAuthorized],[true,false,false,false,false,false]);
       pass('all_in_held_terms_'+cents);
     }
     const selected=adjustable(2503);
     const wire=wallet(selected);
     await blocked('wallet_never_selects_account',{walletBody:{...wire,accountId:input.accountId}});
     await blocked('wallet_never_selects_owner',{walletBody:{...wire,ownerId:owner}});
     await blocked('wallet_wrong_confirmation',{walletBody:{...wire,policyConfirmation:'APPROVE_CHAMPION_CEILING_V2_WITH_HOLD'}});
     await blocked('wallet_no_server_limits_override',{walletBody:{...wire,presetSelection:{...wire.presetSelection,maxEntryAllInCents:9999}}});
     await blocked('wallet_no_unversioned_selection',{walletBody:{...wire,revision:null}});
     await blocked('wallet_requires_selection',{walletBody:{...wire,presetSelection:null}});
     for(const cents of [499,2503.1,5001,2500001])await blocked('all_in_amount_'+cents,adjustable(cents));
     await blocked('all_in_short_one_micro',selected,r=>r.cash='25029999');
     await blocked('all_in_wrong_budget',{...selected,capitalBudgetCents:4500});
     await blocked('all_in_wrong_preset',{...selected,presetId:'strata-cash-all-in-allocation-99pct-v1'});
     await blocked('all_in_wrong_preset_revision',{...selected,presetRevision:2});
     await blocked('all_in_missing_budget',{...input,presetId:selected.presetId,presetRevision:1});
     await blocked('all_in_stale_revision',{...selected,expectedRevision:2});
     await blocked('all_in_stale_cash',selected,r=>r.reconciled_at=new Date(r.observed.getTime()-5000));
     await blocked('all_in_wrong_owner',selected,undefined,trust,other);
     await blocked('all_in_expired_session',selected,undefined,trust,owner,false,true);
     // Hold the nonce, timestamps, session, account and numerical limits constant.
     // A different contract must still invalidate the original challenge.
     const priorBody={...input,stakeCents:4500}, nextBody=adjustable(4500);
     const oldTerms=await inspect(priorBody), newTerms=await inspect(nextBody);
     const replay=(body:unknown,original:typeof first)=>inspect(body,undefined,trust,owner,false,false,original);
     assert.equal((await replay(priorBody,oldTerms)).previewDigest,oldTerms.previewDigest);
     assert.equal((await replay(nextBody,newTerms)).previewDigest,newTerms.previewDigest);
     await assert.rejects(()=>replay(nextBody,oldTerms),/held_terms_unverified/);
     await assert.rejects(()=>replay(priorBody,newTerms),/held_terms_unverified/);
     await assert.rejects(()=>replay(selected,newTerms),/held_terms_unverified/);
     pass('all_in_challenge_binds_version_and_cents');
     assert.equal(await snapshot(),prior);pass('all_in_preview_does_not_modify_evidence_or_controls');
     const max=await inspect(adjustable(2_500_000),r=>r.cash='25000000000');
     assert.equal(max.proposed.capitalCents,2_500_000);pass('existing_upper_bound_funded');
     await blocked('above_upper_even_if_funded',adjustable(2_500_001),r=>r.cash='25000010000');
     console.log(JSON.stringify({cases,passed:cases.length,pg:(await setup.query('SHOW server_version')).rows[0].server_version,
       previewOnly:true,executionAuthority:false,orders:0,decisionsIssued:0}));
     return;
    }
    await blocked('revision_drift',{...input,expectedRevision:2});
    await blocked('other_owner',input,undefined,trust,other);
    await blocked('historical_decision_not_authority',{...input,confirmation:receipt.confirmation,decision});
    await blocked('new_preview_not_authority',{...input,confirmation:first.required,previewDigest:first.previewDigest});
    await blocked('old_release',input,undefined,{...trust,revision:originSha});
    await blocked('no_synthetic_as_retained',input,undefined,trust,owner,true);
    await blocked('session_ended',input,undefined,trust,owner,false,true);
    const rehash=(r:any)=>{
      const p=approvedFromRow(r.policy);assert(p);r.policy.policy_hash=computeV13LiveMoneyPolicyHash(p);
    };
    const forge=(r:any,changes:any)=>{
      r.proof=JSON.stringify({...JSON.parse(r.proof),...changes});
      r.decision=createHash('sha256').update(r.proof).digest('hex');
      r.policy.id='class-v2-'+r.origin+'-'+r.decision;rehash(r);
    };
    const mutations:[string,(r:any)=>void][]=[
      ['forged_loss_with_rehash',r=>{r.policy.max_daily_loss_cents=9000;rehash(r)}],
      ['forged_owner_with_rehash',r=>{r.policy.champion_selected_by=other;rehash(r)}],
      ['forged_class_with_rehash',r=>{r.policy.strategy_parameter_hash='6'.repeat(64);rehash(r)}],
      ['forged_hold_with_rehash',r=>forge(r,{hold:'other'})],
      ['forged_terms_with_rehash',r=>forge(r,{entryCents:2503})],
      ['forged_fee_with_rehash',r=>forge(r,{previousFeeMs:15000})],
      ['forged_proof_with_rehash',r=>forge(r,{confirmation:first.required})],
      ['rule_hash',r=>r.proof=r.proof.replace('520000','530000')],
      ['stored_policy',r=>r.policy.max_total_loss_cents=9000],
      ['stake_revision',r=>r.revision='3'],['source_bytes',r=>r.bytes=Buffer.from('not baseline')],
      ['expired',r=>r.valid_until=r.observed],['stale_cash',r=>r.reconciled_at=new Date(r.observed.getTime()-5000)],
      ['unavailable_cash',r=>r.cash='25029999'],['wrong_slot',r=>r.prior_slot=service.id],
      ['changed_credential',r=>r.verifier='5'.repeat(64)],['new_credential',r=>r.exec_id=other],
      ['prior_model',r=>r.model=other],['wrong_binding',r=>r.binding.issuerSourceDigest='2'.repeat(64)],
    ];
    for(const [name,change] of mutations)await blocked(name,input,change);
    const failures=[
      ["UPDATE private.strata_durable_owner_fee_model SET release_commit_sha=repeat('d',40)","UPDATE private.strata_durable_owner_fee_model SET release_commit_sha=repeat('a',40)",'fee_release_unbound'],
      ["UPDATE private.strata_railway_official_fee_capture_v5 SET expires_at=now()","UPDATE private.strata_railway_official_fee_capture_v5 SET expires_at=captured_at+interval '51 minutes'",'fee_publication_expired'],
      ["UPDATE private.strata_railway_official_fee_capture_v5 SET original_bytes='bad'::bytea","UPDATE private.strata_railway_official_fee_capture_v5 SET original_bytes=(SELECT original_bytes FROM private.strata_durable_historical_baseline)",'fee_publication_corrupt'],
      ["UPDATE private.strata_durable_fee_publication_observation SET model_id=NULL","UPDATE private.strata_durable_fee_publication_observation SET model_id='92222222-2222-4222-8222-222222222222'",'fee_publication_unobserved'],
      ["UPDATE private.strata_durable_owner_fee_state SET entry_revoked=false WHERE entry_revoked","UPDATE private.strata_durable_owner_fee_state SET entry_revoked=true WHERE model_id='a0000000-0000-4000-8000-000000000003'",'prior_model_not_retired'],
      ["UPDATE private.strata_durable_owner_fee_state SET entry_revoked=true WHERE model_id='92222222-2222-4222-8222-222222222222'","UPDATE private.strata_durable_owner_fee_state SET entry_revoked=false WHERE model_id='92222222-2222-4222-8222-222222222222'",'model_revoked'],
      ["UPDATE private.strata_durable_owner_fee_state SET monitor_state='changed'","UPDATE private.strata_durable_owner_fee_state SET monitor_state='unchanged'",'fee_changed'],
      ["UPDATE private.strata_durable_owner_fee_state SET monitor_state='unavailable'","UPDATE private.strata_durable_owner_fee_state SET monitor_state='unchanged'",'fee_unverified'],
      ["INSERT INTO private.strata_platform_official_fee_capture_v1 VALUES(repeat('7',64))","DELETE FROM private.strata_platform_official_fee_capture_v1",'publication_conflict'],
      ["UPDATE private.kalshi_account_worker_lease SET arm_requested=true","UPDATE private.kalshi_account_worker_lease SET arm_requested=false",'arm_pending'],
      ["UPDATE private.kalshi_account_worker_lease SET state='owned'","UPDATE private.kalshi_account_worker_lease SET state='released'",'active_worker'],
      ["INSERT INTO private.strata_owner_arm_attempt VALUES('strata-account-'||repeat('1',24),7,'STARTING')","DELETE FROM private.strata_owner_arm_attempt",'startup_pending'],
      ["UPDATE public.v13_production_account SET reserved_micros=1","UPDATE public.v13_production_account SET reserved_micros=0",'reserve'],
      ["INSERT INTO public.v13_production_position VALUES('strata-account-'||repeat('1',24),1,1)","DELETE FROM public.v13_production_position",'position'],
      ["INSERT INTO public.v13_production_intent VALUES('strata-account-'||repeat('1',24),'DISPATCHED')","DELETE FROM public.v13_production_intent",'unknown_intent'],
    ];
    for(const [change,restore,label] of failures){
      await setup.query(change);try{await blocked(label);}finally{await setup.query(restore);}
    }
    assert.equal((await inspect()).proposed.historicalSourceAuthenticityVerified,false);
    assert.equal(await snapshot(),prior);pass('no_changes_to_owner_held_policy_stake_model_decision_or_intent');
    await setup.query(`INSERT INTO private.strata_class_revocation_v2 SELECT policy_id,owner_id,repeat('e',64),
       jsonb_build_object('owner',owner_id,'previous',policy_id,'aal','aal2','confirmation','REVOKE_CHAMPION_CEILING_V2_KEEP_HOLD'),now()
       FROM private.strata_class_review_v2`);
    await blocked('revoked_prior_v2');
    console.log(JSON.stringify({cases,passed:cases.length,pg:(await setup.query('SHOW server_version')).rows[0].server_version,
      previewOnly:true,executionAuthority:false,orders:0,decisionsIssued:0}));
    return;
   }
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
  if(creator)await checkDrift(setup,async label=>reject(label),'submit');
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
  if(creator)await checkDrift(setup,async label=>{
    await expectStatus(privateRequest(confirm,check),403,label);
  },'reader');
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
