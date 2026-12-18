import test from 'node:test';import assert from 'node:assert/strict';
import {ProductionWorker} from '../warren-runtime/v1/v13-production/worker';
import {ProductionExecutor,FreshHeldExitNoLongerQualifies,ExactPreparedExitPending} from '../warren-runtime/v1/v13-production/executor';
import {isRecoverableHeldObservation} from '../warren-runtime/v1/v13-production/workerRecoveryDisposition';
import {retryAcknowledgedSnapshot} from '../warren-runtime/v1/strata/acknowledgedSnapshotRetry';
import {readActiveAcknowledgedSnapshotScope} from '../warren-runtime/v1/strata/acknowledgedSnapshotScope';
import {readOwnedKalshiFeeds,emptySnapshot,type OwnedKalshiRead} from '../warren-runtime/v1/strata/personalExchangeRead';
import {digest,type Request} from '../warren-runtime/v1/v13-production/types';
const wait=async(f:()=>boolean)=>{for(let i=0;i<700;i++){if(f())return;await new Promise(r=>setTimeout(r,2));}throw Error('condition_not_reached');};
function worker(){return new ProductionWorker({reconcile:async()=>{},ledger:{readAccount:async()=>({})}} as unknown as ProductionExecutor,250);}
for(const make of [()=>new FreshHeldExitNoLongerQualifies(),()=>new ExactPreparedExitPending()])test('typed no-send exit refusal keeps held monitoring: '+make().message,async()=>{
 const w=worker();let ticks=0,recovery=0;w.heldRecoveryActive=()=>true;w.recoverUnreconciledEntry=async()=>{recovery++;return false;};
 w.tick=async()=>{ticks++;if(ticks<=2)throw make();};
 try{await w.startRecovery();await wait(()=>ticks>=3);assert.equal(w.isScheduled(),true);assert.equal(recovery,0);}finally{w.stop();}
});
for(const reason of ['fresh_held_exit_no_longer_qualifies','production_exit_already_pending','stale_worker_fence','account_kill_switch','production_held_reconciliation_commit_uncertain','unknown_database_failure'])
 test('unverified held error still stops: '+reason,async()=>{const w=worker();w.heldRecoveryActive=()=>true;w.recoverUnreconciledEntry=async()=>false;w.tick=async()=>{throw Error(reason);};
 try{await w.startRecovery();await wait(()=>!w.isScheduled());assert.equal(isRecoverableHeldObservation(Error(reason)),false);}finally{w.stop();}});
const at=1796300000000,pair={subaccount_number:1,exchange_index:2};
const identity={subaccount:1,exchangeIndex:2,keyFingerprint:'fixture-fingerprint'};
const request:Request={market:'KXBTC15M-FIXTURE',side:'YES',action:'BUY',contracts:1,limitMicros:450000,timeInForce:'IOC',reduceOnly:false,clientOrderId:'fixture-client'};
const order={...pair,order_id:'fixture-order',client_order_id:request.clientOrderId,ticker:request.market,status:'executed',side:'bid',price:'0.4500',initial_count_fp:'1.00',fill_count_fp:'1.00'};
const fill={...pair,trade_id:'fixture-fill',order_id:order.order_id,ticker:request.market,count_fp:'1.00',yes_price_dollars:'0.440000',fee_cost:'0.010000',created_time:new Date(at-100).toISOString()};
async function scan(orders:unknown[]=[],fills:unknown[]=[fill]){
 const r=await readOwnedKalshiFeeds({keyId:'fixture',privateKey:'never-used'},at,async(_key,path)=>{
  if(path.endsWith('/balance'))return {...pair,balance_dollars:'24.5500'};
  if(path.includes('/historical/'))return path.endsWith('/orders')?{orders:[],cursor:''}:{fills:[],cursor:''};
  if(path.endsWith('/orders'))return {orders,cursor:''};if(path.endsWith('/fills'))return {fills,cursor:''};
  if(path.endsWith('/positions'))return {market_positions:[{...pair,ticker:request.market,position_fp:'1.00'}],cursor:''};
  return {settlements:[],cursor:''};
 });assert.equal(r.ok,true);return r as OwnedKalshiRead;
}
async function retry(options:{missing?:number;mutate?: (r:OwnedKalshiRead)=>void;denyAt?:number}={}){
 let gets=0,authorization=0;const initial=await scan();
 const result=await retryAcknowledgedSnapshot({initial,identity,requests:[request],now:()=>at+500,
  authorize:async signal=>{signal.throwIfAborted();authorization++;return authorization===options.denyAt?null:{request,orderId:order.order_id};},
  read:async()=>{gets++;const r=await scan(gets<=(options.missing??0)?[]:[order]);options.mutate?.(r);return r;}});
 return {result,gets,authorization};
}
test('acknowledged fill-before-order completes full signed snapshot with no STOP or send capability',async()=>{
 const r=await retry({missing:1});assert.equal(r.result.ok,true);assert.equal(r.gets,2);if(r.result.ok){assert.equal(r.result.snapshot.orders[0]?.terminal,true);assert.equal(r.result.snapshot.fills.length,1);}
});
test('persistent history gap exhausts at three sequential GET scans',async()=>{const r=await retry({missing:9});assert.equal(r.result.ok,false);assert.equal(r.gets,3);});
for(const n of [1,2])test('STOP/fence loss before or after GET never returns an admitted snapshot '+n,async()=>{const r=await retry({denyAt:n});assert.equal(r.result.ok,false);assert.equal(r.gets,n===1?0:1);});
test('changed immutable fill evidence refuses instead of retrying arbitrary failures',async()=>{
 const r=await retry({mutate:r=>{(r.fills[0] as Record<string,unknown>).fee_cost='0.020000';}});assert.equal(r.result.ok,false);assert.equal(r.gets,1);
});
test('incomplete initial history never starts retry',async()=>{
 const initial=await scan();initial.historicalCoverageComplete=false;
 const result=await retryAcknowledgedSnapshot({initial,identity,requests:[request],now:()=>at,authorize:async()=>assert.fail('no admission'),read:async()=>assert.fail('no GET')});assert.equal(result.ok,false);
});
test('scope query is active exact owner/lease, not any UNKNOWN or an armed foreign account',async()=>{
 const scope={ownerId:'owner',accountId:'account',holderId:'holder',fencingToken:'7',keyFingerprint:'fingerprint',policyHash:'policy',financialAccountId:'financial',providerConnectionId:'provider',vaultSecretId:'vault'};
 const gap={orderId:order.order_id,market:request.market,fillDigests:[digest(fill)]};let calls=0;
 const out=await readActiveAcknowledgedSnapshotScope({query:async(sql,args)=>{calls++;assert.match(sql,/w\.arm_requested/);assert.match(sql,/w\.holder_id=\$4/);assert.equal(args[1],scope.ownerId);return {rows:[]};}},scope,gap,new AbortController().signal);
 assert.equal(out,null);assert.equal(calls,1);
});
