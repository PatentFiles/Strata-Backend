import test from 'node:test';
import assert from 'node:assert/strict';
import {personalAccountSnapshot,emptySnapshot,type OwnedKalshiRead} from './personalExchangeRead';
import {historyMappingDiagnostic} from './personalHistoryMappingDiagnostic';
import {digest,type Request} from '../v13-production/types';
import {verifyReconciledReleaseRenewalSnapshot,type ReconciledReleaseHistory} from './reconciledReleaseRenewalHistory';

const request:Request={market:'KXBTC15M-DIAGNOSTIC-FIXTURE',side:'YES',action:'BUY',contracts:3,
 limitMicros:510000,timeInForce:'IOC',reduceOnly:false,clientOrderId:'synthetic-client'};
const identity={subaccount:1,exchangeIndex:2,keyFingerprint:'synthetic-fingerprint'};
const at=Date.parse('2026-11-27T05:45:00Z');
function fixture():OwnedKalshiRead {return {ok:true,historicalCoverageComplete:true,observedAtMs:at,
 cashMicros:'26567800',orders:[{order_id:'synthetic-order',client_order_id:request.clientOrderId,
 ticker:request.market,status:'executed',book_side:'bid',side:'yes',action:'buy',
 yes_price_dollars:'0.5100',no_price_dollars:'0.4900',initial_count_fp:'3.00',fill_count_fp:'3.00'}],
 fills:[{order_id:'synthetic-order',trade_id:'synthetic-fill',ticker:request.market,count_fp:'3.00',
 yes_price_dollars:'0.4600',no_price_dollars:'0.5400',fee_cost:'0.052200',
 created_time:'2026-11-27T05:15:38.438691Z',ts:1795756538}],
 positions:[{ticker:request.market,position_fp:'0.00'}],settlements:[{ticker:request.market,
 yes_count_fp:'3.00',no_count_fp:'0.00',market_result:'yes',revenue:300,
 settled_time:'2026-11-27T05:30:05.920121Z'}]};}
const map=(read:OwnedKalshiRead)=>personalAccountSnapshot(identity,read,[request]);
const failed={ok:false,reason:'personal_exchange_history_unreconciled'};

test('incident-shaped improved-price fill and winning settlement remain exact and map without a parser relaxation',()=>{
 const result=map(fixture());assert.ok('identity' in result);if(!('identity' in result))return;
 assert.equal(result.orders[0]!.filledHundredths,'300');assert.equal(result.fills[0]!.grossMicros,'1380000');
 assert.equal(result.fills[0]!.feeMicros,'52200');assert.equal(result.settlements[0]!.payoutMicros,'3000000');
 assert.equal(3000000n-1380000n-52200n,1567800n);assert.equal(result.cashMicros,'26567800');
 assert.deepEqual(result.positions,[]);assert.equal(historyMappingDiagnostic(result),null);
});
test('temporarily unmatched fill is refused, later complete original order maps; no request can be manufactured',()=>{
 const first=fixture();first.orders=[];const refused=map(first);assert.deepEqual(refused,failed);
 assert.equal(historyMappingDiagnostic(refused)?.stage,'fill_order');
 const later=map(fixture());assert.ok('identity' in later);if('identity' in later)
  assert.equal(later.orders[0]!.request,request);
 assert.equal(first.orders.length,0,'refused source was not silently repaired');
});
test('fixed diagnostics identify the rejected field while retaining exact historical public errors',()=>{
 const variants:Array<[string,(r:OwnedKalshiRead)=>void]>=[
  ['history_coverage',r=>{r.historicalCoverageComplete=false;}],
  ['order_request',r=>{(r.orders[0] as Record<string,unknown>).client_order_id='foreign';}],
  ['order_status',r=>{(r.orders[0] as Record<string,unknown>).status='unexpected';}],
  ['order_market',r=>{(r.orders[0] as Record<string,unknown>).ticker='foreign';}],
  ['order_book_side',r=>{(r.orders[0] as Record<string,unknown>).book_side='ask';}],
  ['order_limit',r=>{(r.orders[0] as Record<string,unknown>).yes_price_dollars='0.1234';}],
  ['order_quantity',r=>{(r.orders[0] as Record<string,unknown>).initial_count_fp='4.00';}],
  ['order_identity',r=>{(r.orders[0] as Record<string,unknown>).order_id=null;}],
  ['fill_identity',r=>{r.fills.push({...r.fills[0] as Record<string,unknown>});}],
  ['fill_quantity',r=>{(r.fills[0] as Record<string,unknown>).count_fp='0.00';}],
  ['fill_price',r=>{(r.fills[0] as Record<string,unknown>).yes_price_dollars='invalid';}],
  ['fill_fee',r=>{(r.fills[0] as Record<string,unknown>).fee_cost='invalid';}],
  ['fill_time',r=>{(r.fills[0] as Record<string,unknown>).created_time='invalid';}],
  ['fill_market',r=>{(r.fills[0] as Record<string,unknown>).ticker='foreign';}],
  ['settlement_quantity_format',r=>{(r.settlements[0] as Record<string,unknown>).yes_count_fp='--not-a-count';}],
  ['settlement_no_open_contracts',r=>{(r.settlements[0] as Record<string,unknown>).yes_count_fp='0.00';}],
  ['settlement_both_sides_open',r=>{(r.settlements[0] as Record<string,unknown>).no_count_fp='1.00';}],
  ['settlement_result_missing_or_unsupported',r=>{(r.settlements[0] as Record<string,unknown>).market_result='invalid';}],
  ['settlement_ticker_missing',r=>{(r.settlements[0] as Record<string,unknown>).ticker='';}],
  ['settlement_time_invalid',r=>{(r.settlements[0] as Record<string,unknown>).settled_time='invalid';}],
  ['settlement_payout',r=>{(r.settlements[0] as Record<string,unknown>).revenue=-1;}],
  ['position_record',r=>{(r.positions[0] as Record<string,unknown>).position_fp='invalid';}],
 ];
 for(const [expected,change] of variants){const read=fixture();change(read);const out=map(read);
  assert.deepEqual(out,failed,expected);const diagnostic=historyMappingDiagnostic(out);
  assert.equal(diagnostic?.stage,expected);assert.ok(Object.isFrozen(diagnostic));
  assert.equal(JSON.stringify(diagnostic).includes(request.clientOrderId),false);
  assert.deepEqual(Object.keys(out).sort(),['ok','reason']);
  assert.equal(historyMappingDiagnostic(JSON.parse(JSON.stringify(out))),null,'client JSON is not diagnostic custody');
 }
});
test('reduce-only false remains a hard mismatch for a protective request',()=>{
 const read=fixture(),exit={...request,action:'SELL' as const,reduceOnly:true};
 Object.assign(read.orders[0] as Record<string,unknown>,{book_side:'ask',action:'sell',reduce_only:false});
 const out=personalAccountSnapshot(identity,read,[exit]);assert.deepEqual(out,failed);
 assert.equal(historyMappingDiagnostic(out)?.stage,'order_reduce_only');
});

test('mapping diagnostics remain bounded and do not start an application logging transport',()=>{
 const prior=console.warn;const records:string[]=[];
 try{
  console.warn=(value:unknown)=>{records.push(String(value));};
  const read=fixture();(read.orders[0] as Record<string,unknown>).client_order_id='secret-like-untrusted-value';
  assert.deepEqual(emptySnapshot(identity,read,[request]),failed);
  assert.equal(records.length,1);const row=JSON.parse(records[0]!);
  assert.equal(row.stage,'order_request');assert.equal(row.event,'strata_signed_history_mapping_refused');
  assert.equal(records[0]!.includes('secret-like-untrusted-value'),false);
  assert.deepEqual(Object.keys(row).sort(),['event','fillRows','level','orderRows','positionRows','settlementRows','stage','time','version']);
  console.warn=()=>{throw Error('log_sink_unavailable');};
  assert.deepEqual(emptySnapshot(identity,read,[request]),failed,'logging failure cannot change the refusal');
 }finally{console.warn=prior;}
});

test('legacy Sold Yes order maps to original BUY NO and losing terminal fill; price and quantity remain exact',()=>{
 const no:Request={...request,side:'NO',limitMicros:510000};
 const r=fixture();
 r.orders=[{order_id:'synthetic-order',client_order_id:no.clientOrderId,ticker:no.market,
   status:'executed',side:'yes',action:'sell',yes_price_dollars:'0.4900',
   initial_count_fp:'3.00',fill_count_fp:'3.00'}];
 r.fills=[{order_id:'synthetic-order',trade_id:'synthetic-fill',ticker:no.market,count_fp:'3.00',
   yes_price_dollars:'0.4900',no_price_dollars:'0.5100',fee_cost:'0.052500',
   created_time:'2026-11-27T05:15:38.438691Z'}];
 r.settlements=[{ticker:no.market,yes_count_fp:'0.00',no_count_fp:'3.00',
    market_result:'yes',revenue:0,settled_time:'2026-11-27T05:30:05.920121Z'}];
 const result=personalAccountSnapshot(identity,r,[no]);assert.ok('identity' in result);
 if(!('identity' in result))return;
 assert.equal(result.orders[0]!.request,no);assert.equal(result.fills[0]!.side,'NO');
 assert.equal(result.fills[0]!.grossMicros,'1530000');assert.equal(result.fills[0]!.feeMicros,'52500');
 assert.equal(result.settlements[0]!.payoutMicros,'0');
});

test('incomplete, contradictory or malformed side metadata does not bypass the original intent',()=>{
 for(const overrides of [{book_side:'ask'}, {book_side:null}, {book_side:'unknown'},
    {book_side:'bid',side:'ask'}, {book_side:undefined,side:'yes'}, {outcome_side:'no'}, {outcome_side:null}]){
  const r=fixture(), rec=r.orders[0] as Record<string,unknown>;
  Object.assign(rec,overrides);const result=map(r);assert.deepEqual(result,failed);
  assert.equal(historyMappingDiagnostic(result)?.stage,'order_book_side');
 }
 const r=fixture(), rec=r.orders[0] as Record<string,unknown>;
 delete rec.book_side;delete rec.action;
 assert.equal(historyMappingDiagnostic(map(r))?.stage,'order_book_side');
});

test('legacy mapping does not weaken order limit, quantity or identity gates',()=>{
 for(const [key,value,stage] of [['yes_price_dollars','0.5200','order_limit'],
  ['initial_count_fp','4.00','order_quantity'],['client_order_id','different-id','order_request']]){
  const r=fixture(), rec=r.orders[0] as Record<string,unknown>;
  delete rec.book_side;rec[key!]=value;
  const result=map(r);assert.deepEqual(result,failed);assert.equal(historyMappingDiagnostic(result)?.stage,stage);
 }
});

test('closed own round trip with matching gross counts and zero revenue is information only',()=>{
 const close:Request={...request,clientOrderId:"synthetic-close",action:"SELL",reduceOnly:true,limitMicros:550000};
 const roundTrip=()=>{
  const read=fixture();
  read.orders.push({order_id:"close-order",client_order_id:close.clientOrderId,ticker:request.market,
    status:"executed",book_side:"ask",reduce_only:true,yes_price_dollars:"0.5500",initial_count_fp:"3.00",fill_count_fp:"3.00"});
  read.fills.push({order_id:"close-order",trade_id:"close-fill",ticker:request.market,count_fp:"3.00",
    yes_price_dollars:"0.5700",fee_cost:"0.050000",created_time:"2026-11-27T05:16:00Z"});
  Object.assign(read.settlements[0] as object,{yes_count_fp:"3.00",no_count_fp:"3.00",revenue:0,fee_cost:"0.102200"});
  return read;
 };
 const zero:Request={...close,clientOrderId:"synthetic-close-zero"};
 const withExtra=(status:string,fill="0.00")=>{
   const read=roundTrip();
   read.orders.push({order_id:"zero-order",client_order_id:zero.clientOrderId,ticker:request.market,
     status,book_side:"ask",reduce_only:true,yes_price_dollars:"0.5500",initial_count_fp:"3.00",fill_count_fp:fill});
   return read;
 };
 const zeroMatch=personalAccountSnapshot(identity,withExtra("canceled"),[request,close,zero]);
 assert.ok("identity" in zeroMatch,"known terminal zero-fill must not count as a filled leg");
 assert.equal(zeroMatch.orders.length,3);
 assert.equal(zeroMatch.fills.length,2);
 assert.deepEqual(zeroMatch.settlements,[]);
 for(const read of [withExtra("resting"),withExtra("executed","1.00")]){
   const bad=personalAccountSnapshot(identity,read,[request,close,zero]);
   assert.equal(historyMappingDiagnostic(bad)?.stage,"settlement_both_sides_open");
 }
 const valid=personalAccountSnapshot(identity,roundTrip(),[request,close]);
 assert.ok("identity" in valid);
 assert.deepEqual(valid.settlements,[]);
 assert.equal(valid.fills.length,2);
 // Exercise the same two-way financial check used when renewing an exact
 // release. The provider summary does not become a SETTLEMENT ledger event.
 const [entryFill,exitFill]=valid.fills;
 assert.ok(entryFill&&exitFill);
 const debit=BigInt(entryFill.grossMicros)+BigInt(entryFill.feeMicros);
 const credit=BigInt(exitFill.grossMicros)-BigInt(exitFill.feeMicros);
 const pnl=credit-debit;
 const rows=valid.orders.map((o,i)=>({id:i?'exit':'entry',kind:i?'EXIT':'ENTRY',state:'TERMINAL',
  market:request.market,side:request.side,filled_hundredths:o.filledHundredths,request:o.request,
  parent_id:i?'entry':null,client_order_id:o.request.clientOrderId,exchange_order_id:o.orderId}));
 const events=valid.fills.map((fill,i)=>({event_id:'fill:'+fill.id,intent_id:i?'exit':'entry',kind:'FILL',
  digest:digest(fill),payload:fill,cash_delta_micros:String(i?credit:-debit),pnl_micros:String(i?pnl:0n),
  occurred_at:new Date(fill.occurredAtMs)}));
 const history:ReconciledReleaseHistory={rows,events,historyDigest:'fixture',reconciliationDigest:'fixture',
  expectedRequests:[request,close],requests:[request,close],neverPosted:[],receipts:[],markers:[],
  accountingOnlyExitClients:[],positions:[{id:'entry',quantity_hundredths:'0',basis_micros:'0',realized_pnl_micros:String(pnl)}]};
 verifyReconciledReleaseRenewalSnapshot(history,valid);
 assert.equal(valid.cashMicros,roundTrip().cashMicros);
 assert.throws(()=>verifyReconciledReleaseRenewalSnapshot({...history,events:[events[0]!]},valid));
 assert.throws(()=>verifyReconciledReleaseRenewalSnapshot({...history,events:[events[0]!,{...events[1]!,cash_delta_micros:String(credit+1n)}]},valid));

 for(const alter of [
  (x:OwnedKalshiRead)=>Object.assign(x.settlements[0] as object,{revenue:1}),
  (x:OwnedKalshiRead)=>Object.assign(x.settlements[0] as object,{revenue_dollars:"1.0000"}),
  (x:OwnedKalshiRead)=>Object.assign(x.settlements[0] as object,{no_count_fp:"2.00"}),
  (x:OwnedKalshiRead)=>Object.assign(x.settlements[0] as object,{fee_cost:"0.000000"}),
  (x:OwnedKalshiRead)=>Object.assign(x.positions[0] as object,{position_fp:"1.00"}),
  (x:OwnedKalshiRead)=>Object.assign(x.orders[1] as object,{status:"resting"}),
  (x:OwnedKalshiRead)=>{x.fills.pop()},
  (x:OwnedKalshiRead)=>{x.settlements.push(x.settlements[0])},
 ]){
   const read=roundTrip();alter(read);
   const rejected=personalAccountSnapshot(identity,read,[request,close]);assert.deepEqual(rejected,failed);
   assert.equal(historyMappingDiagnostic(rejected)?.stage,"settlement_both_sides_open");
 }
});

const splitClose1:Request={market:request.market,side:"YES",action:"SELL",reduceOnly:true,
 limitMicros:550000,timeInForce:"IOC",quantityVersion:"EXIT_HUNDREDTHS_V1",quantityHundredths:"125",clientOrderId:"split-close-client-1"};
const splitClose2:Request={...splitClose1,quantityHundredths:"175",clientOrderId:"split-close-client-2"};
const splitZero:Request={...splitClose1,quantityHundredths:"300",clientOrderId:"split-zero-client"};
const splitRequests=[request,splitClose1,splitClose2,splitZero];
const update=(value:unknown,fields:Record<string,unknown>)=>Object.assign(value as object,fields);
function splitRoundTrip():OwnedKalshiRead{
 const read=fixture();
 read.orders.push(
  {order_id:"split-close-1",client_order_id:splitClose1.clientOrderId,ticker:request.market,
   book_side:"ask",reduce_only:true,status:"executed",yes_price_dollars:"0.5500",initial_count_fp:"1.25",fill_count_fp:"1.25"},
  {order_id:"split-close-2",client_order_id:splitClose2.clientOrderId,ticker:request.market,
   book_side:"ask",reduce_only:true,status:"executed",yes_price_dollars:"0.5500",initial_count_fp:"1.75",fill_count_fp:"1.75"},
  {order_id:"split-zero",client_order_id:splitZero.clientOrderId,ticker:request.market,
   book_side:"ask",reduce_only:true,status:"canceled",yes_price_dollars:"0.5500",initial_count_fp:"3.00",fill_count_fp:"0.00"},
 );
 read.fills.push(
  {order_id:"split-close-1",trade_id:"split-fill-1",ticker:request.market,count_fp:"1.25",
   yes_price_dollars:"0.5700",fee_cost:"0.021450",created_time:"2026-11-27T05:16:00Z"},
  {order_id:"split-close-2",trade_id:"split-fill-2",ticker:request.market,count_fp:"1.75",
   yes_price_dollars:"0.5600",fee_cost:"0.030100",created_time:"2026-11-27T05:16:05Z"},
 );
 update(read.settlements[0],{yes_count_fp:"3.00",no_count_fp:"3.00",revenue:0,fee_cost:"0.103750"});
 return read;
}
test("two owned reduce-only exits map a gross matched zero-payout row without losing signed events",()=>{
 const read=splitRoundTrip();
 const valid=personalAccountSnapshot(identity,read,splitRequests);
 assert.ok("identity" in valid);
 assert.equal(valid.cashMicros,read.cashMicros);
 assert.deepEqual(valid.positions,[]);
 assert.deepEqual(valid.settlements,[]);
 assert.deepEqual(valid.orders.map(o=>o.filledHundredths),["300","125","175","0"]);
 assert.deepEqual(valid.fills.map(f=>[f.orderId,f.quantityHundredths,f.grossMicros,f.feeMicros]),
  [["synthetic-order","300","1380000","52200"],["split-close-1","125","712500","21450"],["split-close-2","175","980000","30100"]]);
 const rows=valid.orders.map((o,i)=>({id:i===0?"entry":`exit-${i}`,kind:i===0?"ENTRY":"EXIT",state:"TERMINAL",
  market:request.market,side:request.side,filled_hundredths:o.filledHundredths,request:o.request,parent_id:i===0?null:"entry",
  client_order_id:o.request.clientOrderId,exchange_order_id:o.orderId}));
 const cashDeltas=["-1432200","691050","949900"];
 const realized=["0","94300","114450"];
 const events=valid.fills.map((f,i)=>({event_id:"fill:"+f.id,intent_id:rows[i]!.id,kind:"FILL",digest:digest(f),
  payload:f,cash_delta_micros:cashDeltas[i]!,pnl_micros:realized[i]!,occurred_at:new Date(f.occurredAtMs)}));
 const history:ReconciledReleaseHistory={rows,events,historyDigest:"fixture",reconciliationDigest:"fixture",
  expectedRequests:splitRequests,requests:splitRequests,neverPosted:[],receipts:[],markers:[],
  accountingOnlyExitClients:[],positions:[{id:"entry",quantity_hundredths:"0",basis_micros:"0",realized_pnl_micros:"208750"}]};
 verifyReconciledReleaseRenewalSnapshot(history,valid);
 assert.throws(()=>verifyReconciledReleaseRenewalSnapshot({...history,events:events.slice(0,2)},valid));
 assert.throws(()=>verifyReconciledReleaseRenewalSnapshot({...history,events:[events[0]!,
  {...events[1]!,cash_delta_micros:"691051"},events[2]!]},valid));
 assert.throws(()=>verifyReconciledReleaseRenewalSnapshot({...history,positions:[
  {...history.positions[0]!,realized_pnl_micros:"208751"}]},valid));
 assert.throws(()=>verifyReconciledReleaseRenewalSnapshot({...history,rows:rows.map((r,i)=>
  i===2?{...r,parent_id:"mismatched-entry"}:r)},valid));
});
test("split settlement proof still rejects incomplete, conflicting or economic activity",()=>{
 const mutants:Array<[string,(x:OwnedKalshiRead,rs:Request[])=>void]>=[
  ["non-terminal zero fill",x=>update(x.orders[3],{status:"pending"})],
  ["explicitly not reduce-only",x=>update(x.orders[2],{reduce_only:false})],
  ["near-match fee",x=>update(x.settlements[0],{fee_cost:"0.103751"})],
  ["missing fee proof",x=>update(x.settlements[0],{fee_cost:null})],
  ["nonzero payout",x=>update(x.settlements[0],{revenue:1})],
  ["conflicting payout",x=>update(x.settlements[0],{revenue_dollars:"0.0100"})],
  ["unequal venue gross quantities",x=>update(x.settlements[0],{no_count_fp:"2.99"})],
  ["residual position",x=>update(x.positions[0],{position_fp:"0.01"})],
  ["negative residual position",x=>update(x.positions[0],{position_fp:"-0.01"})],
  ["missing one exit fill",x=>{x.fills.pop();}],
  ["unmatched fill",x=>update(x.fills[2],{order_id:"unmatched"})],
  ["same aggregate but swapped per-order fills",x=>{
    update(x.fills[1],{count_fp:"1.75"});update(x.fills[2],{count_fp:"1.25"});}],
  ["fill on terminal zero-fill order",x=>update(x.fills[2],{order_id:"split-zero"})],
  ["fill before entry",x=>update(x.fills[2],{created_time:"2026-11-27T05:15:00Z"})],
  ["fill after settlement",x=>update(x.fills[2],{created_time:"2026-11-27T05:30:06Z"})],
  ["split exit is an opposing-side request",(x,rs)=>{
    rs[2]={...splitClose2,side:"NO"};
    update(x.orders[2],{book_side:"bid",yes_price_dollars:"0.4500"});
    update(x.fills[2],{yes_price_dollars:"0.4400",no_price_dollars:"0.5600"});}],
  ["third filled exit with a missing fee amount",(x,rs)=>{
    rs[2]={...splitClose2,quantityHundredths:"100"};rs[3]={...splitZero,quantityHundredths:"75"};
    update(x.orders[2],{initial_count_fp:"1.00",fill_count_fp:"1.00"});
    update(x.orders[3],{initial_count_fp:"0.75",fill_count_fp:"0.75"});
    update(x.fills[2],{count_fp:"1.00",fee_cost:"0.017200"});
    x.fills.push({...x.fills[2] as object,order_id:"split-zero",trade_id:"split-fill-3",count_fp:"0.75",fee_cost:null});}],
  ["duplicate client-order proof",x=>x.orders.push({...x.orders[2] as object,order_id:"split-close-2-duplicate"})],
  ["duplicate venue settlement",x=>x.settlements.push(structuredClone(x.settlements[0]))],
  ["incomplete archive coverage",x=>{x.historicalCoverageComplete=false;}],
 ];
 for(const [scenario,change] of mutants){
  const read=splitRoundTrip(),rs=splitRequests.slice();change(read,rs);
  assert.deepEqual(personalAccountSnapshot(identity,read,rs),failed,scenario);
 }
});
function residualFixture(side:"YES"|"NO", result:"yes"|"no"){
 const yes=side==="YES";
 const read=fixture();
 read.orders=[]; read.fills=[];
 const requests:Request[]=[];
 // A two-contract round trip followed by a new eleven-contract entry.
 for(const [i,action,count,limit,price,fee] of [
  [1,"BUY",2,640000,640000,"0.032300"],[2,"SELL",2,690000,690000,"0.030000"],
  [3,"BUY",11,630000,460000,"0.191300"],
 ] as const){
  const id="residual-"+i;
  const buy=action==="BUY";
  requests.push({market:request.market,timeInForce:"IOC",side,action,contracts:count,clientOrderId:id,reduceOnly:!buy,limitMicros:limit});
  read.orders.push({order_id:id,client_order_id:id,ticker:request.market,status:"executed",
    book_side:yes===buy?"bid":"ask",reduce_only:!buy,initial_count_fp:count+".00",fill_count_fp:count+".00",
    yes_price_dollars:((yes?limit:1000000-limit)/1e6).toFixed(4)});
  read.fills.push({order_id:id,trade_id:"f"+i,ticker:request.market,count_fp:count+".00",fee_cost:fee,
    yes_price_dollars:((yes?price:1000000-price)/1e6).toFixed(4),
    no_price_dollars:((yes?1000000-price:price)/1e6).toFixed(4),created_time:"2026-11-27T05:1"+i+":00Z"});
 }
 const wins=side.toLowerCase()===result;
 update(read.settlements[0],{market_result:result,yes_count_fp:yes?"13.00":"2.00",no_count_fp:yes?"2.00":"13.00",
  revenue:wins?1100:0,revenue_dollars:wins?"11.0000":"0.0000",fee_cost:"0.253600"});
 return {read,requests};
}
test("gross settlement after sale and re-entry maps only the residual and never charges fees twice",()=>{
 for(const side of ["YES","NO"] as const)for(const result of ["yes","no"] as const){
  const {read,requests}=residualFixture(side,result);
  const snapshot=personalAccountSnapshot(identity,read,requests);
  assert.ok("identity" in snapshot);
  assert.equal(snapshot.fills.length,3);
  assert.equal(snapshot.settlements.length,1);
  const [settlement]=snapshot.settlements;
  assert.equal(settlement!.side,side);
  assert.equal(settlement!.quantityHundredths,"1100");
  assert.equal(settlement!.feeMicros,"0");
  assert.equal(settlement!.payoutMicros,side.toLowerCase()===result?"11000000":"0");
  assert.deepEqual(personalAccountSnapshot(identity,read,requests),snapshot);
 }
});
test("a gross-count difference alone never proves a residual settlement",()=>{
 for(const mutate of [
  (r:OwnedKalshiRead)=>update(r.settlements[0],{yes_count_fp:"3.00",no_count_fp:"14.00"}),
  (r:OwnedKalshiRead)=>update(r.settlements[0],{fee_cost:"0.253500"}),
  (r:OwnedKalshiRead)=>update(r.settlements[0],{revenue:1100}),
  (r:OwnedKalshiRead)=>update(r.settlements[0],{revenue_dollars:"11.0000"}),
  (r:OwnedKalshiRead)=>update(r.positions[0],{position_fp:"-11.00"}),
  (r:OwnedKalshiRead)=>update(r.orders[2],{status:"resting"}),
  (r:OwnedKalshiRead)=>update(r.fills[1],{created_time:"2026-11-27T05:10:00Z"}),
  (r:OwnedKalshiRead)=>{r.fills.pop();},
  (r:OwnedKalshiRead)=>{r.settlements.push(r.settlements[0]);},
 ]){
  const {read,requests}=residualFixture("NO","yes");
  mutate(read);
  assert.deepEqual(personalAccountSnapshot(identity,read,requests),failed);
 }
});
