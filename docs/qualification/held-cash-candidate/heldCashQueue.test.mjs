// Entirely local signer and transaction doubles. Exercise both ends without
// a live credential, network port, remote account, mutable money, or real DB.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {EventEmitter} from 'node:events';
import {registerHooks} from 'node:module';
import {readFileSync} from 'node:fs';
import {digest} from '../../../artifacts/api-server/src/lib/v13-production/types.ts';
import {heldCashQueueHost} from './heldCashQueueHost.ts';

const id=randomUUID(),account='strata-account-'+'a'.repeat(24),sha='c'.repeat(40),fp='7'.repeat(64);
const scope=Object.freeze({runMode:true,custodyId:randomUUID(),binding:Object.freeze({
 mode:'OWNER_ONLY',issuerRevision:sha,issuerSourceDigest:'1'.repeat(64),serviceId:randomUUID()
})});
const p={readerLogin:'strata_api_login_20261125',readerSourceDigest:'a'.repeat(64)};
const session=Object.freeze({subject:id,account,sha,custody:scope.custodyId,issuerDigest:scope.binding.issuerSourceDigest,
 aal:'aal2',sessionDigest:'e'.repeat(64),expiresMs:Date.now()+120000});
const issue=changes=>Object.freeze({owner:id,account,sha,nonce:randomUUID(),priorRevision:'7',priorDigest:'d'.repeat(64),
 requestedAt:Date.now(),deadline:Date.now()+3000,...changes});
const env={NODE_ENV:'production',RAILWAY_GIT_BRANCH:'main',RAILWAY_GIT_COMMIT_SHA:sha,STRATA_DIRECT_HELD_CASH_SHA:sha,
 RAILWAY_PROJECT_ID:'e254aec8-5b93-4938-b344-1020d5f854b4',RAILWAY_ENVIRONMENT_ID:'76dec66a-693b-41b3-9a28-70278bad6a8f',
 RAILWAY_SERVICE_ID:'9a58fc83-23bb-470a-9b1d-4be1f7931348',RAILWAY_DEPLOYMENT_ID:randomUUID(),
 RAILWAY_GIT_REPO_OWNER:'PatentFiles',RAILWAY_GIT_REPO_NAME:'Strata-Backend',STRATA_EXECUTION_RUNTIME_ROLE:'CHAMPION',
 LIVE_EXECUTION_ENABLED:'false',V13_PRODUCTION_EXECUTION_ENABLED:'false',FORWARD_TEST_PRODUCTION_WORKER_ENABLED:'false'};
const initial=process.env;
test.beforeEach(()=>{process.env={...env}});
test.afterEach(()=>{process.env=initial});
const build={dirty:false,provenance:'git-at-build',tree:'a'.repeat(40),revision:sha,
 sourceSha256:p.readerSourceDigest,executionAuthority:'NONE'};
// Replace the signed reader and the ledger at their module boundaries, never
// inject test evidence through a production constructor or transport input.
const sources={
 'buildProvenance.ts':'export const BUILD_PROVENANCE='+JSON.stringify(build),
 'ownerArmContext.ts':'export const ownerArmFence=()=>null',
 'accountProductionSession.ts':'export const lockOwnedAccountPolicy=async()=>({policyHash:"b".repeat(64)})',
 'retainedZeroFillOrderEvidence.ts':'export const accountingSettlements=(h,s)=>h.prior?[...s.settlements,h.prior]:s.settlements',
 'neverPostedReleaseHistory.ts':'export const readNeverPostedReleaseHistory=async tx=>({historyDigest:tx.history,prior:tx.prior})',
 'ownerSignedExchangeReleaseProof.ts':'export const OWNER_SIGNED_PROOF_ACCOUNT_SQL="proof";export const prepareStoppedSignerProof=(id,db,expected)=>async(uid,client,captureMaintenanceFlat,captureCommissioningEvidence)=>client.inspect(uid,{captureMaintenanceFlat,captureCommissioningEvidence})',
 'ledger.ts':`export class ProductionLedger{
  constructor(db,accountId){this.db=db;this.accountId=accountId}
  async assertConservation(){}
  async finalAccountProof(){}
  async reconcileHeld(s,r,guard){return this.db.reconcile(this,s,r,guard)}
 }`
};
const hooks=registerHooks({
 resolve(name,context,next){
  if(context.parentURL?.endsWith('/heldCashQueueReader.ts')&&name.startsWith('.'))return next(name+'.ts',context);
  return next(name,context);
 },
 load(url,context,next){
  const source=sources[url.split('/').at(-1)];
  return source?{shortCircuit:true,format:'module',source}:next(url,context);
 }
});
const {startHeldCashQueue}=await import('../../../artifacts/api-server/src/lib/strata/heldCashQueueReader.ts');
hooks.deregister();

function database(fault){
 const hold={account:'1',lease:'3'},history='9'.repeat(64);
 const prior=['archive','prior-loss-conflict'].includes(fault)?{id:'prior-settlement'}:null;
 return {history,prior,reads:0,commits:0,attempts:0,
  a:{revision:'7',prior:'d'.repeat(64),observed:new Date(Date.now()-10000),cash:'30000000',lease:'1',epoch:'2',
    basis:'30000000',policy_id:'test',commissioning_digest:'1'.repeat(64),version:'1'},
  async query(sql,args){
   if(sql==='proof')return {rows:[{diagnostic_held:true,id:account,hold_revision:fault==='aba'?{}:hold}]};
   if(sql.includes('v13_production_event'))return {rows:prior?[{event_id:'settlement:'+prior.id,kind:'SETTLEMENT',
    digest:digest(prior),payload:prior,cash_delta_micros:'0',pnl_micros:fault==='archive'?'-1432200':'0'}]:
    fault==='event'?[{event_id:'unexpected'}]:[]};
   assert.match(sql,/NOT a.execution_enabled/);assert.match(sql,/w.state='released'/);
   assert.deepEqual(args,[account,id,fp,p.readerLogin]);
   return {rows:fault==='armed'?[]:[structuredClone(this.a)]};
  },
  async inspect(owner,x){
   assert.equal(owner,id);this.reads++;
   const at=Date.now()-(fault==='stale'?5500:0);
   const snapshot={observedAtMs:at,authenticated:true,complete:true,cashExact:true,unexplainedCashActivity:false,
     orders:[],fills:[],settlements:[],positions:[],cashMicros:this.a.cash};
   const e={account:{id:account,owner_id:id,key_fingerprint:fp,diagnostic_held:true,commissioned:true,execution_enabled:false,
    kill_switch:true,blocked_reason:null,cash_precision_verified:true,reserved_micros:'0',hold_revision:hold},
    initialFundingCandidate:false,snapshot,historyDigest:history};
   x.captureCommissioningEvidence(e);
   if(fault!=='missing')x.captureMaintenanceFlat({ownerId:id,accountId:account,fingerprint:fp,cashMicros:this.a.cash,
     historyDigest:history,observedAtMs:at,snapshotDigest:fault==='digest'?'0'.repeat(64):digest(snapshot)});
   if(fault==='history')this.history='5'.repeat(64);
   return {ok:true,observedAt:new Date(at).toISOString(),readOnly:true,signedExchangeReadAttempted:true,
    authenticatedExchangeFlat:fault!=='exposed',exchangeCashMatchesLedger:true,ordersSubmitted:false,
    tradingAuthorized:false,liveEligible:false,recordPersisted:false};
  },
  async reconcile(ledger,s,r,g){
   assert.deepEqual(s.settlements,[]);this.attempts++;
   const a={id:account,owner_user_id:id,revision:r,policy_id:'test',cash_micros:this.a.cash,reserved_micros:'0',
    blocked_reason:null,owner_held_policy:{name:'HOLD_TO_SETTLEMENT_V1',accountId:account,ownerId:id,policyId:'test',policyHash:'b'.repeat(64)}};
   assert.ok(g.now()<g.deadlineMs);await g.lock(this,a);await ledger.verifyOwnerHeldPolicy(a,this);
   const old=this.a;
   this.a={...this.a,revision:String(BigInt(r)+1n),observed:new Date(s.observedAtMs),prior:digest(s)};
   if(fault==='changed')this.a.cash='1';
   try{await g.beforeCommit(this,a)}catch(e){this.a=old;throw e}
   this.commits++;
   if(fault==='uncertain')throw Error('test uncertain response');
   return {receiptId:randomUUID(),observationId:randomUUID(),accountId:account,revision:this.a.revision,financialDigest:'1'.repeat(64)};
  }
 };
}

function reader(fault,changes={}){
 const db=database(fault),c=new EventEmitter(),answers=[],claims=[];
 let releases=0;
 let row={nonce:randomUUID(),custody:scope.custodyId,subject:id,account,issuer_sha:sha,
   issuer_source:scope.binding.issuerSourceDigest,fingerprint:fp,phase:'confirm',
   prior_revision:'7',prior_digest:'d'.repeat(64),request_ms:String(Date.now()-5),deadline_ms:String(Date.now()+10000),...changes};
 c.getTransactionStatus=()=>'I';
 c.release=discard=>{assert.equal(discard,true);releases++};
 c.query=async(sql,args)=>{
  if(sql.startsWith('SELECT session_user='))return {rowCount:1,rows:[{ready:fault!=='role'}]};
  if(sql.includes('set_config')){assert.deepEqual(args,['strata-cash:'+env.RAILWAY_DEPLOYMENT_ID]);return {}}
  if(sql==='LISTEN strata_held_cash_v1')return {};
  if(sql.includes('WITH pending AS MATERIALIZED')){
   assert.deepEqual(args,[sha,env.RAILWAY_DEPLOYMENT_ID]);
   assert.match(sql,/INSERT INTO private.strata_held_cash_claim_v1/);
   if(!row)return {rows:[]};
   claims.push(row.nonce);
   const local=row;row=null;return {rows:[local]};
  }
  assert.match(sql,/^INSERT INTO private.strata_held_cash_reply_v1/);
  answers.push(args);
  return {rowCount:1};
 };
 db.connect=async()=>c;
 db.end=async()=>{};
 return {claims,answers,db,releases:()=>releases,open:()=>db,
  signal:(payload='')=>c.emit('notification',{channel:'strata_held_cash_v1',payload}),
  next:()=>{row={nonce:randomUUID(),custody:scope.custodyId,subject:id,account,issuer_sha:sha,
    issuer_source:scope.binding.issuerSourceDigest,fingerprint:fp,phase:'confirm',prior_revision:db.a.revision,
    prior_digest:db.a.prior,request_ms:String(Date.now()-5),deadline_ms:String(Date.now()+10000)}}};
}
const turn=()=>new Promise(ok=>setImmediate(ok));
test('claim once, verify flat cash, bind matching receipts to different fresh reads',async()=>{
 const r=reader('archive',{phase:'preview',prior_revision:null,prior_digest:null});
 const {close}=await startHeldCashQueue(r.open);
 r.signal('account input');await turn();assert.equal(r.claims.length,0);
 r.signal();r.signal();await turn();
 assert.deepEqual(r.answers,[[r.claims[0],'7','8',r.db.a.observed.getTime(),r.db.a.prior,'30000000']]);
 await new Promise(ok=>setTimeout(ok,5));
 r.next();r.signal();await turn();await close();await close();
 assert.equal(r.releases(),1);assert.equal(r.db.reads,2);assert.equal(r.db.commits,2);
 assert.equal(new Set(r.claims).size,2);assert.equal(r.answers.length,2);
 assert.notEqual(r.answers[0][4],r.answers[1][4]);
 assert.deepEqual(r.answers[1],[r.claims[1],'8','9',r.db.a.observed.getTime(),r.db.a.prior,'30000000']);
});
test('no execution context, foreign build, disabled guard, unsafe TLS or wrong DB profile',async()=>{
 for(const change of [{STRATA_DIRECT_HELD_CASH_SHA:''},{LIVE_EXECUTION_ENABLED:'true'},
  {RAILWAY_SERVICE_ID:randomUUID()},{NODE_TLS_REJECT_UNAUTHORIZED:'0'},{RAILWAY_GIT_BRANCH:'branch'}]){
  process.env={...env,...change};let opens=0;
  await assert.rejects(startHeldCashQueue(()=>{opens++}));assert.equal(opens,0);
 }
 process.env={...env};
 const r=reader('role');
 await assert.rejects(startHeldCashQueue(r.open));assert.equal(r.releases(),1);
});
test('no reply on invalid context, stale or changed evidence, race, unsafe account or uncertain commit',async()=>{
 for(const [fault,changes] of [
   ['wrong release',{issuer_sha:'f'.repeat(40)}],['deadline',{deadline_ms:'1'}],
   ['wrong revision',{prior_revision:'6'}],['replayed',{prior_digest:'f'.repeat(64)}],
   ...['missing','digest','history','exposed','stale','event','armed','aba','prior-loss-conflict','changed','uncertain'].map(f=>[f,{}])
 ]){
  const r=reader(fault,changes),{close}=await startHeldCashQueue(r.open);
  r.signal();r.signal();await turn();await close();
  assert.equal(r.answers.length,0,fault);assert.equal(r.claims.length,1,fault);
  assert.equal(r.db.commits,fault==='uncertain'?1:0,fault);assert.ok(r.db.reads<=1);
 }
});
function issuer(change={},ambiguous=false){
 process.env.RAILWAY_SERVICE_ID=scope.binding.serviceId;
 const submissions=[];
 const db={async connect(){
  return {release(){},async query(sql,args){
   if(sql.includes('pg_stat_ssl'))return {rows:[{ready:true}]};
   assert.match(sql,/^SELECT private.strata_held_cash_queue_v1/);
   const input=JSON.parse(args[4]);
   assert.equal(input.sessionDigest,session.sessionDigest);
   assert.deepEqual(args.slice(0,4),[session.custody,JSON.stringify(scope.binding),id,account]);
   if(input.action!=='read'){
    submissions.push(input);
    if(ambiguous)throw Error('uncertain delivery');
    return {rows:[{result:{pending:true,nonce:input.nonce,deadline:input.deadline}}]};
   }
   assert.equal(input.nonce,submissions.at(-1).nonce);
   return {rows:[{result:{owner:id,account,sha,nonce:input.nonce,priorRevision:'7',accountRevision:'8',
    signedCashDigest:'b'.repeat(64),signedAt:Date.now(),cashMicros:'30000000',reservedMicros:'0',flat:true,...change}}]};
  }};
 }};
 return {submissions,host:heldCashQueueHost(db,scope)};
}
test('private issuer uses a fresh request per session-bound preview and confirmation',async()=>{
 const {host,submissions}=issuer();
 await host.refreshPreview(session);
 const q=issue(),response=await host.refresh(session,q);
 assert.equal(response.nonce,q.nonce);assert.equal(response.signedCashDigest,'b'.repeat(64));
 assert.equal(submissions[0].action,'preview');assert.equal(submissions[1].action,'confirm');
 assert.notEqual(submissions[0].nonce,submissions[1].nonce);
 assert.equal(submissions[1].priorDigest,q.priorDigest);
});
test('issuer rejects expired sessions, wrong account, ambiguous submission and changed readback',async()=>{
 const x=issuer({},true);
 await assert.rejects(x.host.refresh(session,issue({owner:randomUUID()})));
 await assert.rejects(x.host.refreshPreview(Object.freeze({...session,expiresMs:0})));
 await assert.rejects(x.host.refreshPreview(Object.freeze({...session,aal:'aal1'})));
 assert.equal(x.submissions.length,0);
 await assert.rejects(x.host.refreshPreview(session));assert.equal(x.submissions.length,1);
 for(const change of [{nonce:randomUUID()},{account:'foreign'},{signedAt:0},{accountRevision:'9'},
   {signedCashDigest:'d'.repeat(64)},{reservedMicros:'1'},{tradingAuthorized:true}]){
  await assert.rejects(issuer(change).host.refresh(session,issue()));
 }
});
test('single pinned queue gate, no session, custody, policy or order rights for the reader',()=>{
 const load=name=>readFileSync(new URL(name,import.meta.url),'utf8');
 const sql=load('heldCashQueue.review.sql'),hash=createHash('sha256').update(sql.split('$cash$')[1]).digest('hex');
 for(const src of [sql,load('heldCashQueueHost.ts'),load('../../../artifacts/api-server/src/lib/strata/heldCashQueueReader.ts'),
  load('../../../artifacts/api-server/src/direct-review/heldGatePreflight.ts')])assert.ok(src.includes(hash));
 assert.match(sql,/session_digest=session_hash/);
 assert.match(sql,/a\.evidence_digest=strata_held_cash_reply_v1\.cash_digest/);
 assert.match(sql,/a\.kill_switch AND NOT a\.execution_enabled/);
 const grants=sql.split(';').filter(x=>/GRANT .* TO strata_api_login_20261125/.test(x));
 assert.equal(grants.length,3);
 for(const grant of grants)assert.doesNotMatch(grant,/session_digest|EXECUTE|UPDATE|DELETE|WITH GRANT OPTION|public\./);
 assert.doesNotMatch(load('heldCashQueueHost.ts'),/ownerSignedExchangeReleaseProof|heldCashQueueReader|DATABASE_URL|privateKey/);
});
