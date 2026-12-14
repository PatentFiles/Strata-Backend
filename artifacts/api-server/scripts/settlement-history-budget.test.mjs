import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,rmSync} from 'node:fs';
import {resolve} from 'node:path';
import {createRequire} from 'node:module';
import {generateKeyPairSync} from 'node:crypto';
import {build} from 'esbuild';
mkdirSync('dist',{recursive:true});const dir=mkdtempSync(resolve('dist/settlement-budget-'));
await build({stdin:{contents:`export {readBracketedSettledCash} from './src/lib/strata/settledCashBracket';export {getOwnedProductionKalshiJson,readOwnedKalshiFeeds} from './src/lib/strata/personalExchangeRead';export {pool} from '@workspace/db';export {readEconomicSettlementIdentity} from './src/lib/strata/ownerEconomicSettlementService';`,resolveDir:process.cwd(),loader:'ts'},bundle:true,platform:'node',format:'cjs',outfile:resolve(dir,'audit.cjs'),external:['pg-native','pdfjs-dist','pino','pino-pretty'],logLevel:'silent'});
const m=createRequire(import.meta.url)(resolve(dir,'audit.cjs'));
const key=generateKeyPairSync('rsa',{modulusLength:2048}).privateKey.export({type:'pkcs8',format:'pem'}).toString();
const baseline={...process.env};const originalQuery=m.pool.query;
const env={STRATA_MEMBER_READ_BUDGET:'experimental_v1',STRATA_PUBLIC_SELF_SERVICE_ENABLED:'true'};
const host='https://external-api.kalshi.com';
async function run({slowFills=false,abortBetween=false,changedBinding=false,changedCash=false,legacyPrepaid=false}={}){
 Object.assign(process.env,env);const calls=[],costs=[],balanceValues=[];let fillDone=0,balances=0;
 const controller=new AbortController(),at=Date.now();
 m.pool.query=async(_sql,args)=>{
  const cost=args[5];if(typeof cost==='number')costs.push(cost);
  return {rows:[{admitted:!(changedBinding&&fillDone>=2),binding_verified:!(changedBinding&&fillDone>=2),binding_token:'fixture-owner'}]};
 };
 const fetcher=async(url,init)=>{
  const u=new URL(String(url));assert.equal(u.origin,host);assert.equal(init.method,'GET');assert.equal(init.redirect,'manual');
  assert.equal(u.searchParams.get('subaccount'),'1');assert.equal(u.searchParams.get('exchange_index'),'2');
  assert.ok(init.headers['KALSHI-ACCESS-SIGNATURE']);calls.push(u.pathname);
  if(u.pathname.endsWith('/balance')){balances++;balanceValues.push(balances);return Response.json({balance_dollars:changedCash&&balances>1?'30.802700':'29.802700',balance:changedCash&&balances>1?3080:2980,updated_ts:100+balances});}
  if(u.pathname.endsWith('/fills')){if(slowFills)await new Promise(r=>setTimeout(r,550));fillDone++;if(abortBetween&&fillDone===2)controller.abort(Error('original_stop_deadline'));return Response.json({fills:[]});}
  assert.ok(fillDone>=2,'finish both fill histories before any order/position/settlement read');
  return Response.json({[u.pathname.endsWith('/positions')?'market_positions':u.pathname.split('/').at(-1)]:[]});
 };
 const get=(c,p,q,_f,_h,o,s)=>m.getOwnedProductionKalshiJson(c,p,q,fetcher,undefined,o,abortBetween?AbortSignal.any([s,controller.signal]):s);
 const credentials={keyId:'fixture-recovery-budget',privateKey:key};
 const result=legacyPrepaid
  ?await m.readOwnedKalshiFeeds(credentials,at,get,{mode:'bounded_history_reads_v1',signal:controller.signal})
  :await m.readBracketedSettledCash(credentials,at,{get});
 return {result,calls,costs,balances,at};
}
test('two slow but current fill scans cannot expire unsent later-phase credits in settlement recovery',async()=>{
 const r=await run({slowFills:true});assert.equal(r.result.ok,true,JSON.stringify(r));
 assert.equal(r.result.cashMicros,'29802700');assert.equal(r.result.observedAtMs,r.at);
 assert.equal(r.result.historicalCoverageComplete,true);assert.equal(r.calls.length,15);assert.equal(r.balances,3);
 assert.deepEqual(r.costs,Array(15).fill(10),'each GET uses its existing quota admission; no expired prepaid credits are renewed');
});
test('a stopped/canceled first phase never dispatches later history',async()=>{
 const r=await run({abortBetween:true});assert.equal(r.result.ok,false);assert.ok(r.calls.every(p=>p.endsWith('/balance')||p.endsWith('/fills')));
});
test('revoked owner binding after fills refuses before order history',async()=>{
 const r=await run({changedBinding:true});assert.equal(r.result.ok,false);assert.ok(r.calls.every(p=>p.endsWith('/balance')||p.endsWith('/fills')));
});
test('phased quota does not relax unchanged cash or double-scan settlement proof',async()=>{
 const r=await run({changedCash:true});assert.equal(r.result.ok,false);assert.equal(r.result.reason,'recovery_signed_bracket_changed');
});
test.after(async()=>{m.pool.query=originalQuery;for(const k of Object.keys(env)){if(baseline[k]===undefined)delete process.env[k];else process.env[k]=baseline[k]}await m.pool.end();rmSync(dir,{recursive:true,force:true});});
test('independent identity reads overlap but drain before returning either refusal',async()=>{
 let release;const pending=new Promise(r=>{release=r});let started=0,finished=false;
 const failure=new Error('metadata_refused');
 const check=m.readEconomicSettlementIdentity(async()=>{started++;throw failure},async()=>{started++;await pending;return {ok:true}})
  .then(()=>{throw Error('unexpected success')},e=>{assert.equal(e,failure);finished=true});
 await new Promise(r=>setImmediate(r));assert.equal(started,2);assert.equal(finished,false);
 release();await check;assert.equal(finished,true);
 assert.deepEqual(await m.readEconomicSettlementIdentity(async()=>({ok:false}),async()=>({ok:true})),[{ok:false},{ok:true}],
  'read helper preserves refusal values; it cannot turn incomplete identity into authority');
});
test('original prepaid ordering reproduces failure when fills outlast the original 500ms ticket',async()=>{
 const r=await run({slowFills:true,legacyPrepaid:true});
 assert.equal(r.result.ok,false,'the regression must reproduce the old cross-phase permit failure');
 assert.ok(r.calls.every(p=>p.endsWith('/balance')||p.endsWith('/fills')),
  'no later history request may use the expired original permits');
 assert.deepEqual(r.costs,[10,60]);
});