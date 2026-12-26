import {accountingSettlements} from './retainedZeroFillOrderEvidence';
import {zeroFillExitFixture} from './retainedZeroFillExitFixture';
import {durableReauthorizationHistoryIsFlat} from './durableFeeReauthorization';
import test from 'node:test';
import assert from 'node:assert/strict';
import {digest,type Snapshot,type Request} from '../v13-production/types';
import {reconciliationObservation} from '../v13-production/reconciliationObservation';
import {validateRetainedZeroFillOrder,readRetainedZeroFillOrders,currentExpectedHistoryRequests,ZERO_FILL_ARCHIVE_KIND} from './retainedZeroFillOrderEvidence';
import {migrationFlatHistoryCheck} from './ownerApiFeePolicyMigration';
const owner='11111111-1111-4111-8111-111111111111',account='archive-test',id='historical-zero';
function fixture(){
 const identity={subaccount:1,exchangeIndex:2,keyFingerprint:'f'.repeat(64)};
 const request:Request={clientOrderId:'v13p-'+id,market:'KXBTC15M-TEST-ARCHIVE',action:'BUY',side:'YES',contracts:3,
  limitMicros:500000,reduceOnly:false,timeInForce:'IOC'};
 const intent={id,account_id:account,kind:'ENTRY',state:'TERMINAL',terminal:true,filled_hundredths:'0',reserved_micros:'0',
  parent_id:null,cancel_attempted:false,exchange_order_id:'original-venue-order',request,decision:{identity},market:request.market,
  side:request.side,client_order_id:request.clientOrderId,created_at:new Date(100000),dispatch_at:new Date(100100),
  policy_hash:'c'.repeat(64),fee_fingerprint:'d'.repeat(64),capability_digest:''};
 intent.capability_digest=digest({id,request,decision:intent.decision,policyHash:intent.policy_hash,fee:intent.fee_fingerprint});
 const snapshot:Snapshot={identity,observedAtMs:101000,historyFromMs:0,complete:true,authenticated:true,cashExact:true,
  cashMicros:'25000000',positions:[],fills:[],settlements:[],unexplainedCashActivity:false,
  orders:[{orderId:intent.exchange_order_id,request,filledHundredths:'0',terminal:true}]};
 const summary=reconciliationObservation(snapshot);
 const source={id:'source-summary',account_id:account,kind:'RECONCILIATION',payload:summary,digest:digest(summary),observed_at:new Date(101010)};
 const payload={version:1,intentId:id,ownerId:owner,accountId:account,authority:'OPERATOR_HISTORY_RECOVERY_ONLY',tradingAuthorized:false,
  sourceObservationId:source.id,sourceObservationDigest:source.digest,sourceSnapshotDigest:summary.fullSnapshotDigest,snapshot};
 const receipt={id:'archive-proof',account_id:account,kind:ZERO_FILL_ARCHIVE_KIND,payload,digest:digest(payload),observed_at:new Date(102000)};
 const validate=()=>validateRetainedZeroFillOrder(intent,receipt,source,owner,account);
 return {intent,snapshot,source,receipt,request,validate};
}
test('exact recovered full snapshot commitment proves only historical terminal zero fill',()=>{
 const f=fixture(),proof=f.validate();assert.equal(proof.clientOrderId,f.request.clientOrderId);
 assert.equal(proof.sourceSnapshotDigest,f.source.payload.fullSnapshotDigest);assert.equal(proof.sourceObservedAtMs,101000);
 assert.equal(f.receipt.payload.tradingAuthorized,false);assert.equal(f.intent.state,'TERMINAL');
});
for(const [name,mutate] of [
 ['changed reconstructed outcome',(f:ReturnType<typeof fixture>)=>{f.receipt.payload.snapshot.orders[0]!.filledHundredths='100';f.receipt.digest=digest(f.receipt.payload);}],
 ['changed reconstructed request',(f:ReturnType<typeof fixture>)=>{f.receipt.payload.snapshot.orders[0]!.request={...f.request,limitMicros:510000};f.receipt.digest=digest(f.receipt.payload);}],
 ['wrong owner',(f:ReturnType<typeof fixture>)=>{f.receipt.payload.ownerId='22222222-2222-4222-8222-222222222222';f.receipt.digest=digest(f.receipt.payload);}],
 ['different source receipt',(f:ReturnType<typeof fixture>)=>{f.receipt.payload.sourceObservationDigest='0'.repeat(64);f.receipt.digest=digest(f.receipt.payload);}],
 ['UNKNOWN local outcome',(f:ReturnType<typeof fixture>)=>{f.intent.state='UNKNOWN';f.intent.terminal=false;}],
 ['nonzero local fill',(f:ReturnType<typeof fixture>)=>{f.intent.filled_hundredths='1';}],
 ['reserved funds',(f:ReturnType<typeof fixture>)=>{f.intent.reserved_micros='1';}],
 ['different venue order',(f:ReturnType<typeof fixture>)=>{f.intent.exchange_order_id='other-venue-order';}],
 ['EXIT reinterpretation',(f:ReturnType<typeof fixture>)=>{f.intent.kind='EXIT';}],
 ['scope changed',(f:ReturnType<typeof fixture>)=>{f.source.account_id='different-account';}],
 ['summary is not the captured snapshot',(f:ReturnType<typeof fixture>)=>{f.source.payload.counts.orders=2;f.source.digest=digest(f.source.payload);f.receipt.payload.sourceObservationDigest=f.source.digest;f.receipt.digest=digest(f.receipt.payload);}],
] as const)test('archive proof refuses '+name,()=>{const f=fixture();mutate(f);assert.throws(f.validate);});
test('archive-free missing history still fails; valid archived zero fill is not inserted as fresh provider data',()=>{
 const f=fixture(),current={...f.snapshot,observedAtMs:200000,orders:[]};
 assert.equal(migrationFlatHistoryCheck(current,[f.request]).ok,false);
 const expected=currentExpectedHistoryRequests({expectedRequests:[f.request],retainedZeroFillOrders:[f.validate()]},current);
 assert.deepEqual(expected,[]);assert.equal(migrationFlatHistoryCheck(current,expected).ok,true);
 assert.deepEqual(current.orders,[]);assert.equal(current.cashMicros,'25000000');
});
test('reappearing exact zero-fill order remains included; duplicates, fills, wrong ID and open status are contradictions',()=>{
 const f=fixture(),history={expectedRequests:[f.request],retainedZeroFillOrders:[f.validate()]};
 assert.deepEqual(currentExpectedHistoryRequests(history,{...f.snapshot,observedAtMs:200000}),[f.request]);
 for(const change of [
  {orders:[{...f.snapshot.orders[0]!,terminal:false}]},
  {orders:[{...f.snapshot.orders[0]!,filledHundredths:'100'}]},
  {orders:[{...f.snapshot.orders[0]!,orderId:'different'}]},
  {orders:[f.snapshot.orders[0]!,f.snapshot.orders[0]!]},
  {orders:[],fills:[{clientOrderId:f.request.clientOrderId,orderId:'other'} as Snapshot['fills'][number]]},
 ])assert.throws(()=>currentExpectedHistoryRequests(history,{...f.snapshot,observedAtMs:200000,...change}));
});
test('no terminal zero-fill candidate performs no extra SQL',async()=>{
 const result=await readRetainedZeroFillOrders({query:async()=>{throw Error('unexpected SQL');}},account,[]);
 assert.deepEqual(result,[]);
});
test('native-proof query is bounded, SELECT-only and owner scoped even inside a locked transition',async()=>{
 const f=fixture();let sql='';
 const rows=[{...f.receipt,owner_id:owner,source_id:f.source.id,source_kind:f.source.kind,source_payload:f.source.payload,
 source_digest:f.source.digest,source_observed_at:f.source.observed_at,has_financial_events:false,nonzero_position:false}];
 const db={query:async(q:string,args?:unknown[])=>{sql=q;assert.equal(args?.[0],account);return {rows};}};
 assert.equal((await readRetainedZeroFillOrders(db,account,[f.intent],true)).length,1);
 assert.match(sql,/LIMIT 65$/);assert.doesNotMatch(sql,/FOR (SHARE|UPDATE)/);assert.match(sql,/a.owner_user_id/);
 rows[0]!.has_financial_events=true;await assert.rejects(readRetainedZeroFillOrders(db,account,[f.intent]));
 rows[0]!.has_financial_events=false;rows[0]!.nonzero_position=true;await assert.rejects(readRetainedZeroFillOrders(db,account,[f.intent]));
});

test('fee renewal accepts only the verified omission, without rewriting the fresh snapshot',()=>{
 const f=fixture(),snapshot={...f.snapshot,observedAtMs:200000,orders:[]};
 const history={expectedRequests:[f.request],retainedZeroFillOrders:[f.validate()],neverPosted:[]};
 assert.equal(durableReauthorizationHistoryIsFlat(snapshot,history,true),true);
 assert.equal(durableReauthorizationHistoryIsFlat(snapshot,{...history,retainedZeroFillOrders:[]},true),false);
 assert.equal(durableReauthorizationHistoryIsFlat(snapshot,history,false),false);
 assert.equal(durableReauthorizationHistoryIsFlat({...snapshot,orders:[{...f.snapshot.orders[0]!,terminal:false}]},history,true),false);
 assert.equal(durableReauthorizationHistoryIsFlat({...snapshot,orders:[{...f.snapshot.orders[0]!,filledHundredths:'100'}]},history,true),false);
 assert.equal(durableReauthorizationHistoryIsFlat({...snapshot,orders:[f.snapshot.orders[0]!]},{...history,neverPosted:[{clientOrderId:f.request.clientOrderId}]},true),false);
 assert.deepEqual(snapshot.orders,[]);
});


// EXIT uses its own receipt kind and a filled, same-account parent. Merely
// changing an ENTRY kind, hashing a new payload, or seeing today's flat cash
// cannot produce historical proof.

test('exact historical zero-fill EXIT can be retained without reconstructing fresh provider data',()=>{
 const f=zeroFillExitFixture();
 const proof=validateRetainedZeroFillOrder(f.intent,f.receipt,f.source,f.owner,f.account,f.parent);
 const current={...f.snapshot,observedAtMs:Date.now(),positions:[],orders:[f.snapshot.orders[1]!]};
 const expected=currentExpectedHistoryRequests({expectedRequests:[f.request,f.parent.request],retainedZeroFillOrders:[proof]},current);
 assert.deepEqual(expected,[f.parent.request]);assert.equal(migrationFlatHistoryCheck(current,expected).ok,true);
 assert.equal(current.orders.length,1);assert.equal(f.intent.state,'TERMINAL');assert.equal(f.intent.filled_hundredths,'0');
 for(const patch of [{orders:[...current.orders,{...f.snapshot.orders[0]!,terminal:false}]},
  {fills:[...current.fills,{...current.fills[0]!,id:'unexpected',clientOrderId:f.request.clientOrderId,orderId:f.intent.exchange_order_id}]}])
  assert.throws(()=>currentExpectedHistoryRequests({expectedRequests:[f.request,f.parent.request],retainedZeroFillOrders:[proof]},{...current,...patch}));
});
for(const [name,change] of [
 ['wrong parent owner account',(f:ReturnType<typeof zeroFillExitFixture>)=>{f.parent.account_id='foreign';}],
 ['wrong parent identity',(f:ReturnType<typeof zeroFillExitFixture>)=>{f.parent.id='different';}],
 ['unfilled parent',(f:ReturnType<typeof zeroFillExitFixture>)=>{f.parent.filled_hundredths='0';}],
 ['UNKNOWN exit',(f:ReturnType<typeof zeroFillExitFixture>)=>{f.intent.state='UNKNOWN';}],
 ['partial exit fill',(f:ReturnType<typeof zeroFillExitFixture>)=>{f.intent.filled_hundredths='1';}],
 ['reserved exit funds',(f:ReturnType<typeof zeroFillExitFixture>)=>{f.intent.reserved_micros='1';}],
 ['entry receipt cannot approve exit',(f:ReturnType<typeof zeroFillExitFixture>)=>{f.receipt.kind=ZERO_FILL_ARCHIVE_KIND;}],
 ['tampered original holding',(f:ReturnType<typeof zeroFillExitFixture>)=>{f.receipt.payload.snapshot.positions[0]!.quantityHundredths='0';f.receipt.digest=digest(f.receipt.payload);}],
 ['tampered captured order',(f:ReturnType<typeof zeroFillExitFixture>)=>{f.snapshot.orders[0]!.filledHundredths='100';f.receipt.digest=digest(f.receipt.payload);}],
 ['wrong receipt parent',(f:ReturnType<typeof zeroFillExitFixture>)=>{f.receipt.payload.parentIntentId='other';f.receipt.digest=digest(f.receipt.payload);}],
 ['changed parent capability',(f:ReturnType<typeof zeroFillExitFixture>)=>{f.parent.capability_digest='a'.repeat(64);}],
] as const)test('retained EXIT refuses '+name,()=>{
 const f=zeroFillExitFixture();change(f);
 assert.throws(()=>validateRetainedZeroFillOrder(f.intent,f.receipt,f.source,f.owner,f.account,f.parent));
});

test('EXIT archive reader binds the actual parent and rejects financial events or cross-tenant receipts',async()=>{
 const f=zeroFillExitFixture();
 const row={...f.receipt,owner_id:f.owner,source_id:f.source.id,source_kind:f.source.kind,source_payload:f.source.payload,source_digest:f.source.digest,source_observed_at:f.source.observed_at,has_financial_events:false,nonzero_position:false};
 const db={query:async(sql:string,args?:unknown[])=>{assert.match(sql,/TERMINAL_ZERO_FILL_EXIT_ARCHIVE_V1/);assert.doesNotMatch(sql,/FOR (SHARE|UPDATE)/);assert.equal(args?.[0],f.account);return {rows:[row]};}};
 assert.equal((await readRetainedZeroFillOrders(db,f.account,[f.parent,f.intent],true)).length,1);
 await assert.rejects(readRetainedZeroFillOrders(db,f.account,[f.intent]));
 row.has_financial_events=true;await assert.rejects(readRetainedZeroFillOrders(db,f.account,[f.parent,f.intent]));
 row.has_financial_events=false;row.owner_id='22222222-2222-4222-8222-222222222222';
 await assert.rejects(readRetainedZeroFillOrders(db,f.account,[f.parent,f.intent]));
});

test('accounting projection never admits an unbound loss or mutates signed evidence',()=>{
 const settlement={market:'KXBTC15M-26NOV031000-00',id:'unrelated'};
 const snapshot={settlements:[],fills:[],positions:[],identity:{},complete:true,authenticated:true,cashExact:true,observedAtMs:2} as unknown as Snapshot;
 assert.equal(accountingSettlements({},snapshot),snapshot.settlements);
 const proof={sourceObservationId:'a',sourceObservedAtMs:1,priorLoss:{settlement,identityDigest:digest(snapshot.identity)}};
 for(const proofs of [[proof],[proof,proof],[proof,{...proof,sourceObservationId:'b'}]]){
  const history={retainedZeroFillOrders:proofs} as unknown as Parameters<typeof accountingSettlements>[0];
  assert.throws(()=>accountingSettlements(history,snapshot));
  assert.throws(()=>accountingSettlements(history,{...snapshot,settlements:[settlement] as unknown as Snapshot['settlements']}));
 }
 assert.deepEqual(snapshot.settlements,[]);
});
