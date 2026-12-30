// Offline. Bundle the production collector, exchange mapper, history and quota
// code together. Only synthetic rows and a virtual clock reach the transport.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';

const api=new URL('../../../artifacts/api-server/',import.meta.url);
const {build}=createRequire(new URL('package.json',api))('esbuild');
const directory=fileURLToPath(new URL('src/lib/strata/',api));
const real=new Set(['ownerSignedExchangeReleaseProof','ownerArmContext','personalExchangeRead','kalshiMemberReadBudget',
 'boundedHistoryReadLane','personalHistoryMappingDiagnostic','personalMarketAdapter','ownedCashPrecision',
 'ownerApiFeePolicyMigration','neverPostedReleaseHistory','heldIntentSnapshot','retainedZeroFillOrderEvidence',
 'types','requestQuantity']);
const fixture=`
 export const performance={now:virtualNow};
 export const pool={query:(...args)=>scenario.query(...args)};
 export const loadedMaterial=async()=>scenario.material;
 export const dedicatedSignerFingerprint=(id,key)=>
   id===scenario.material.keyId&&key===scenario.material.privateKey?scenario.fingerprint:null;
 export const getScopedKalshiJson=(...args)=>scenario.get(...args);
 export class KalshiApiError extends Error {}
 export const normalizeKalshiMoney=()=>({portfolioValueCents:null,cashCents:null});
 export const reportOwnedHistoryCapacity=()=>{};
 export const verifyEconomicExitDischargeRows=offline,PROVISIONAL_REPAIR_CONFIRM="unused";
 export const economicExitNotDischarged=()=>"";
 export const readEconomicExitDischarges=async()=>[];
`;
const bundle=await build({
 platform:'node',format:'esm',bundle:true,write:false,
 banner:{js:`const scenario={},virtualNow=()=>scenario.time;
  const testEnv={NODE_ENV:"production",STRATA_EXECUTION_RUNTIME_ROLE:"CHAMPION",
   LIVE_EXECUTION_ENABLED:"false",V13_PRODUCTION_EXECUTION_ENABLED:"false",FORWARD_TEST_PRODUCTION_WORKER_ENABLED:"false",
   STRATA_MEMBER_READ_BUDGET:"experimental_v1",STRATA_PUBLIC_SELF_SERVICE_ENABLED:"true"};
  const offline=()=>{throw Error("unexpected network request")};`},
 define:{'process.env':'testEnv','Date.now':'virtualNow',fetch:'offline'},
 stdin:{resolveDir:directory,contents:`
   export {prepareStoppedSignerProof,OWNER_SIGNED_PROOF_ACCOUNT_SQL} from './ownerSignedExchangeReleaseProof';
   export {readOwnerDischargeFeeds} from './personalExchangeRead';
   export {dispatchMemberRead,reserveMemberRead,MEMBER_READ_ADMISSION_SQL,MEMBER_READ_BINDING_SQL} from './kalshiMemberReadBudget';
   export function setup(fixture){Object.assign(scenario,fixture);return scenario}
 `},
 plugins:[{name:'isolated-held-history',setup(b){
   b.onResolve({filter:/.*/},({path})=>{
    if(path==='node:perf_hooks'||path==='@workspace/db'||['inAppProtectiveRelease','commissioning','kalshiAccountClient',
      'kalshiUserRead','ownedHistoryCapacityDiagnostics','economicExitDischargeScope'].includes(path.split('/').at(-1)))
      return {path:'fixture',namespace:'fixture'};
    if(path.startsWith('node:')||real.has(path.split('/').at(-1)))return;
    return {path,namespace:'unused',sideEffects:false};
   });
   b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:fixture}));
   b.onLoad({filter:/.*/,namespace:'unused'},()=>({contents:'module.exports={};'}));
 }}]
});
const lib=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
const owner='00000000-0000-4000-8000-000000000001',account='strata-account-'+'d'.repeat(24);
const fingerprint='f'.repeat(64),cash='42000000',start=1788000000000;
const expected={account,cash,fingerprint};
const paths=['portfolio/balance','portfolio/fills','historical/fills','portfolio/orders',
 'historical/orders','portfolio/positions','portfolio/settlements'];
function setup({delay=760,fault}={}){
 const material={keyId:'synthetic',privateKey:'fixture-only'};
 const charges=[],sends=[],history=[],flat=[],full=[];
 const request={clientOrderId:'fake-order',market:'KXBTC15M-TEST',side:'YES',action:'BUY',timeInForce:'IOC',
   contracts:1,limitMicros:520000,reduceOnly:false};
 const row={id:account,owner_id:owner,key_fingerprint:fingerprint,cash_micros:cash,reserved_micros:'0',
   cash_precision_verified:true,commissioned:true,diagnostic_held:true,blocked_reason:null,policy_state:'APPROVED',
   policy_id:'fixture',kalshi_connection_id:owner,execution_enabled:false,kill_switch:true,
   hold_revision:{key:fingerprint,vault:owner,account:'1',policy:'2',credential:'3',financial:'4',provider:'5',lease:'6',fence:'7'}};
 const db={async query(sql,args){
  if(sql===lib.OWNER_SIGNED_PROOF_ACCOUNT_SQL){
   assert.deepEqual(args,[owner]);return {rows:[structuredClone(row)]};
  }
  assert.match(sql,/FROM public\.v13_production_intent i/);assert.deepEqual(args,[account]);
  history.push(sql.startsWith('SELECT i.id')?'proof':'full');
  const identity={id:'intent',row_revision:'1',held_row_digest:'a'.repeat(64)};
  return {rows:sql.startsWith('SELECT i.id')?[identity]:[{...identity,request,account_id:account}]};
 }};
 const context=lib.setup({time:start,fingerprint,material,async query(sql,args){
  assert.ok([lib.MEMBER_READ_ADMISSION_SQL,lib.MEMBER_READ_BINDING_SQL].includes(sql));
  assert.equal(args[3],fingerprint);
  if(sql===lib.MEMBER_READ_ADMISSION_SQL)charges.push({cost:args[5],owner:args[1],at:context.time});
  return {rows:[{binding_verified:true,binding_token:'fixed-binding',admitted:true}]};
 },async get(creds,path,query,_fetch,host,ownerId,signal){
  assert.equal(creds,material);assert.equal(host,'https://external-api.kalshi.com');
  assert.match(query,/subaccount=1&exchange_index=2/);
  const route=path.slice('/trade-api/v2/'.length);
  const ticket=await lib.reserveMemberRead(path,fingerprint,undefined,signal,{host,query,ownerId});
  if(fault==='stale-ticket'&&route==='portfolio/balance')context.time+=501;
  return lib.dispatchMemberRead(ticket,async()=>{
   sends.push({route,at:context.time,owner:ownerId,bounded:!!signal});
   if(route==='portfolio/balance')return {balance:4200,subaccount:1,exchange_index:2};
   if(route==='historical/fills'){
    await Promise.resolve();
    context.time+=delay;
    if(fault==='scope')row.hold_revision.lease='8';
    if(fault==='archive')throw Object.assign(Error('unavailable'),{status:404});
   }
   if(route==='portfolio/orders'&&fault!=='missing')return {orders:[{order_id:'order',client_order_id:request.clientOrderId,
     status:'canceled',ticker:request.market,book_side:'bid',yes_price_dollars:'0.5200',initial_count_fp:'1.00',fill_count_fp:'0.00'}]};
   return {[route.split('/').at(-1)]:[]};
  });
 }});
 return {flat,full,sends,charges,history,material,async prepare(held=true){
  const collect=await lib.prepareStoppedSignerProof(owner,db,expected,held?Object.freeze({}):undefined);
  return (subject=owner,withCash=true)=>collect(subject,db,e=>flat.push(e),withCash?e=>full.push(e):undefined);
 }};
}

test('held preview charges each GET when ready after delayed fills and retains the original signed timestamp',async()=>{
 const f=setup(),collect=await f.prepare();
 assert.equal(f.sends.length,0);
 const result=await collect();
 assert.equal(result.authenticatedExchangeFlat,true,result.reason);
 assert.equal(result.exchangeCashMatchesLedger,true);
 assert.equal(result.tradingAuthorized,false);
 assert.deepEqual(f.history,['full','proof']);
 assert.deepEqual(f.sends.map(s=>s.route),paths);
 assert.deepEqual(f.charges,paths.map((_,i)=>({cost:10,owner,at:i<3?start:start+760})));
 assert.ok(f.sends.every(s=>s.owner===owner&&s.bounded));
 assert.equal(f.flat.length,1);assert.equal(f.full.length,1);
 assert.equal(f.flat[0].observedAtMs,start);assert.equal(f.full[0].snapshot.observedAtMs,start);
 assert.equal(f.full[0].snapshot.orders[0].filledHundredths,'0');
 assert.equal(f.flat[0].accountId,account);assert.equal(f.flat[0].cashMicros,cash);
 assert.equal((await collect()).ok,false);assert.equal(f.sends.length,7);
});

test('a slow response cannot reset the five-second flat proof clock',async()=>{
 const f=setup({delay:5001}),collect=await f.prepare();
 await collect();
 assert.equal(f.flat.length,0);assert.deepEqual(f.sends.map(s=>s.route),paths);
});

test('stale tickets never dispatch, wrong owner never reads, and no request is retried',async()=>{
 for(const fault of ['stale-ticket','owner']){
  const f=setup({fault}),collect=await f.prepare();
  const result=await collect(fault==='owner'?'00000000-0000-4000-8000-000000000002':owner);
  assert.equal(result.ok,false);assert.equal(f.sends.length,0);assert.equal(f.charges.length,fault==='owner'?0:1);
  assert.equal(f.flat.length+f.full.length,0);
 }
});
for(const [fault,reason] of [['missing','absent order'],['archive','missing archive'],['scope','changed account lease']])
 test('no held proof with '+reason,async()=>{
 const f=setup({fault}),collect=await f.prepare();
 const result=await collect();
 assert.equal(result.authenticatedExchangeFlat,false);
 assert.equal(f.flat.length+f.full.length,0);
 assert.deepEqual(f.sends.map(s=>s.route),paths);
 if(fault==='scope')assert.equal(result.reason,'account_changed_during_signed_diagnostic');
});

test('unrelated prepared reads stay sequential and the ordinary bounded reader retains its prepaid deadline',async()=>{
 for(const [held,withCash] of [[false,true],[true,false]]){
  const f=setup(),collect=await f.prepare(held);
  assert.equal((await collect(owner,withCash)).authenticatedExchangeFlat,true);
  assert.ok(f.sends.every(s=>!s.bounded&&s.owner===undefined));
  assert.deepEqual(f.sends.map(s=>s.route),paths);
 }
 const f=setup();
 assert.equal((await lib.readOwnerDischargeFeeds(owner,f.material,start)).ok,false);
 assert.deepEqual(f.charges.map(c=>c.cost),[10,60]);
 assert.deepEqual(f.sends.map(s=>s.route),paths.slice(0,3));
});
