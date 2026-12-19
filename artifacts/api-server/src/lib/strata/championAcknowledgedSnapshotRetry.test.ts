import test from 'node:test';
import assert from 'node:assert/strict';
import {retryChampionAcknowledgedSnapshot} from './championAcknowledgedSnapshotRetry';
import {readChampionAcknowledgedSnapshotScope} from './championAcknowledgedSnapshotScope';
import {emptySnapshot,type OwnedKalshiRead} from './personalExchangeRead';
import {historyMappingDiagnostic} from './personalHistoryMappingDiagnostic';
import {digest,type Request} from '../v13-production/types';

const at=Date.parse('2026-12-18T20:01:43.969Z'),pair={subaccount_number:1,exchange_index:2};
const identity={subaccount:1,exchangeIndex:2,keyFingerprint:'test'};
const request:Request={market:'KXBTC15M-FIXTURE',side:'NO',action:'BUY',contracts:27,limitMicros:470000,timeInForce:'IOC',reduceOnly:false,clientOrderId:'fixture-client'};
const order={...pair,order_id:'fixture-order',client_order_id:request.clientOrderId,ticker:request.market,status:'executed',side:'ask',price:'0.5300',initial_count_fp:'27.00',fill_count_fp:'27.00'};
const fill={...pair,trade_id:'fixture-fill',order_id:order.order_id,ticker:request.market,count_fp:'27.00',no_price_dollars:'0.470000',fee_cost:'0.472500',created_time:new Date(at-2000).toISOString()};
const snap=(t:number,visible:boolean)=>({ok:true,observedAtMs:t,cashMicros:'12342000',historicalCoverageComplete:true,orders:visible?[{...order}]:[],fills:[{...fill}],positions:[{...pair,ticker:request.market,position_fp:'-27.00'}],settlements:[]} as OwnedKalshiRead);
const ack={request,orderId:order.order_id};
async function attempt(o:{read?: (s:OwnedKalshiRead,n:number)=>void;auth?:number;abortDuringBackoff?:boolean;initial?: (r:OwnedKalshiRead)=>void;neverVisible?:boolean;endLate?:boolean}={}){
 let clock=at,reads=0,checks=0; const received:number[]=[], initial=snap(at,false);
 o.initial?.(initial);
 const controller=new AbortController();
 const result=await retryChampionAcknowledgedSnapshot({initial,identity,requests:[request],now:()=>clock,externalSignal:controller.signal,
   map:emptySnapshot,isFillOrderError:r=>historyMappingDiagnostic(r)?.stage==='fill_order',
   authorize:async(_g,s)=>{s.throwIfAborted();return ++checks===o.auth?null:ack;},
   waitUntil:async(ms,s)=>{clock+=ms;if(o.abortDuringBackoff)controller.abort();s.throwIfAborted();},
   read:async signal=>{signal.throwIfAborted();reads++;clock+=o.endLate?5600:380;received.push(clock-at);
    const r=snap(clock,!o.neverVisible&&clock-at>=3964);o.read?.(r,reads);return r;},
 });
 return {result,reads,checks,received};
}
test('fill-order gap: original 27 NO retained across three reads and recovers after 4s',async()=>{
 const r=await attempt();assert.equal(r.result.ok,true);assert.deepEqual(r.received,[380,2130,4030]);assert.equal(r.reads,3);assert.equal(r.checks,4);
 if(r.result.ok){assert.equal(r.result.snapshot.orders[0]?.terminal,true);assert.equal(r.result.snapshot.fills.length,1);assert.equal(r.result.snapshot.fills[0]?.quantityHundredths,'2700');}
});
test('genuine missing order exhausts three serial reads, preserving held fallback',async()=>{const a=await attempt({neverVisible:true});assert.equal(a.result.ok,false);assert.equal(a.reads,3);});
test('missing initial proof, duplicate orphan fills and incomplete history do not start retry',async()=>{
 for(const initial of [(x:OwnedKalshiRead)=>{x.fills=[];},(x:OwnedKalshiRead)=>{x.fills.push({...fill});},(x:OwnedKalshiRead)=>{x.historicalCoverageComplete=false;}]){
  const a=await attempt({initial});assert.equal(a.result.ok,false);assert.equal(a.reads,0);
 }
});
test('mismatched, missing or duplicate during retry is terminal',async()=>{
 for(const read of [(r:OwnedKalshiRead)=>{r.fills=[];},(r:OwnedKalshiRead)=>{r.fills=[{...fill,order_id:'other'}];},(r:OwnedKalshiRead)=>{r.fills.push({...fill});},(r:OwnedKalshiRead)=>{if(r.orders.length)r.orders.push({...order});}]){
  const a=await attempt({read});assert.equal(a.result.ok,false);assert.ok(a.reads<=3);
 }
});
test('lease/owner scope loss before or after reads cannot return signed snapshot',async()=>{for(const auth of [1,2,4]){const a=await attempt({auth});assert.equal(a.result.ok,false);assert.equal(a.reads,auth===1?0:auth===2?1:3);}});
test('STOP during backoff does not initiate another signed read',async()=>{const a=await attempt({abortDuringBackoff:true});assert.equal(a.result.ok,false);assert.equal(a.reads,1);});
test('past-deadline response never passes through to ledger',async()=>{const a=await attempt({endLate:true});assert.equal(a.result.ok,false);assert.equal(a.reads,1);});
test('scope select requires exact active armed lease, original request and sole original ACK',async()=>{
 const scope={ownerId:'owner',accountId:'account',holderId:'holder',fencingToken:'7',keyFingerprint:'fingerprint',policyHash:'policy',financialAccountId:'financial',providerConnectionId:'provider',vaultSecretId:'vault'};
 const gap={orderId:order.order_id,market:request.market,fillDigests:[digest(fill)]},payload={id:'intent',clientOrderId:request.clientOrderId,acknowledgedOrderId:order.order_id,outcome:'GET_RECONCILIATION_REQUIRED'};
 let queries=0;const run=(bad?:Record<string,unknown>)=>readChampionAcknowledgedSnapshotScope({query:async(sql,args)=>{
  queries++;assert.match(sql,/^SELECT /);assert.equal(args.includes(scope.ownerId),true);
  if(sql.includes('SELECT i.id')){assert.match(sql,/w\.arm_requested/);assert.match(sql,/w\.holder_id=\$4/);return {rows:[{id:'intent'}]};}
  return {rows:[{request,payload,digest:digest(payload),client_order_id:request.clientOrderId,market:request.market,side:request.side,exchange_order_id:order.order_id,...bad}]};
 }},scope,gap,new AbortController().signal);
 assert.deepEqual(await run(),ack);
 assert.equal(await run({digest:'bad'}),null);
 assert.equal(await run({exchange_order_id:'wrong'}),null);
 assert.equal(queries,6);
});
