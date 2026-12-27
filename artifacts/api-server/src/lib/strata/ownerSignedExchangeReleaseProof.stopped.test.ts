import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {build} from 'esbuild';
import type {MaintenanceFlatEvidence} from './ownerSignedExchangeReleaseProof';

const owner=randomUUID(),account='strata-account-'+'a'.repeat(24),fingerprint='b'.repeat(64),cash='25000000';
const expected={account,fingerprint,cash};
type State={log:string[];ms:number;ticks:number;env:Record<string,string>;fingerprint:string;latency:number};
type Proof=typeof import('./ownerSignedExchangeReleaseProof')&{sim:State};

// Test at the material and exchange import boundaries. Keep the authentic
// history reader, canonical receipt projection and inspector code in the bundle.
async function isolated(){
 const path='src/lib/strata/ownerSignedExchangeReleaseProof.ts';
 const root=[process.cwd(),join(process.cwd(),'artifacts/api-server')].find(p=>existsSync(join(p,path)));
 assert.ok(root);
 const modules:Record<string,string>={
  'node:perf_hooks':'export const performance={now:()=>sim.ticks}',
  '@workspace/db':'export const pool=null',
  './inAppProtectiveRelease':'export async function loadedMaterial(){sim.log.push("material");return {}}',
  './commissioning':'export const dedicatedSignerFingerprint=()=>sim.fingerprint',
  './personalExchangeRead':[
    'export const getOwnedProductionKalshiJson=()=>{throw Error("unexpected read")},readOwnerDischargeFeeds=getOwnedProductionKalshiJson;',
    'export async function readOwnedKalshiFeeds(_,at){sim.log.push("exchange");sim.ms+=sim.latency;',
    'return {ok:true,observedAtMs:at,cashMicros:"25000000",historicalCoverageComplete:true}}',
    'export const personalAccountSnapshot=identity=>({identity,orders:[],fills:[],positions:[],settlements:[]})'
  ].join('\n'),
  './ownerApiFeePolicyMigration':'export const migrationFlatHistoryCheck=()=>({ok:true})',
  './twoSourceFeeEvidence':'export const probeCurrentKalshiFeeApi=()=>null',
  './walletV4CommissioningReadiness':'export const inspectWalletV4Readiness=()=>null',
  './brtiDecisionFeed':'export const createDecisionBrtiReader=()=>null',
  './liveBrtiRelease':'export const liveBrtiMode=()=>null',
  './deployedGitSha':'export const deployedGitSha=()=>null',
  '../brtiDecisionEvents':'export const isCurrentDecisionBrti=()=>false',
  './checkMissingOrderMarkets':'export const checkMissingOrderMarkets=()=>null',
  './orderHistoryDiagnostic':'export const orderHistoryDiagnostic=()=>null',
  './personalHistoryMappingDiagnostic':'export const historyMappingDiagnostic=()=>null',
 };
 const env={NODE_ENV:'production',STRATA_EXECUTION_RUNTIME_ROLE:'CHAMPION',LIVE_EXECUTION_ENABLED:'false',
  V13_PRODUCTION_EXECUTION_ENABLED:'false',FORWARD_TEST_PRODUCTION_WORKER_ENABLED:'false',
  STRATA_ECONOMIC_EXIT_FINALITY_ENABLED:'true'};
 const state:State={log:[],ms:1750000000000,ticks:1000,env,fingerprint,latency:0};
 const built=await build({absWorkingDir:root,entryPoints:[path],bundle:true,write:false,metafile:true,
  platform:'node',format:'esm',target:'node24',define:{'process.env':'sim.env','Date.now':'testProofWallClock'},
  banner:{js:'export const sim='+JSON.stringify(state)+';const testProofWallClock=()=>sim.ms;'},
  footer:{js:'//# sourceURL=synthetic-stopped-diagnostic.mjs'},
  plugins:[{name:'offline-signing-boundary',setup(b){
   b.onResolve({filter:/.*/},a=>Object.hasOwn(modules,a.path)?{path:a.path,namespace:'test-only'}:undefined);
   b.onLoad({filter:/.*/,namespace:'test-only'},a=>({contents:modules[a.path]!}));
  }}]});
 const inputs=Object.keys(built.metafile.inputs);
 assert.ok(inputs.some(p=>p.endsWith('neverPostedReleaseHistory.ts')));
 assert.equal(inputs.some(p=>p.includes('node_modules')||p.endsWith('inAppProtectiveRelease.ts')),false);
 return import('data:text/javascript;base64,'+Buffer.from(built.outputFiles[0]!.contents).toString('base64')+'#'+randomUUID()) as Promise<Proof>;
}

function fixture(m:Proof){
 const {sim}=m;
 const row={id:account,owner_id:owner,kalshi_connection_id:randomUUID(),key_fingerprint:fingerprint,
  commissioned:true,diagnostic_held:true,execution_enabled:false,kill_switch:true,blocked_reason:null,
  cash_precision_verified:true,cash_micros:cash,reserved_micros:'0',policy_state:'APPROVED',policy_id:'policy',
  hold_revision:{account:'1',credential:'2',lease:'3',policy:'4',financial:'5',provider:'6',
   fence:'7',vault:randomUUID(),key:fingerprint}};
 const state={ambiguous:false,invalid:false,drift:false,finalChange:false,slow:false};
 const captured:MaintenanceFlatEvidence[]=[];
 let reads=0,histories=0;
 const db={async query(sql:string,args?:unknown[]){
  if(sql===m.OWNER_SIGNED_PROOF_ACCOUNT_SQL){
   assert.deepEqual(args,[owner]);
   sim.log.push('account');
   reads++;
   if(state.finalChange&&reads===3)row.hold_revision.provider='22';
   return {rows:state.ambiguous?[row,row]:[row]};
  }
  assert.deepEqual(args,[account]);
  if(sql.includes('FROM private.strata_economic_exit_discharge d')){
   sim.log.push(sql.includes('AS canonical_verified')?'batch':'discharges');
   return {rows:[]};
  }
  if(sql.includes('FROM public.v13_production_intent i')){
   histories++;sim.log.push('history');
   if(state.slow)sim.ticks+=20000;
   if(state.invalid)return {rows:[{request:{}}]};
   return {rows:state.drift&&histories===2?[{request:{clientOrderId:'new'}}]:[]};
  }
  throw Error('unrecognized statement');
 }};
 return {state,db,row,captured,capture:(e:MaintenanceFlatEvidence)=>{captured.push(e)}};
}
test('genuine batched history precedes a single timed exchange and both final rechecks',async()=>{
 const m=await isolated(),{db,captured,capture}=fixture(m);
 const inspect=await m.prepareStoppedSignerProof(owner,db,expected);
 assert.deepEqual(m.sim.log,['account','batch','history']);
 assert.equal(typeof inspect,'function');
 assert.equal(Object.keys(inspect).length,0);
 m.sim.ms+=8000;m.sim.ticks+=8000;
 const [proof,replay]=await Promise.all([inspect(owner,db,capture),inspect(owner,db,capture)]);
 assert.equal(proof.ok,true);
 assert.equal(replay.ok,false);
 assert.equal(proof.tradingAuthorized,false);
 assert.equal(proof.ordersSubmitted,false);
 assert.equal(proof.recordPersisted,false);
 assert.equal(captured.length,1);
 assert.equal(captured[0]?.observedAtMs,m.sim.ms);
 assert.deepEqual(m.sim.log,['account','batch','history','account','material','exchange','discharges','history','account']);
});

test('invalid owners, ambiguous or unheld accounts, bad history and expired preparation produce no capability',async()=>{
 const m=await isolated();
 for(const fault of ['ambiguous','invalid','cash','held','owner','credential','policy','slow']){
  const {state,row,db}=fixture(m);
  if(fault==='cash')row.cash_micros='0';
  if(fault==='held')row.diagnostic_held=false;
  if(fault==='owner')row.owner_id=randomUUID();
  if(fault==='credential')row.hold_revision.key='1'.repeat(64);
  if(fault==='policy')row.policy_state='DRAFT';
  if(fault==='ambiguous'||fault==='invalid'||fault==='slow')state[fault]=true;
  await assert.rejects(m.prepareStoppedSignerProof(owner,db,expected),/stopped_signer_preparation_unavailable/);
 }
 assert.ok(!m.sim.log.includes('material')&&!m.sim.log.includes('exchange'));
});

test('one-use operation rejects identity, client, policy, credential, cash, runtime or clock drift before loading',async()=>{
 const m=await isolated();
 for(const fault of ['subject','client','provider','fingerprint','owner','cash','policy','account','clock','monotonic','flags']){
  const {db,row,capture}=fixture(m);
  const inspect=await m.prepareStoppedSignerProof(owner,db,expected);
  if(fault==='provider')row.hold_revision.provider='100';
  if(fault==='fingerprint')row.key_fingerprint='c'.repeat(64);
  if(fault==='owner')row.owner_id=randomUUID();
  if(fault==='cash')row.cash_micros='1';
  if(fault==='policy')row.policy_id='changed';
  if(fault==='account')row.id='strata-account-'+'9'.repeat(24);
  if(fault==='clock')m.sim.ms+=20000;
  if(fault==='monotonic')m.sim.ticks+=20000;
  if(fault==='flags')m.sim.env.LIVE_EXECUTION_ENABLED='true';
  const r=await inspect(fault==='subject'?randomUUID():owner,fault==='client'?{...db}:db,capture);
  assert.equal(r.ok,false,fault);
  assert.equal((await inspect(owner,db,capture)).ok,false);
 }
 assert.ok(!m.sim.log.includes('material')&&!m.sim.log.includes('exchange'));
});

test('fingerprint mismatch, late exchange, final hold drift or changed history cannot emit maintenance evidence',async()=>{
 const m=await isolated();
 for(const fault of ['drift','finalChange','key','late']){
  const {state,db,capture,captured}=fixture(m);
  const inspect=await m.prepareStoppedSignerProof(owner,db,expected);
  if(fault==='drift'||fault==='finalChange')state[fault]=true;
  m.sim.fingerprint=fault==='key'?'8'.repeat(64):fingerprint;
  m.sim.latency=fault==='late'?5001:0;
  const result=await inspect(owner,db,capture);
  if(fault!=='late')assert.equal(result.ok,false);
  assert.equal(captured.length,0);
 }
});

test('public inspector never consumes caller-provided history or another pending preparation',async()=>{
 const m=await isolated(),{db,capture,state}=fixture(m);
 await m.prepareStoppedSignerProof(owner,db,expected);
 state.invalid=true;
 const deps={db,captureMaintenanceFlat:capture,history:{requests:[],historyDigest:'a'.repeat(64)}};
 const result=await m.inspectOwnerSignedExchangeReleaseProof(owner,deps);
 assert.equal(result.ok,false);
 assert.deepEqual(m.sim.log,['account','batch','history','account','discharges','history']);
});
