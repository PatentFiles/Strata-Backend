// REVIEW FIXTURE ONLY. No service installation, active permission, venue or trade code.
import {privateSavedStakeAction} from "../../../../artifacts/api-server/src/direct-review/privateSavedStakeAction";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { createConnection } from "node:net";
import { Client } from "pg";
import { generateKeyPair, SignJWT } from "jose";
import { V13_CHAMPION_PARAMETER_SET,V13_CHAMPION_PARAMETER_HASH,V13_ENTRY_POLICY_VERSION } from "@workspace/v13-strategy";
import { amendOwnedStakePolicy,OWNER_STAKE_POLICY_CONFIRM } from "../../../../artifacts/api-server/src/lib/strata/ownerStakePolicyAmendment";
import { approvedFromRow } from "../../../../artifacts/api-server/src/lib/strata/approvedPolicyRow";
import { computeV13LiveMoneyPolicyHash } from "../../../../artifacts/api-server/src/lib/v13LiveMoneyRisk";
import { verifySupabaseAccessToken,createStrataAccess } from "../../../../artifacts/api-server/src/lib/strata/supabaseAuth";
import { inspectSavedStakeTransaction,type SavedStakeReviewPort } from "../../../../artifacts/api-server/src/direct-review/savedStakeReviewTransaction";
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
 const reviewer=await isolated('fixture_direct'), reviewer2=await isolated('fixture_direct');
 const deniedSql=async(c:Client,sql:string,name:string)=>{
   await assert.rejects(()=>c.query(sql),(e:any)=>e.code==='42501');pass(name);
 };
 await deniedSql(api,'SELECT * FROM private.strata_direct_review_custody_v1','api_no_custody_read');
 await deniedSql(api,'SELECT * FROM private.strata_owner_saved_terms_v1','api_no_save_table');
 await deniedSql(api,'SELECT fixture_guard.review(NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL)','api_cannot_confirm');
 await deniedSql(reviewer,'SELECT fixture_guard.capture(NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL)','direct_cannot_stage');
 await deniedSql(reviewer,'SELECT * FROM fixture_guard.attested','direct_no_receipt_table');
 await deniedSql(reviewer,'SELECT * FROM private.strata_direct_review_custody_v1','direct_no_custody_access');
 await deniedSql(api,'INSERT INTO fixture_guard.attested DEFAULT VALUES','api_no_seal');
 for(const [role,fn] of [['fixture_api','capture'],['fixture_direct','review']]){
  const a=await setup.query(`SELECT NOT r.rolsuper AND NOT r.rolbypassrls AND NOT r.rolinherit AND NOT
   EXISTS(SELECT FROM pg_auth_members m WHERE m.member=r.oid OR m.roleid=r.oid) AND
   (SELECT array_agg(p.proname::text) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE
     n.nspname='fixture_guard' AND has_function_privilege(r.oid,p.oid,'EXECUTE'))=ARRAY[$2::text] ok
   FROM pg_roles r WHERE r.rolname=$1`,[role,fn]);
  assert.deepEqual(a.rows,[{ok:true}]);pass(role+'_acl');
 }
 const keys=await generateKeyPair('ES256'); const expires=Math.floor(Date.now()/1000)+120;
 const access=()=>createStrataAccess({verifyToken:token=>verifySupabaseAccessToken(token,
    {supabaseUrl:origin,keys:async()=>keys.publicKey}),roleOf:async()=> 'STANDARD'});
 const apiAccess=access(), directAccess=access();
 type Fault={viaHttp?:'none'|'other',owner?:string,session?:string,aal?:string,expired?:boolean,sha?:string,tree?:string,
    backend?:string,wrongSlot?:boolean,binding?:boolean,revision?:number,account?:string,badPayload?:boolean,
    wrongConsent?:boolean,disconnect?:boolean,policyFault?:string,amount?:number,lostAck?:boolean,shorter?:boolean,closedBeforeCommit?:boolean,driftBeforeCommit?:boolean,changedRole?:boolean,ambiguous?:boolean};
 const asOwner=async(m:ReturnType<typeof access>,opt:Fault,work:(owner:string,res:EventEmitter)=>Promise<any>)=>{
   const sid=opt.session??session;
   const token=await new SignJWT({role:'authenticated',aal:opt.aal??'aal2',session_id:sid})
     .setProtectedHeader({alg:'ES256'}).setSubject(opt.owner??owner).setIssuer(origin+'/auth/v1')
     .setAudience('authenticated').setExpirationTime(expires-(opt.expired?121:opt.shorter?30:0)).sign(keys.privateKey);
   const req={header:()=> 'Bearer '+token,socket:{destroyed:false},aborted:false};
   const res=Object.assign(new EventEmitter(),{locals:{} as any,status(n:number){
     assert.equal(n,401);return {json(){}};
   }});
   let pending:Promise<any>|undefined;
   await m.requireUser(req as any,res as any,()=>{pending=work(res.locals.strata.subject,res)});
   try{return pending?await pending:null}finally{res.emit('close')}
 };
 process.env.SUPABASE_URL=origin;
 process.env.RAILWAY_GIT_COMMIT_SHA=sha;
 process.env.STRATA_OWNER_SAVED_TERMS_SHA=sha;
 const save=async(cents:number,rev:number,fault:Fault={})=>asOwner(apiAccess,fault,async(subject,res)=>{
   const db={connect:async()=>({query:async(q:string,args?:any[])=>{
     const rows=await api.query(q,args);
     if(q.includes('fixture_guard.capture')&&fault.disconnect)res.emit('close');
     return rows;
   },release(){}})};
   return amendOwnedStakePolicy(db,subject,account,cents,rev,OWNER_STAKE_POLICY_CONFIRM,
     {presetId:preset,presetRevision:1,capitalBudgetCents:cents});
 });
 // Exercise the handler chain in process. Only the HTTP request and response
 // objects are simulated. JOSE, the transaction, both DB roles and ACLs are real.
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
   const handlers=privateSavedStakeAction({custodyId:service.id,binding:service.service_binding,tree,backendDigest:backend},
     async()=>keys.publicKey,port);
   const run=async(i:number):Promise<void>=>{
     let next:Promise<void>|undefined;
     await handlers[i]!(req as any,res as any,()=>{next=run(i+1)});
     if(next)await next;
   };
   try{await run(0);assert(reply);return {status,reply}}finally{res.emit('close')}
 };
 const saveBody={accountId:account,expectedRevision:2,cents:2503,confirmation:OWNER_STAKE_POLICY_CONFIRM,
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
 const expectedHash=(await setup.query(`SELECT encode(sha256(convert_to(p.prosrc,'UTF8')),'hex') digest
   FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
   WHERE n.nspname='fixture_guard' AND p.proname='review'`)).rows[0].digest;
 const review=async(c:Client,rev:number,confirm:string|null=null,opt:Fault={})=>
  asOwner(directAccess,opt,async(subject,res)=>{
     const a={accountId:opt.account??account,revision:opt.revision??rev};
     const body=confirm===null?a:{...a,cents:opt.amount??(rev===2?2001:2503),previewDigest:confirm,
       confirmation:opt.wrongConsent?'not-confirmed':'VERIFY_SAVED_TERMS_ONLY_V1',
       ...(opt.badPayload?{subject}: {})};
     const scope={custodyId:opt.wrongSlot?other:service.id,
       binding:{...service.service_binding,issuerRevision:opt.sha??sha,
         ...(opt.binding?{issuerSourceDigest:'9'.repeat(64)}:{})},
       tree:opt.tree??tree,backendDigest:opt.backend??backend};
     let commits=0, attempts=0, released=0, verifications=0, discarded=false;
     const port:SavedStakeReviewPort={checkout:async()=>({
      control:async statement=>{
        if(statement==='COMMIT')commits++;
        const ack=await c.query(statement);
        if(statement==='COMMIT'&&opt.lostAck)throw Error('fixture_ack_lost');
        return ack.command;
      },
      verifiedFor:async verified=>{
        verifications++;
        if(opt.changedRole && verifications===2)return false;
        if(opt.closedBeforeCommit && verifications===2)res.emit('close');
        if(opt.driftBeforeCommit && verifications===2)scope.tree='f'.repeat(40);
        const info=await c.query(`SELECT current_user=session_user AND current_user='fixture_direct'
          AND current_setting('transaction_isolation')='serializable'
          AND current_setting('search_path')='pg_catalog' AND current_setting('row_security')='on'
          AND current_setting('session_replication_role')='origin'
          AND r.rolcanlogin AND NOT r.rolsuper AND NOT r.rolbypassrls AND NOT r.rolinherit
          AND NOT has_schema_privilege(r.oid,'private','USAGE')
          AND NOT EXISTS(SELECT FROM pg_auth_members m WHERE m.member=r.oid OR m.roleid=r.oid)
          AND f.prosecdef AND f.proowner='fixture_attestor'::regrole
          AND encode(sha256(convert_to(f.prosrc,'UTF8')),'hex')=$1
          AND has_function_privilege(r.oid,f.oid,'EXECUTE') ok
          FROM pg_roles r JOIN pg_proc f ON true JOIN pg_namespace n ON n.oid=f.pronamespace
          WHERE r.rolname=session_user AND n.nspname='fixture_guard' AND f.proname='review'`,[expectedHash]);
        return info.rows.length===1 && info.rows[0].ok===true && verified.custodyId===service.id &&
          verified.tree===tree && verified.backendDigest===backend &&
          JSON.stringify(verified.binding)===JSON.stringify(service.service_binding);
      },
      lockedFacts:async values=>{
       attempts++;
       const records=await c.query(`SELECT fixture_guard.review($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) AS fact`,[...values]);
       // Simulate a self-consistent, rehashed but differently scoped row from the verifier.
       if(opt.policyFault && records.rows[0]?.fact?.policy){
         const row=records.rows[0].fact.policy;
         row[opt.policyFault]=opt.policyFault==='champion_selected_by'?other:
           opt.policyFault==='strategy_parameter_hash'?'1'.repeat(64):
           opt.policyFault==='champion_selected_at'?new Date(Date.now()+3600000).toISOString():'other';
         const wrong=approvedFromRow(row);assert(wrong);
         row.policy_hash=computeV13LiveMoneyPolicyHash(wrong);
       }
       if(opt.disconnect)res.emit('close');
       const facts=records.rows.map(r=>r.fact);
       return opt.ambiguous?[...facts,...facts]:facts;
      },
      release:discard=>{released++;discarded=discard},
     })};
     try{
       const invoke=async()=>{
         if (!opt.viaHttp)return inspectSavedStakeTransaction(port,scope,subject,confirm===null?'preview':'confirm',body);
         const {status,reply}=await privateRequest({action:confirm===null?'preview':'confirm',issuer:port},body,opt.viaHttp);
         if(opt.viaHttp==='other'){
           assert.equal(status,403);assert.equal(reply.ok,false);assert.equal(attempts,1);assert.equal(commits,0);
           throw Error('saved_stake_review_refused');
         }
         assert.equal(status,200);assert.equal(reply.executionAuthority,'NONE');
         assert.equal(reply.tradingAuthorized,false);assert.equal(reply.releaseAuthorized,false);
         return reply;
       };
       const r=await invoke();
       assert.equal(released,1);assert.equal(discarded,false);assert.equal(attempts,1);
       assert.equal(verifications,2);assert.equal(commits,confirm===null?0:1);
       return {cents:r.cents,revision:r.revision,digest:r.previewDigest,recorded:r.reviewRecorded,authority:false};
     }catch(error:any){
       if(error.message==='review_outcome_unknown_no_retry'){
         assert.equal(released,1);assert(discarded);assert.equal(attempts,1);assert.equal(commits,1);
         // This dedicated test client has been evicted. Never return it for reuse.
         await c.end();all.splice(all.indexOf(c),1);throw error;
       }
       assert.equal(commits,0);assert(attempts<=1);
       if(error.message==='owner_arm_current_session_required'){assert.equal(released,0);return null}
       assert.equal(released,1);
       if(error.message==='saved_stake_review_refused')return null;
       throw error;
     }
  });
 const counts=async()=> (await setup.query(`SELECT (SELECT count(*)::int FROM fixture_guard.attested) sealed,
    (SELECT count(*)::int FROM private.strata_owner_saved_terms_v1) saved,
    (SELECT revision FROM public.strata_configured_stake) revision`)).rows[0];
 const unsealed=async(name:string,rev:number,confirmation:string|null=null,f:Fault={})=>{
   const before=await counts();
   assert.equal(await review(reviewer,rev,confirmation,f),null,name);
   assert.deepEqual(await counts(),before);pass(name);
 };
 await unsealed('no_backfill',1);
 let changed=await save(2001,1,{disconnect:true});
 assert.equal(changed?.ok,false);assert.deepEqual(await counts(),{saved:0,sealed:0,revision:1});pass('save_disconnect_rollback');
 changed=await save(2001,1);
 assert.equal(changed?.ok,true,'save_2001');assert.equal(changed.stakeRevision,2);
 assert.deepEqual(await counts(),{saved:1,sealed:0,revision:2});pass('api_save_2001_unsealed');
 const preview=await review(reviewer,2);assert.equal(preview?.cents,2001);assert.equal(preview.recorded,false);pass('preview_2001');
 const pin=preview.digest;
 for(const [name,opt] of Object.entries({other_owner:{owner:other},other_session:{session:other},shorter_session:{shorter:true},injected_owner:{badPayload:true},wrong_consent:{wrongConsent:true},
   aal1:{aal:'aal1'},expired:{expired:true},missing_session:{session:''},stale_revision:{revision:1},
   wrong_slot:{wrongSlot:true},wrong_binding:{binding:true},wrong_sha:{sha:'f'.repeat(40)},
   wrong_tree:{tree:'f'.repeat(40)},wrong_backend:{backend:'f'.repeat(64)},
   wrong_account:{account:'strata-account-'+'2'.repeat(24)},disconnect:{disconnect:true},wrong_cents:{amount:2503}}))
   await unsealed(name,2,pin,opt);
 await unsealed('wrong_preview',2,'f'.repeat(64));
 await unsealed('issuer_role_withdrawn_before_commit',2,pin,{changedRole:true});
 await unsealed('closed_owner_at_commit',2,pin,{closedBeforeCommit:true});
 await unsealed('issuer_scope_changed_at_commit',2,pin,{driftBeforeCommit:true});
 await unsealed('ambiguous_result_no_commit',2,pin,{ambiguous:true});
 for(const policyFault of ['strategy_parameter_set_id','strategy_parameter_hash','entry_policy_version','champion_selected_by','champion_selected_at'])
   await unsealed('rehash_drift_'+policyFault,2,pin,{policyFault});

 await setup.query("BEGIN; UPDATE private.strata_direct_review_custody_v1 SET revoked_at=clock_timestamp()");
 const held=review(reviewer,2,pin);
 let waiting=false;
 for(let tick=0;tick<75&&!waiting;tick++){
  await new Promise(r=>setTimeout(r,5));
  const row=(await setup.query("SELECT count(*)::int n FROM pg_locks WHERE pid=$1 AND NOT granted",[(reviewer as any).processID])).rows[0];
  waiting=row.n>0;
 }
 await setup.query('COMMIT');
 assert(waiting);assert.equal(await held,null);pass('revoke_during_locked_review');
 await unsealed('revoked_custody',2,pin);
 // New isolated scenario under bootstrap control. The application identities cannot do this.
 await setup.query('UPDATE private.strata_direct_review_custody_v1 SET revoked_at=NULL');
 const both=await Promise.all([review(reviewer,2,pin),review(reviewer2,2,pin)]);
 assert.equal(both.filter(r=>r?.recorded===true&&r?.authority===false).length,1);
 assert.deepEqual(await counts(),{saved:1,sealed:1,revision:2});pass('two_confirmations_one_attestation');
 await unsealed('spent_confirm',2,pin);
 await unsealed('spent_preview',2);
 assert.equal((await save(2001,2))?.unchanged,true);assert.deepEqual(await counts(),{saved:1,sealed:1,revision:2});
 pass('same_save_no_second_fact');
 for(const fault of ['origin','proxy','twice','external','low','unbound'] as const){
    const result=await privateRequest(savePort,saveBody,fault);
    assert.equal(result.status,fault==='low'?401:403);pass('private_save_denies_'+fault);
 }
 for(const bad of [{owner},{confirmation:null},{capitalBudgetCents:2502},{executionAuthority:true}]){
    assert.equal((await privateRequest(savePort,{...saveBody,...bad})).status,403);
 }
 assert.equal(ownerWrites,0);pass('private_save_no_identity_consent_amount_or_authority_injection');
 const result=await privateRequest(savePort,saveBody);
 assert.equal(ownerWrites,1);assert.equal(result.status,200);assert.equal(result.reply.revision,3);
 assert.equal(result.reply.reviewRecorded,false);assert.equal(result.reply.executionAuthority,'NONE');
 pass('api_save_2503');
 await unsealed('private_separate_login_rejected',3,null,{viaHttp:'other'});
 const next=await review(reviewer,3,null,{viaHttp:'none'});assert.equal(next?.cents,2503);assert.notEqual(next.digest,pin);
 pass('private_same_session_preview');
 await unsealed('prior_receipt_after_new_save',3,pin);
 const mutators=[
  ['epoch_change','UPDATE public.v13_production_account SET owner_control_epoch=owner_control_epoch+1','UPDATE public.v13_production_account SET owner_control_epoch=owner_control_epoch-1'],
  ['lease_change','UPDATE private.kalshi_account_worker_lease SET fencing_token=4','UPDATE private.kalshi_account_worker_lease SET fencing_token=3'],
  ['fee_change',"UPDATE public.v13_production_account SET fee_artifact_digest=repeat('f',64)","UPDATE public.v13_production_account SET fee_artifact_digest=repeat('a',64)"],
  ['policy_change',"UPDATE public.v13_live_money_policy SET max_quote_age_ms=max_quote_age_ms+1 WHERE state='APPROVED'","UPDATE public.v13_live_money_policy SET max_quote_age_ms=max_quote_age_ms-1 WHERE state='APPROVED'"],
  ['claimed','UPDATE private.kalshi_account_worker_lease SET arm_requested=true','UPDATE private.kalshi_account_worker_lease SET arm_requested=false']
 ];
 for(const [name,mutate,reset] of mutators){
    await setup.query(mutate);await unsealed(name!,3,next.digest);await setup.query(reset);
 }
 const final=await review(reviewer,3,next.digest,{viaHttp:'none'});assert.equal(final?.recorded,true);
 assert.deepEqual(await counts(),{saved:2,sealed:2,revision:3});pass('second_exact_revision_2503');
 assert.equal((await save(2017,3))?.stakeRevision,4);
 const unknown=await review(reviewer,4);assert.equal(unknown?.cents,2017);
 await assert.rejects(()=>review(reviewer2,4,unknown.digest,{amount:2017,lostAck:true}),/review_outcome_unknown_no_retry/);
 assert.deepEqual(await counts(),{saved:3,sealed:3,revision:4});pass('lost_ack_is_unknown_no_retry');
 const unchanged=(await setup.query(`SELECT NOT a.execution_enabled AND a.reserved_micros=0 AND a.cash_micros=50000000
  AND NOT w.arm_requested AND w.state='released' AND NOT EXISTS(
   SELECT FROM fixture_guard.attested t JOIN private.strata_owner_saved_terms_v1 x USING(nonce)
   WHERE t.execution_authority IS NOT FALSE OR x.execution_authority IS NOT FALSE
   OR t.save_xid<>x.save_xid OR x.save_xid::xid<>x.xmin OR t.attested_xid=t.save_xid)
  AND NOT EXISTS(SELECT FROM public.v13_production_intent)
  AND NOT EXISTS(SELECT FROM public.v13_production_position) AS ok FROM public.v13_production_account a
   JOIN private.kalshi_account_worker_lease w ON w.execution_account_id=a.id`)).rows;
 assert.deepEqual(unchanged,[{ok:true}]);pass('no_authority_or_orders_retained_save_xids');
 await assert.rejects(()=>setup.query('DELETE FROM fixture_guard.attested'),/saved_terms_append_only/);pass('immutable_seal');
 console.log(JSON.stringify({cases,passed:cases.length,pg:(await setup.query("SHOW server_version")).rows[0].server_version,
   originalSaveFacts:3,independentConfirmations:3,confirmedResponses:2,authority:false,transport:'Unix only',orders:0}));
}
main().catch(e=>{console.error('refused',e.code||'invalid_fixture',cases.length);process.exitCode=1})
 .finally(async()=>{for(const c of all)await c.end()});
