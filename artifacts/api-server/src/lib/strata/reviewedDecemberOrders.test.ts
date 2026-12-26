import {test} from 'node:test';
import assert from 'node:assert/strict';
import {digest,type Request,type Snapshot} from '../v13-production/types';
import {currentExpectedHistoryRequests,reviewedDecemberOrders} from './retainedZeroFillOrderEvidence';

test('review leaves unrelated requests and rejects contradictory signed history',async()=>{
 const tags=["3cc9bccb78a143037bcc05a7f3cc964fb68f5af98b6b8beb44ae2a365d4c5fea","c3943199e1a04f73fb3e7fcc74130a452920bca53a68584dae44ecdcf6c92044","dfe8d17698b0de6e6863323d0ead9e1642997ac9249cc20ee104f94a126abf25","8012f9a64c075190019f8dcdbdb8bb4fd50e6d1c175ae51e797ca7d182543704"];
 const intents=tags.map((_tag,n)=>{
  const market=n===2?'KXBTC15M-26DEC031415-15':'KXBTC15M-26DEC031645-45';
  const id=String(n),clientOrderId='c'+id,decision={},request={clientOrderId,market,side:'NO',timeInForce:'IOC',action:n===2?'BUY':'SELL',reduceOnly:n!==2};
  return {id,account_id:'a',kind:n===2?'ENTRY':'EXIT',market,side:'NO',request,decision,client_order_id:clientOrderId,
   exchange_order_id:'e'+id,state:'TERMINAL',terminal:true,filled_hundredths:0,reserved_micros:0,cancel_attempted:false,
   capability_digest:digest({id,decision,request,policyHash:'p',fee:'f'}),policy_hash:'p',fee_fingerprint:'f'};
 });
 const rows=tags.map((tag,i)=>({id:String(i),tag}));
 const db={query:async()=>({rows})};
 const reviewedZeros=await reviewedDecemberOrders(db,'a',intents);
 assert.equal(reviewedZeros.length,4);
 const extra={clientOrderId:'other'} as Request;
 const expectedRequests=[...intents.map(i=>i.request as unknown as Request),extra];
 const check=(changes:object)=>currentExpectedHistoryRequests({expectedRequests,reviewedZeros},{
  authenticated:true,cashExact:true,complete:true,unexplainedCashActivity:false,observedAtMs:Date.UTC(2026,11,26),
  orders:[],fills:[],...changes} as unknown as Snapshot);
 assert.deepEqual(check({}),[extra]);
 const order={orderId:'e0',request:expectedRequests[0],terminal:true,filledHundredths:'0'};
 assert.deepEqual(check({orders:[order]}),[expectedRequests[0],extra]);
 for(const change of [{complete:false},{authenticated:false},{cashExact:false},{unexplainedCashActivity:true},{observedAtMs:1},
  {fills:[{clientOrderId:'c1'}]},{fills:[{orderId:'e3'}]},{orders:[{...order,terminal:false}]},{orders:[{...order,filledHundredths:'1'}]}])
  assert.throws(()=>check(change));
 assert.deepEqual(await reviewedDecemberOrders(db,'b',intents),[]);
 rows[0]!.tag='different';
 assert.deepEqual(await reviewedDecemberOrders(db,'a',intents),[]);
});
