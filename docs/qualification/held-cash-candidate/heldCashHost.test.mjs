// Synthetic reader, ledger, and TLS stream doubles only. No network, auth
// service, signing material, money, account, browser or real DB.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {EventEmitter} from 'node:events';
import {TLSSocket} from 'node:tls';
import {registerHooks} from 'node:module';
import {digest} from '../../../artifacts/api-server/src/lib/v13-production/types.ts';
import {heldCashHost,request,readback} from './heldCashHost.ts';

const id=randomUUID(),account='strata-account-'+'a'.repeat(24),sha='c'.repeat(40),fp='7'.repeat(64);
const scope=Object.freeze({runMode:true,custodyId:randomUUID(),binding:Object.freeze({
 mode:'OWNER_ONLY',issuerRevision:sha,issuerSourceDigest:'1'.repeat(64),
 projectId:randomUUID(),environmentId:randomUUID(),serviceId:randomUUID()
})});
const hash=x=>createHash('sha256').update(x).digest('hex');
const p=Object.freeze({scope,owner:id,account,executionFingerprint:fp,approvalCert:hash('approval'),readerCert:hash('reader'),
 validUntil:Date.now()+120000,readerService:randomUUID(),readerLogin:'test_restricted_reader',readerSourceDigest:'f'.repeat(64)});
const session=Object.freeze({subject:id,account,sha,custody:scope.custodyId,issuerDigest:scope.binding.issuerSourceDigest,
 aal:'aal2',sessionDigest:'e'.repeat(64),expiresMs:p.validUntil});
function q(){return {action:'confirm',owner:id,account,sha,custody:scope.custodyId,
 issuerDigest:session.issuerDigest,nonce:randomUUID(),priorRevision:'7',priorDigest:'d'.repeat(64),
 requestedAt:Date.now(),deadline:Date.now()+3000}}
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
 'ownerSignedExchangeReleaseProof.ts':'export const OWNER_SIGNED_PROOF_ACCOUNT_SQL="proof";export const inspectOwnerSignedExchangeReleaseProof=(id,x)=>x.db.inspect(id,x)',
 'ledger.ts':`export class ProductionLedger{
  constructor(db,accountId){this.db=db;this.accountId=accountId}
  async assertConservation(){}
  async finalAccountProof(){}
  async reconcileHeld(s,r,guard){return this.db.reconcile(this,s,r,guard)}
 }`
};
const hooks=registerHooks({load(url,context,next){
 const source=sources[url.split('/').at(-1)];
 return source?{shortCircuit:true,format:'module',source}:next(url,context);
}});
const {heldCashReader}=await import('./heldCashReader.ts');
hooks.deregister();
const environment={NODE_ENV:'production',RAILWAY_GIT_BRANCH:'main',RAILWAY_GIT_COMMIT_SHA:sha,
 RAILWAY_PROJECT_ID:scope.binding.projectId,RAILWAY_ENVIRONMENT_ID:scope.binding.environmentId,
 RAILWAY_SERVICE_ID:p.readerService,LIVE_EXECUTION_ENABLED:'false',V13_PRODUCTION_EXECUTION_ENABLED:'false',
 FORWARD_TEST_PRODUCTION_WORKER_ENABLED:'false'};
const initial=process.env;
test.before(()=>{process.env={...environment}});
test.after(()=>{process.env=initial});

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
function socket(name,peer){
 const s=Object.create(TLSSocket.prototype);
 EventEmitter.call(s);
 const props={authorized:true,encrypted:true,alpnProtocol:'strata-held-cash-v1',getProtocol:()=>'TLSv1.3',
  readable:true,writable:true,destroyed:false,getX509Certificate:()=>({raw:Buffer.from(name)}),
  getPeerCertificate:()=>({raw:Buffer.from(peer)}),on:EventEmitter.prototype.on,
  once:EventEmitter.prototype.once,emit:EventEmitter.prototype.emit,
  destroy(){this.destroyed=true;setImmediate(()=>this.other.emit('close'))},
  write(value,done){
   if(name==='approval'){
    assert.ok(!value.toString().includes(session.sessionDigest));
    assert.ok(!value.toString().includes('Bearer'));
   }
   setImmediate(()=>{this.other.emit('data',value.subarray(0,4));this.other.emit('data',value.subarray(4));done()});
  }};
 for(const [k,value] of Object.entries(props))Object.defineProperty(s,k,{value,writable:true});
 return s;
}
function setup(fault){
 const db=database(fault),server=heldCashReader(db,p);
 let calls=0;
 const host=heldCashHost(p,async()=>false,async()=>{
  calls++;
  const a=socket('approval',fault==='pin'?'wrong':'reader'),r=socket('reader','approval');
  a.other=r;r.other=a;
  if(fault==='untrusted')a.authorized=false;
  void server(r).catch(()=>{});
  return a;
 });
 return {host,db,calls:()=>calls};
}
test('preview and confirm collect two independent reads, retain cash and chain revision, refuse replay',async()=>{
 const {host,db}=setup();
 assert.equal(await host.approved({},scope),false);
 await host.refreshPreview(session);
 await new Promise(ok=>setTimeout(ok,3));
 const r={...q(),priorRevision:db.a.revision,priorDigest:db.a.prior};
 const result=await host.refresh(session,r);
 assert.equal(result.accountRevision,'9');assert.equal(result.signedCashDigest,db.a.prior);
 assert.notEqual(result.signedCashDigest,r.priorDigest);assert.equal(result.nonce,r.nonce);
 assert.equal(db.reads,2);assert.equal(db.commits,2);
 await assert.rejects(host.refresh(session,r));assert.equal(db.reads,2);
});
test('reject foreign, stale or expired scope before opening a socket',async()=>{
 const {host,calls}=setup();
 for(const change of [{subject:randomUUID()},{aal:'aal1'},{custody:randomUUID()},{account:'foreign'},{sha:'f'.repeat(40)},{expiresMs:0}]){
  await assert.rejects(host.refreshPreview(Object.freeze({...session,...change})));
 }
 assert.equal(calls(),0);
});
test('reject unexpected fields and malformed or mixed evidence',()=>{
 const x=q();
 for(const field of [{tradingAuthorized:true},{priorDigest:null},{nonce:'x'},{requestedAt:0},{deadline:Date.now()+20000}]){
  assert.throws(()=>request(p,{...x,...field}));
 }
 const good={owner:id,account,sha,nonce:x.nonce,priorRevision:'7',accountRevision:'8',
  signedCashDigest:'3'.repeat(64),signedAt:Date.now(),cashMicros:'5',reservedMicros:'0',flat:true};
 for(const field of [{nonce:randomUUID()},{priorRevision:'4'},{accountRevision:'9'},{flat:false},
  {signedAt:0},{signedCashDigest:x.priorDigest},{reservedMicros:'1'},{ordersSubmitted:false}]){
  assert.throws(()=>readback(p,x,{...good,...field}));
 }
});
test('keeps historical accounting settlement out of the signed snapshot',async()=>{
 const {host,db}=setup('archive');
 await host.refresh(session,q());assert.equal(db.commits,1);
});
for(const fault of ['prior-loss-conflict','armed','pin','untrusted','stale','digest','missing','exposed','aba','history','event','changed','uncertain']){
 test('fails closed and never retries '+fault,async()=>{
  const {host,db,calls}=setup(fault);
  await assert.rejects(host.refresh(session,q()),/private_held_cash_unverified/);
  assert.equal(calls(),1);assert.ok(db.attempts<=1);assert.equal(db.commits,fault==='uncertain'?1:0);
  if(['armed','pin','untrusted'].includes(fault))assert.equal(db.reads,0);
 });
}
test('collector refuses execution flags and same-service composition',()=>{
 process.env.LIVE_EXECUTION_ENABLED='true';
 try{assert.throws(()=>heldCashReader(database(),p))}
 finally{process.env.LIVE_EXECUTION_ENABLED='false'}
 assert.throws(()=>heldCashReader(database(),Object.freeze({...p,readerService:scope.binding.serviceId})));
});
