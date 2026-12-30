// Disposable review only. This exercises the existing inert V3 stage schema.
// No production mount, owner approval, V3 policy, run permission or live SQL.
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import type {Client} from 'pg';
import {SignJWT} from 'jose';
import {authenticatedArmSession,createStrataAccess} from '../../../../artifacts/api-server/src/lib/strata/supabaseAuth';
import {previewHeldTerms,recheckHeldFixture} from '../../../../artifacts/api-server/src/direct-review/heldStakePreview';
import type {Diagnostic} from '../../../../artifacts/api-server/src/lib/strata/directRoundingReviewEvidence';

type Preview=Awaited<ReturnType<typeof previewHeldTerms>>;
type Trust=Parameters<typeof previewHeldTerms>[1];
type Amount={stakeCents:number;expectedRevision:number;accountId:string};
const staged="private.strata_champion_flex_staged_receipt_v3";
const action='STAGE_HELD_TERMS_REVIEW_ONLY_V3';
const cashAction='STAGE_HELD_CASH_REVIEW_ONLY_V4';
const cashFields=(stakeCents:number)=>({
 presetId:'strata-cash-all-in-allocation-100pct-v1',presetRevision:1,capitalBudgetCents:stakeCents,
});
const fail=(code:string):never=>{throw new Error(code)};
const eligible=async(c:Client)=>{
 const e=process.env;
 if(e.NODE_ENV!=='test'||e.STRATA_OFFLINE_ORDERS_DISABLED!=='true'||e.LIVE_EXECUTION_ENABLED!=='false'||
    e.V13_PRODUCTION_EXECUTION_ENABLED!=='false'||e.RAILWAY_SERVICE_ID||e.DATABASE_URL||e.SUPABASE_URL!=='https://synthetic.invalid')
   fail('isolated_only');
 const {rows}=await c.query(`SELECT 1 WHERE current_database()='postgres' AND session_user='fixture_setup'
   AND current_user=session_user AND current_setting('session_replication_role')='origin'
   AND inet_server_addr() IS NULL AND inet_client_addr() IS NULL AND current_setting('listen_addresses')=''
   AND current_setting('unix_socket_directories') ~ '^/private/tmp/flex611[.][A-Za-z0-9]{8}$'
   AND current_setting('server_version_num')::int/10000=17 AND (SELECT count(*) FROM public.v13_production_account)=1
   AND NOT EXISTS(SELECT FROM pg_roles WHERE rolname IN ('strata_direct_flex_run_service','strata_champion_flex_run_issuer'))
   AND to_regclass('private.strata_champion_flex_transition_v3') IS NULL
   AND to_regclass('private.strata_champion_flex_active_run_v3') IS NULL`);
 if(rows.length!==1)fail('isolated_only');
};
const stage=async(c:Client,owner:string,original:Preview,body:Record<string,unknown>,trust:Trust,diag:Diagnostic)=>{
 const cash=original.contract==='PREVIEW_ONLY_HELD_CHAMPION_CASH_V4';
 const keys=cash?'accountId,action,capitalBudgetCents,expectedRevision,nonce,presetId,presetRevision,previewDigest,stakeCents':
   'accountId,action,expectedRevision,nonce,previewDigest,stakeCents';
 if(!body||Object.getPrototypeOf(body)!==Object.prototype||Object.keys(body).sort().join(',')!==keys||
    body.action!==(cash?cashAction:action)||
    (cash&&(body.capitalBudgetCents!==body.stakeCents||body.presetRevision!==1||
       body.presetId!=='strata-cash-all-in-allocation-100pct-v1'))||body.nonce!==original.nonce||body.previewDigest!==original.previewDigest||
    body.expectedRevision!==original.previousRevision||body.stakeCents!==original.proposed.stakeCents||
    body.accountId!=='strata-account-'+'1'.repeat(24)||owner!=='11111111-1111-4111-8111-111111111111')
   return fail('review_changed');
 const {accountId,stakeCents,expectedRevision}=body;
 const current=authenticatedArmSession(owner);
 const active=()=>{
  const x=authenticatedArmSession(owner);
  if(x.digest!==current.digest||x.expires!==current.expires||Date.now()>=original.validBeforeMs)
    fail('review_session_ended');
 };
 await eligible(c);
 active();
 await c.query('BEGIN ISOLATION LEVEL READ COMMITTED');
 let committing=false;
 try{
   await c.query("SET LOCAL lock_timeout='700ms';SET LOCAL statement_timeout='1200ms';SET LOCAL search_path=pg_catalog");
   const one=async(sql:string,params:unknown[])=>{
     const q=await c.query(sql,params);
     if(q.rows.length!==1) return fail('review_scope_changed');
     return q.rows[0];
   };
   // Same account-first order as V2. No flag change. A standing enabled
   // control is incompatible, even with a released lease.
   const a=await one(`SELECT policy_id FROM public.v13_production_account
     WHERE id=$1 AND owner_user_id=$2 AND kill_switch AND NOT execution_enabled
       AND reserved_micros=0 AND blocked_reason IS NULL FOR UPDATE`,[accountId,owner]);
   await one('SELECT 1 FROM private.strata_direct_review_custody_v1 WHERE id=$1 AND account_id=$2 FOR SHARE',[trust.custody,accountId]);
   await one('SELECT 1 FROM private.strata_runtime_auth_user_v1 WHERE id=$1 FOR SHARE',[owner]);
   const credentials=await c.query(`SELECT 1 FROM private.kalshi_connection_credentials
     WHERE owner_user_id=$1 AND revoked_at IS NULL AND role IN ('verification','restricted_execution') ORDER BY id FOR SHARE`,[owner]);
   if(credentials.rowCount!==2)fail('review_scope_changed');
   await one('SELECT 1 FROM public.strata_configured_stake WHERE execution_account_id=$1 AND revision=$2 FOR SHARE',[accountId,expectedRevision]);
   await one('SELECT 1 FROM public.v13_live_money_policy WHERE id=$1 AND execution_account_id=$2 FOR UPDATE',[a.policy_id,accountId]);
   // FOR UPDATE (not NO KEY UPDATE) conflicts with the FK key-share lock
   // taken by a concurrent V2 revocation. Read the security barrier anew
   // in the following statement, after the row lock has been acquired.
   await one('SELECT 1 FROM private.strata_class_review_v2 WHERE policy_id=$1 AND owner_id=$2 FOR UPDATE',[a.policy_id,owner]);
   await one('SELECT 1 FROM private.kalshi_account_worker_lease WHERE execution_account_id=$1 AND owner_user_id=$2 FOR SHARE',[accountId,owner]);
   await c.query('SELECT pg_advisory_xact_lock_shared(1958371201,1)');
   await c.query(`SELECT 1 FROM private.strata_durable_owner_fee_model m
      JOIN private.strata_durable_owner_fee_state ds ON ds.model_id=m.model_id
      WHERE m.owner_user_id=$1 AND m.execution_account_id=$2 ORDER BY m.model_id FOR SHARE OF m,ds`,[owner,accountId]);
   const validate=()=>recheckHeldFixture({query:(q,p)=>c.query(q,p)},trust,owner,
      {accountId,expectedRevision,stakeCents,...(cash?cashFields(original.proposed.stakeCents):{})},diag,original);
   const r=await validate();
   active();
   const values=[original.nonce,owner,accountId,trust.revision,r.priorPolicy,r.priorHash,stakeCents,
     expectedRevision,r.epoch,trust.custody,current.digest,original.previewDigest,original.proposed.feeSource,
     original.issuedAtMs,original.validBeforeMs];
   const saved=await one(`INSERT INTO ${staged} (nonce,owner_user_id,execution_account_id,release_sha,previous_policy_id,
     previous_policy_hash,stake_cents,configured_stake_revision,control_epoch,custody_id,owner_session_digest,
     challenge_digest,fee_artifact_digest,accepted_at,execution_authority)
     SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,clock_timestamp(),false
     WHERE extract(epoch FROM clock_timestamp())*1000 >= $14 AND extract(epoch FROM clock_timestamp())*1000 < $15
       AND NOT EXISTS (SELECT 1 FROM ${staged} WHERE execution_account_id=$3 AND previous_policy_id=$5
         AND configured_stake_revision=$8 AND control_epoch=$9)
     ON CONFLICT DO NOTHING RETURNING execution_authority,transition_xid=pg_current_xact_id() AS same_tx`,values);
   if(saved.execution_authority!==false||saved.same_tx!==true)fail('untrusted_stage');
   await validate();
   await one(`SELECT 1 FROM ${staged} WHERE nonce=$1 AND owner_user_id=$2 AND execution_account_id=$3 AND release_sha=$4
     AND previous_policy_id=$5 AND previous_policy_hash=$6 AND stake_cents=$7 AND configured_stake_revision=$8
     AND control_epoch=$9 AND custody_id=$10 AND owner_session_digest=$11 AND challenge_digest=$12 AND fee_artifact_digest=$13
     AND extract(epoch FROM accepted_at)*1000 >= $14 AND extract(epoch FROM clock_timestamp())*1000 < $15
     AND accepted_at<=clock_timestamp() AND NOT execution_authority AND transition_xid=pg_current_xact_id()`,values);
   active();
   committing=true;
   await c.query('COMMIT');
   return Object.freeze({staged:true,ownerDecisionRequired:true,executionAuthority:false,policyChanged:false});
 }catch(e){
   if(committing)return fail('ambiguous_stage_do_not_retry');
   await c.query('ROLLBACK');
   throw e;
 }
};

type Context={
 setup:Client;api:Client;connect:()=>Promise<Client>;access:ReturnType<typeof createStrataAccess>;
 keys:{privateKey:Parameters<SignJWT['sign']>[0]};expires:number;diagnostic:Diagnostic;trust:Trust;
 input:Amount;session:string;owner:string;other:string;origin:string;
 inspect:(x?:Amount)=>Promise<Preview>;snapshot:()=>Promise<string>;prior:string;
 pass:(s:string)=>void;decision:string;
};
export async function exerciseBinding(x:Context){
 const {setup,api,connect,access,keys,expires,diagnostic,trust,input,session,owner,other,origin,inspect,snapshot,prior,pass,decision}=x;
 const a=await connect(),b=await connect(),competitor=await connect();
 const count=async()=>Number((await setup.query('SELECT count(*) n FROM '+staged)).rows[0].n);
 const original=await inspect();
 const flags=(await setup.query(`SELECT a.execution_enabled,a.kill_switch,w.account_kill,w.state,
   (NOT a.kill_switch AND NOT a.execution_enabled) AS eligible_614 FROM public.v13_production_account a
   JOIN private.kalshi_account_worker_lease w ON w.execution_account_id=a.id`)).rows[0];
 assert.deepEqual(flags,{execution_enabled:false,kill_switch:true,account_kill:false,state:'released',eligible_614:false});
 pass('released_killed_unmodified_v1_save_cannot_apply');
 await assert.rejects(()=>api.query('SELECT * FROM '+staged),(e:any)=>e.code==='42501');
 pass('ordinary_api_has_no_inert_stage_access');
 const request=(p:Preview)=>({accountId:input.accountId,action,expectedRevision:p.previousRevision,
   ...(p.contract==='PREVIEW_ONLY_HELD_CHAMPION_CASH_V4'?{...cashFields(p.proposed.stakeCents),action:cashAction}:{}),
   stakeCents:p.proposed.stakeCents,previewDigest:p.previewDigest,nonce:p.nonce});
 const attempt=async(p=original,c=a,override:Record<string,unknown>={},subject=owner,sid=session,
   fault:'none'|'after-insert'|'after-commit'='none',pins=trust)=>{
  const jwt=await new SignJWT({role:'authenticated',aal:'aal2',session_id:sid}).setProtectedHeader({alg:'ES256'})
    .setSubject(subject).setIssuer(origin+'/auth/v1').setAudience('authenticated').setExpirationTime(expires).sign(keys.privateKey);
  const requestObject={header:()=> 'Bearer '+jwt,socket:{destroyed:false},aborted:false};
  const res=Object.assign(new EventEmitter(),{locals:{} as any});
  let job:Promise<Awaited<ReturnType<typeof stage>>>|undefined;
  let observed=false;
  const connection=fault==='none'?c:new Proxy(c,{get(target,k){
   if(k!=='query')return Reflect.get(target,k);
   return async(q:string,params?:unknown[])=>{
     const result=await target.query(q,params);
     if(fault==='after-insert'&&q.startsWith('INSERT INTO '+staged)&&result.rowCount===1){observed=true;res.emit('close');}
     if(fault==='after-commit'&&q==='COMMIT'){observed=true;throw Error('synthetic_connection_closed');}
     return result;
   };
  }});
  try{
    await access.requireUser(requestObject as any,res as any,()=>{
     job=stage(connection,res.locals.strata.subject,p,{...request(p),...override},pins,diagnostic);
    });
    assert(job);return await job;
  }finally{res.emit('close');if(fault!=='none')assert(observed,'expected selected fault boundary');}
 };
 if(process.argv[3]==='cash-binding'){
   const selection={...input,...cashFields(4501),stakeCents:4501};
   const picked=await inspect(selection);
   assert.equal(picked.proposed.capitalCents,4501);
   assert.equal(picked.contract,'PREVIEW_ONLY_HELD_CHAMPION_CASH_V4');
   for(const override of [{action},{capitalBudgetCents:4500},{presetRevision:2},
      {presetId:'strata-cash-all-in-allocation-50pct-v1'},{previewDigest:original.previewDigest},
      {expectedRevision:2},{stakeCents:4502,capitalBudgetCents:4502}]){
     await assert.rejects(()=>attempt(picked,a,override),/review_changed/);
   }
   assert.equal(await count(),0);pass('cash_stage_exact_request_and_challenge');
   const both=await Promise.allSettled([attempt(picked,a),attempt(picked,b)]);
   assert.equal(both.filter(r=>r.status==='fulfilled').length,1);
   const lost=both.find(r=>r.status==='rejected');
   assert(lost&&lost.status==='rejected'&&/review_scope_changed/.test(lost.reason.message));
   const entry=(await setup.query('SELECT * FROM '+staged)).rows;
   assert.equal(entry.length,1);assert.equal(entry[0].stake_cents,4501);
   assert.equal(entry[0].execution_authority,false);
   assert.equal(entry[0].challenge_digest,picked.previewDigest);
   assert.equal(entry[0].owner_session_digest,createSessionDigest(owner,origin,session));
   assert.equal(entry[0].nonce,picked.nonce);
   assert.equal(await snapshot(),prior);
   pass('concurrent_stage_exactly_one_4501_no_permission_or_order');
   return;
 }
 if(process.argv[3]==='binding-positive'){
   const picked=await inspect({...input,stakeCents:2001});
   const result=await attempt(picked);
   assert.deepEqual(result,{staged:true,ownerDecisionRequired:true,executionAuthority:false,policyChanged:false});
   const entry=(await setup.query('SELECT * FROM '+staged)).rows;
   assert.equal(entry.length,1);
   assert.equal(entry[0].stake_cents,2001);assert.equal(entry[0].nonce,picked.nonce);
   assert.equal(entry[0].execution_authority,false);assert.equal(entry[0].challenge_digest,picked.previewDigest);
   assert.equal(Number(entry[0].configured_stake_revision),1);assert.equal(entry[0].owner_session_digest,createSessionDigest(owner,origin,session));
   assert.equal(await snapshot(),prior);
   pass('confirmed_stage_only_2001_no_consent_policy_fee_or_control_write');
   return;
 }
 const deny=async(label:string,task:Promise<unknown>,pattern=/held_terms_unverified|review_changed|review_scope_changed/)=>{
   await assert.rejects(task,pattern);pass(label);
 };
 await deny('old_v2_not_review',attempt(original,a,{action:'APPROVE_CHAMPION_CEILING_V2_WITH_HOLD'}));
 await deny('prior_digest_refused',attempt(original,a,{previewDigest:decision}));
 await deny('no_amount_substitution',attempt(original,a,{stakeCents:2001}));
 await deny('wrong_revision',attempt(original,a,{expectedRevision:2}));
 await deny('wrong_owner',attempt(original,a,{},other));
 await deny('wrong_session',attempt(original,a,{},owner,other));
 await deny('untrusted_previews_refused',attempt({...original}));
 await deny('stale_source',attempt(original,a,{},owner,session,'none',{...trust,tree:'f'.repeat(40)}));
 await deny('post_insert_disconnect_rolled_back',attempt(original,a,{},owner,session,'after-insert'),/owner_arm_current_session_required/);
 assert.equal(await count(),0);assert.equal(await snapshot(),prior);pass('no_durable_change_on_denial');
 const waitForLock=async(c:Client,locker:Client,promise:Promise<unknown>)=>{
   const lockPid=(locker as any).processID,clientPid=(c as any).processID;
   const end=performance.now()+360;
   while(performance.now()<end){
     const r=await setup.query('SELECT $1::int=ANY(pg_blocking_pids($2::int)) stalled',[lockPid,clientPid]);
     if(r.rows[0].stalled===true){await locker.query('COMMIT');return;}
     await new Promise(resolve=>setTimeout(resolve,3));
   }
   await locker.query('ROLLBACK');await promise.catch(()=>{});assert.fail('lock was not observed');
 };
 const race=async(label:string,p:Preview,sql:string,expected:RegExp)=>{
   await competitor.query('BEGIN');await competitor.query(sql);
   const rejected=deny(label,attempt(p),expected);
   void rejected.catch(()=>{});
   try{await waitForLock(a,competitor,rejected);}finally{await rejected;}
 };
 await race('evidence_race_under_account_lock',original,
   "UPDATE public.v13_production_account SET evidence_digest=repeat('3',64),revision=revision+1",/held_terms_unverified/);
 const second=await inspect();
 await race('revision_race_under_stake_lock',second,
   'UPDATE public.strata_configured_stake SET revision=revision+1',/review_scope_changed/);
 const updated={...input,expectedRevision:2};
 const baseline=await snapshot();
 const p=await inspect(updated),alt=await inspect({...updated,stakeCents:2001});
 // Hold the first transaction open after the insert. A second connection
 // must wait at the existing account fence, then decline the other stake.
 let blocked!:()=>void;
 const available=new Promise<void>(r=>blocked=r);
 let unblock!:()=>void;
 const gate=new Promise<void>(r=>unblock=r);
 const proxy=new Proxy(a,{get(target,k){
   if(k!=='query')return Reflect.get(target,k);
   return async(q:string,params?:unknown[])=>{
    const result=await target.query(q,params);
    if(q.startsWith('INSERT INTO '+staged)&&result.rowCount===1){blocked();await gate;}
    return result;
   };
 }});
 const winner=deny('ambiguous_commit_no_retry',attempt(p,proxy,{},owner,session,'after-commit'),/ambiguous_stage_do_not_retry/);
 try{
   await Promise.race([available,winner.then(()=>fail('missing_stage'))]);
   const secondSubmit=deny('competing_amount_refused',attempt(alt,b),/review_scope_changed/);
   void secondSubmit.catch(()=>{});
   const end=performance.now()+350;
   let waiting=false;
   while(performance.now()<end&&!waiting){
     waiting=(await setup.query('SELECT $1::int=ANY(pg_blocking_pids($2::int)) w',
       [(a as any).processID,(b as any).processID])).rows[0].w;
     if(!waiting)await new Promise(resolve=>setTimeout(resolve,3));
   }
   unblock();await Promise.all([winner,secondSubmit]);assert(waiting);pass('competing_claim_observed_blocking');
 }finally{unblock();}
 assert.equal(await count(),1);
 const row=(await setup.query('SELECT * FROM '+staged)).rows[0];
 assert.equal(row.nonce,p.nonce);assert.equal(row.stake_cents,2503);assert.equal(row.challenge_digest,p.previewDigest);
 assert.equal(Number(row.configured_stake_revision),2);assert.equal(row.execution_authority,false);
 assert.equal(row.owner_user_id,owner);assert.equal(row.execution_account_id,input.accountId);
 assert.equal(row.release_sha,trust.revision);assert.equal(row.custody_id,trust.custody);
 assert.equal(row.owner_session_digest,createSessionDigest(owner,origin,session));
 pass('single_2503_review_retained_exact_revision_and_aal2');
 await deny('duplicate_cannot_obtain_second_stage',attempt(p),/review_scope_changed/);
 await assert.rejects(()=>setup.query('UPDATE '+staged+' SET stake_cents=2001'),/immutable_class_receipt/);
 pass('staged_review_immutable');
 const last=await inspect(updated);
 await race('concurrent_v2_revocation_under_receipt_fk',last,`INSERT INTO private.strata_class_revocation_v2
    SELECT policy_id,owner_id,repeat('e',64),jsonb_build_object('owner',owner_id,'previous',policy_id,'aal','aal2',
      'confirmation','REVOKE_CHAMPION_CEILING_V2_KEEP_HOLD'),now() FROM private.strata_class_review_v2`,/held_terms_unverified/);
 assert.equal(await snapshot(),baseline);
 assert.equal(await count(),1);
 assert.equal((await setup.query('SELECT count(*)::int n FROM private.strata_current_class_v2')).rows[0].n,0);
 pass('no_new_policy_fee_lease_or_execution_authority');
}
import {createHash} from 'node:crypto';
function createSessionDigest(owner:string,origin:string,session:string){
 return createHash('sha256').update(JSON.stringify([owner,origin+'/auth/v1',session])).digest('hex');
}
