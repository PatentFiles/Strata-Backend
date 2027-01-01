// Run from artifacts/api-server with node --test scripts/stopped-renewal-budget.test.mjs.
// The signer proof, history reader, two-lane scheduler and budget are real.
// Everything beyond the read boundary is synthetic. No network client or secret.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {generateKeyPairSync,randomUUID} from 'node:crypto';
import {build} from 'esbuild';
import {createRequire} from 'node:module';

const doubles={
 '@workspace/db':'export const db=null,microLiveConfigTable=null,microLiveFeeVerificationTable=null,pool={query:(...a)=>sim.query(...a)}',
 './inAppProtectiveRelease':'export const loadedMaterial=async()=>sim.material',
 './neverPostedReleaseHistory':'export const readNeverPostedReleaseHistory=async()=>sim.history()',
 './strata/kalshiBalanceQuota':'export const reserveKalshiBalanceReadSlot=async()=>{sim.balanceChecks++}',
 './ownerApiFeePolicyMigration':'export const migrationFlatHistoryCheck=()=>({ok:true})',
 './twoSourceFeeEvidence':'export const probeCurrentKalshiFeeApi=()=>null',
 './walletV4CommissioningReadiness':'export const inspectWalletV4Readiness=()=>null',
 './brtiDecisionFeed':'export const createDecisionBrtiReader=()=>null',
 './liveBrtiRelease':'export const liveBrtiMode=()=>null',
 './deployedGitSha':'export const deployedGitSha=()=>null',
 '../brtiDecisionEvents':'export const isCurrentDecisionBrti=()=>false',
 './checkMissingOrderMarkets':'export const checkMissingOrderMarkets=()=>null',
 './orderHistoryDiagnostic':'export const orderHistoryDiagnostic=()=>null',
};
const built=await build({stdin:{contents:[
 'export {prepareStoppedSignerProof,OWNER_SIGNED_PROOF_ACCOUNT_SQL} from "./src/lib/strata/ownerSignedExchangeReleaseProof";',
 'export {dedicatedSignerFingerprint} from "./src/lib/strata/commissioning";',
 'export {readOwnedKalshiFeeds} from "./src/lib/strata/personalExchangeRead";',
].join('\n'),resolveDir:process.cwd(),loader:'ts'},bundle:true,platform:'node',format:'cjs',target:'node24',
 write:false,logLevel:'silent',metafile:true,define:{fetch:'sim.fetch','process.env':'sim.env'},
 plugins:[{name:'no-live-transport',setup(b){
   b.onResolve({filter:/.*/},a=>Object.hasOwn(doubles,a.path)?{path:a.path,namespace:'fixture'}:undefined);
   b.onLoad({filter:/.*/,namespace:'fixture'},a=>({contents:doubles[a.path]}));
 }}]});
for(const f of ['ownerSignedExchangeReleaseProof','personalExchangeRead','kalshiMemberReadBudget','kalshiAccountClient','boundedHistoryReadLane'])
 assert.ok(Object.keys(built.metafile.inputs).some(k=>k.endsWith('/'+f+'.ts')),f);
const sim={env:{NODE_ENV:'production',STRATA_EXECUTION_RUNTIME_ROLE:'CHAMPION',STRATA_OFFLINE_ORDERS_DISABLED:'true',
 LIVE_EXECUTION_ENABLED:'false',V13_PRODUCTION_EXECUTION_ENABLED:'false',FORWARD_TEST_PRODUCTION_WORKER_ENABLED:'false',
 STRATA_PUBLIC_SELF_SERVICE_ENABLED:'true',STRATA_MEMBER_READ_BUDGET:'experimental_v1'}};
const bundle={exports:{}};
new Function('module','require','sim',built.outputFiles[0].text)(bundle,createRequire(import.meta.url),sim);
const m=bundle.exports;
const owner=randomUUID(),account='strata-account-'+'a'.repeat(24);
sim.material={keyId:'synthetic',privateKey:generateKeyPairSync('rsa',{modulusLength:2048}).privateKey.export({type:'pkcs8',format:'pem'}).toString()};
const fingerprint=m.dedicatedSignerFingerprint(sim.material.keyId,sim.material.privateKey);
const pause=ms=>new Promise(r=>setTimeout(r,ms));
async function scan(mode){
 const paths=[],costs=[];let filled=0,seen=0,active=0,peak=0,late=0;
 sim.balanceChecks=0;
 sim.history=()=>({requests:[],rows:[],expectedRequests:[],neverPosted:[],economicDischarges:[{}],historyDigest:'a'.repeat(64)});
 let changedDuringAdmission=false;
 sim.query=async(_sql,args)=>{
  const cost=args[5];if(typeof cost==='number')costs.push(cost);
  if(mode==='dispatch-expiry'&&filled===2&&late++===0)await pause(550);
  if(mode==='phase-latency'&&filled===2)await pause(250);
  const ok=mode!=='revoked'||filled<2;
  // The last reservation still resolves one authorized credential for this
  // owner and fingerprint. Its row version changed after the page lookup.
  if(mode==='last-admission'&&costs.length===7){
   assert.deepEqual(args.slice(0,4),[null,owner,null,fingerprint]);
   changedDuringAdmission=true;
  }
  const id=changedDuringAdmission||mode==='substitution'&&filled===2?'changed':'bound';
  return {rows:[{binding_verified:ok,admitted:ok,binding_token:JSON.stringify([id,'restricted_execution',account,owner,'provider'])}]};
 };
 sim.fetch=async(url,init)=>{
  const u=new URL(url),p=u.pathname;
  assert.equal(u.origin,'https://external-api.kalshi.com');assert.equal(init.method,'GET');
  assert.equal(init.redirect,'manual');assert.equal(u.searchParams.get('subaccount'),'1');assert.equal(u.searchParams.get('exchange_index'),'2');
  assert.ok(init.headers['KALSHI-ACCESS-SIGNATURE']);paths.push(p);
  active++;peak=Math.max(active,peak);
  try{
   if(p.endsWith('/balance'))return Response.json({balance_dollars:'25.0000',balance:2500,updated_ts:100});
   if(p.endsWith('/fills')){if(mode==='slow'||mode==='prepaid')await pause(550);if(mode==='phase-latency')await pause(340);filled++;}
   else assert.equal(filled,2);
   if(mode==='fault'&&p.endsWith('/positions'))throw Error('synthetic failure');
   if(mode==='limited'&&p.endsWith('/positions'))return new Response('{}',{status:429});
   return Response.json({[p.endsWith('/positions')?'market_positions':p.split('/').at(-1)]:[]});
  }finally{active--;}
 };
 const row={id:account,owner_id:owner,kalshi_connection_id:randomUUID(),key_fingerprint:fingerprint,
  commissioned:true,diagnostic_held:true,execution_enabled:false,kill_switch:true,blocked_reason:null,
  cash_precision_verified:true,cash_micros:'25000000',reserved_micros:'0',policy_state:'APPROVED',policy_id:'policy',
  hold_revision:{account:'1',credential:'2',lease:'3',policy:'4',financial:'5',provider:'6',fence:'7',vault:randomUUID(),key:fingerprint}};
 const db={async query(sql,args){
  if(sql===m.OWNER_SIGNED_PROOF_ACCOUNT_SQL){
   const snapshot=structuredClone(row);
   if(changedDuringAdmission)snapshot.hold_revision.credential='12';
   return {rows:[snapshot]};
  }
  assert.ok(sql.includes('AS binding_token')&&!sql.includes('strata_reserve_member_read_token'));
  assert.deepEqual(args,[null,owner,null,fingerprint]);
  const id=mode==='substitution'&&filled===2?'changed':'bound';
  return {rows:[{binding_verified:true,binding_token:JSON.stringify([id,'restricted_execution',account,owner,'provider'])}]};
 }};
 let result,replay;
 if(mode==='prepaid')result=await m.readOwnedKalshiFeeds(sim.material,Date.now(),undefined,{mode:'bounded_history_reads_v1'});
 else{
  const read=await m.prepareStoppedSignerProof(owner,db,{account,fingerprint,cash:row.cash_micros});
  result=await read(owner,db,()=>seen++);
  replay=await read(owner,db,()=>seen++);
  assert.equal(replay.ok,false);assert.equal(result.tradingAuthorized,false);assert.equal(result.ordersSubmitted,false);
 }
 assert.equal(active,0);assert.equal(new Set(paths).size,paths.length);assert.equal(sim.balanceChecks,1);
 return {result,paths,seen,costs,peak};
}
test('last admission can complete an authorized GET but a changed credential revision cannot yield evidence',async()=>{
 assert.match(m.OWNER_SIGNED_PROOF_ACCOUNT_SQL,/['"]credential['"],c\.xmin::text/);
 const {result,paths,seen}=await scan('last-admission');
 assert.equal(paths.length,7);
 assert.equal(result.ok,false);assert.equal(result.reason,'account_changed_during_signed_diagnostic');
 assert.equal(seen,0);
});
test('legacy prepaid batch refuses unsent reads after slow fills',async()=>{
 const {result,paths,costs}=await scan('prepaid');
 assert.equal(result.ok,false);assert.equal(paths.length,3);assert.deepEqual(costs,[10,60]);
});
for(const delay of ['slow','phase-latency'])test('stopped renewal admits later reads after fills '+delay,async()=>{
 const {result,paths,seen,costs,peak}=await scan(delay);
 assert.equal(result.ok,true,result.reason);assert.equal(seen,1);
 assert.equal(paths.length,7);assert.deepEqual(costs,Array(7).fill(10));assert.ok(peak<=2);
});
for(const mode of ['revoked','substitution','limited','fault','dispatch-expiry'])test('refuse '+mode+' without retry or evidence',async()=>{
 const {result,paths,seen}=await scan(mode);
 assert.equal(result.ok,false);assert.equal(seen,0);
 if(mode==='revoked'||mode==='substitution')assert.equal(paths.length,3);
 if(mode==='dispatch-expiry')assert.ok(!paths.includes('/trade-api/v2/portfolio/orders'));
 if(mode==='fault'||mode==='limited')assert.ok(paths.includes('/trade-api/v2/portfolio/positions'));
});
