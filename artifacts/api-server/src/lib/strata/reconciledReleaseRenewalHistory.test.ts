import test from 'node:test';
import assert from 'node:assert/strict';
import {digest} from '../v13-production/types';
import {verifyChampionCashEvents,readChampionLossPairs,championAccountingLosses} from './championArchivedLoss';
import type {RetainedZeroFillOrder} from './retainedZeroFillOrderEvidence';
import {reconciliationObservation} from '../v13-production/reconciliationObservation';
import {readReconciledReleaseRenewalHistory,verifyReconciledReleaseRenewalSnapshot as verify} from './reconciledReleaseRenewalHistory';
function fixture(){
 const at=1200000000000,request={clientOrderId:'v13p-parent',market:'KXBTC15M-SYNTHETIC',side:'YES',action:'BUY',reduceOnly:false,timeInForce:'IOC',contracts:2,limitMicros:500000};
 const parent:any={id:'parent',account_id:'synthetic',kind:'ENTRY',state:'TERMINAL',market:request.market,side:'YES',filled_hundredths:'200',exchange_order_id:'order',client_order_id:request.clientOrderId,request};
 const fill:any={id:'fill',orderId:'order',clientOrderId:request.clientOrderId,market:request.market,side:'YES',action:'BUY',quantityHundredths:'200',priceMicros:500000,grossMicros:'1000000',feeMicros:'50000',occurredAtMs:at-20000};
 const settlement:any={id:'settlement',market:request.market,side:'YES',result:'YES',quantityHundredths:'200',payoutMicros:'2000000',feeMicros:'0',occurredAtMs:at-10000};
 const snapshot:any={identity:{subaccount:1,exchangeIndex:2,keyFingerprint:'synthetic'},authenticated:true,complete:true,cashExact:true,unexplainedCashActivity:false,cashMicros:'25000000',observedAtMs:at,historyFromMs:0,
  orders:[{orderId:'order',request,terminal:true,filledHundredths:'200'}],fills:[fill],settlements:[settlement],positions:[]};
 const history:any={rows:[parent],requests:[request],expectedRequests:[request],neverPosted:[],events:[],positions:[],markers:[],historyDigest:'synthetic',reconciliationDigest:'synthetic'};
 const refresh=()=>{
  const cost=BigInt(fill.grossMicros)+BigInt(fill.feeMicros),cash=BigInt(settlement.payoutMicros)-BigInt(settlement.feeMicros),pnl=cash-cost;
  history.events=[{account_id:'synthetic',event_id:'fill:fill',intent_id:'parent',kind:'FILL',payload:{...fill},digest:digest(fill),cash_delta_micros:String(-cost),pnl_micros:'0',occurred_at:new Date(fill.occurredAtMs)},
   {account_id:'synthetic',event_id:'settlement:settlement',intent_id:'parent',kind:'SETTLEMENT',payload:{...settlement},digest:digest(settlement),cash_delta_micros:String(cash),pnl_micros:String(pnl),occurred_at:new Date(settlement.occurredAtMs)}];
  history.positions=[{id:'parent',realized_pnl_micros:String(pnl)}];
 };
 refresh();return {history,snapshot,parent,fill,settlement,refresh};
}
test('exact settled history accepts winning and losing settlement without authority writes',()=>{
 for(const won of [true,false]){const f=fixture();if(!won){f.settlement.result='NO';f.settlement.payoutMicros='0';f.refresh();}assert.doesNotThrow(()=>verify(f.history,f.snapshot));}
});
for(const [name,change] of [
 ['price above sealed BUY limit',(f:ReturnType<typeof fixture>)=>{f.fill.priceMicros=600000;f.fill.grossMicros='1200000';}],
 ['incorrect gross',(f:ReturnType<typeof fixture>)=>{f.fill.grossMicros='999999';}],
 ['negative fee',(f:ReturnType<typeof fixture>)=>{f.fill.feeMicros='-1';}],
 ['future fill',(f:ReturnType<typeof fixture>)=>{f.fill.occurredAtMs=f.snapshot.observedAtMs+1;}],
 ['settlement before fill',(f:ReturnType<typeof fixture>)=>{f.settlement.occurredAtMs=f.fill.occurredAtMs-1;}],
 ['winning payout inflated',(f:ReturnType<typeof fixture>)=>{f.settlement.payoutMicros='2000001';}],
 ['losing payout nonzero',(f:ReturnType<typeof fixture>)=>{f.settlement.result='NO';f.settlement.payoutMicros='1';}],
 ['settlement fee invented',(f:ReturnType<typeof fixture>)=>{f.settlement.feeMicros='1';}],
 ['wrong filled order',(f:ReturnType<typeof fixture>)=>{f.fill.orderId='other';}],
 ['wrong fill side',(f:ReturnType<typeof fixture>)=>{f.fill.side='NO';}],
 ['wrong fill market',(f:ReturnType<typeof fixture>)=>{f.fill.market='KXBTC15M-OTHER';}],
 ['settlement quantity mismatch',(f:ReturnType<typeof fixture>)=>{f.settlement.quantityHundredths='100';f.settlement.payoutMicros='1000000';}],
] as const)test('reject self-consistent ledger with '+name,()=>{const f=fixture();change(f);f.refresh();assert.throws(()=>verify(f.history,f.snapshot));});
for(const [name,change] of [
 ['extra balanced local event',(f:ReturnType<typeof fixture>)=>{f.history.events.push({...f.history.events[0],event_id:'extra',cash_delta_micros:'0',pnl_micros:'0'});}],
 ['event payload changed',(f:ReturnType<typeof fixture>)=>{f.history.events[0].payload={};}],
 ['event digest changed',(f:ReturnType<typeof fixture>)=>{f.history.events[0].digest='wrong';}],
 ['event target changed',(f:ReturnType<typeof fixture>)=>{f.history.events[0].intent_id='other';}],
 ['event kind changed',(f:ReturnType<typeof fixture>)=>{f.history.events[0].kind='SETTLEMENT';}],
 ['event timestamp changed',(f:ReturnType<typeof fixture>)=>{f.history.events[0].occurred_at=new Date(1);}],
 ['local event missing',(f:ReturnType<typeof fixture>)=>{f.history.events.pop();}],
 ['settlement missing',(f:ReturnType<typeof fixture>)=>{f.snapshot.settlements=[];f.history.events.pop();}],
 ['position missing',(f:ReturnType<typeof fixture>)=>{f.history.positions=[];}],
 ['position P&L changed',(f:ReturnType<typeof fixture>)=>{f.history.positions[0].realized_pnl_micros='0';}],
 ['nonterminal provider order',(f:ReturnType<typeof fixture>)=>{f.snapshot.orders[0].terminal=false;}],
 ['unexplained cash',(f:ReturnType<typeof fixture>)=>{f.snapshot.unexplainedCashActivity=true;}],
 ['incomplete mapped history',(f:ReturnType<typeof fixture>)=>{f.snapshot.complete=false;}],
 ['open position',(f:ReturnType<typeof fixture>)=>{f.snapshot.positions=[{market:f.parent.market,side:'YES',quantityHundredths:'1'}];}],
] as const)test('reject '+name,()=>{const f=fixture();change(f);assert.throws(()=>verify(f.history,f.snapshot));});

const owner='11111111-1111-4111-8111-111111111111',account='synthetic';
function losses(){
 const f=fixture();
 f.settlement.payoutMicros='0';f.settlement.result='NO';f.refresh();
 const a=structuredClone(f.snapshot),b=structuredClone(a);a.observedAtMs-=1000;b.observedAtMs-=500;
 f.snapshot.settlements=[];
 const data={bot:null as string|null,sources:['one','two'],captures:[a,b],tamper:false};
 function accountingFixture(){
  const refs:RetainedZeroFillOrder[]=[];
  const rows=data.captures.map((s,i)=>{
   const source=data.sources[i]!,id='archive-'+i,intentId='zero-'+i;
   const payload={accountId:account,ownerId:owner,intentId,sourceObservationId:source,sourceSnapshotDigest:digest(s),snapshot:s,tradingAuthorized:false};
   refs.push({intentId,clientOrderId:'v13p-'+intentId,orderId:'z'+i,requestDigest:'unused',
    archiveObservationId:id,archiveDigest:digest(payload),sourceObservationId:source,sourceSnapshotDigest:digest(s),sourceObservedAtMs:s.observedAtMs});
   return {id,payload,digest:data.tamper?'corrupt':digest(payload)};
  });
  const db={async query(sql:string,values?:unknown[]){
   assert.match(sql,/^SELECT/);assert.equal(values?.[0],account);
   if(sql.includes('FROM public.v13_production_event WHERE')){
    assert.match(sql,/account_id=\$1 ORDER BY event_id LIMIT 3001 FOR SHARE/);
    return {rows:f.history.events};
   }
   if(sql.includes('strata_owner_bot_selection')){
    assert.equal(values?.[1],owner);return {rows:[{id:account,position_bots:[],bot_id:data.bot}]};
   }
   assert.match(sql,/v13_production_observation/);return {rows};
  }};
  return {refs,db};
 }
 async function read(){
  const {db,refs}=accountingFixture();
  return readChampionLossPairs(db,owner,account,refs,f.history.events);
 }
 async function cash(covered=true,deadline=()=>f.snapshot.observedAtMs){
  const {db,refs}=accountingFixture();
  await verifyChampionCashEvents(db,owner,account,refs,f.snapshot,f.snapshot.settlements,covered,deadline);
 }
 return {...f,data,read,cash};
}
function check(name:string,run:(f:ReturnType<typeof losses>)=>Promise<void>){
 test(name,async t=>{
  const prior=process.env.STRATA_EXECUTION_RUNTIME_ROLE;
  t.after(()=>{if(prior===undefined)delete process.env.STRATA_EXECUTION_RUNTIME_ROLE;else process.env.STRATA_EXECUTION_RUNTIME_ROLE=prior;});
  process.env.STRATA_EXECUTION_RUNTIME_ROLE='CHAMPION';
  await run(losses());
 });
}
check('missing loss fails first, then exact archives plus fresh signed buy reconcile without mutating the provider response',async f=>{
 const before=digest(f.snapshot);assert.throws(()=>verify(f.history,f.snapshot));
 f.history.championLossPairs=await f.read();
 assert.equal(f.history.championLossPairs.length,1);
 assert.doesNotThrow(()=>verify(f.history,f.snapshot));assert.equal(digest(f.snapshot),before);
 f.history.events[1].pnl_micros='0';assert.throws(()=>verify(f.history,f.snapshot));
});
check('current exact result wins and a contradictory result is refused',async f=>{
 const proofs=await f.read();
 const current=[{...f.settlement}];
 assert.equal(championAccountingLosses(current,f.snapshot,proofs),current);
 assert.throws(()=>championAccountingLosses([{...f.settlement,result:'YES'}],f.snapshot,proofs));
});
check('no projection for any other runtime or selected bot',async f=>{
 for(const bot of ['strike-quantitative-v4','strike-quantitative-v5-data','warren-buffett-delayed-cross-v1']){
  f.data.bot=bot;assert.deepEqual(await f.read(),[]);
 }
 f.data.bot=null;process.env.STRATA_EXECUTION_RUNTIME_ROLE='WARREN';assert.deepEqual(await f.read(),[]);
});
check('modified archive commitment is refused',async f=>{f.data.tamper=true;await assert.rejects(f.read);});
for(const [label,mutate] of [
 ['one source',f=>f.data.captures.pop()],
 ['repeated source id',f=>f.data.sources[1]='one'],
 ['duplicated snapshot',f=>f.data.captures[1]=f.data.captures[0]],
 ['mixed credentials',f=>f.data.captures[1].identity.keyFingerprint='other'],
 ['contradictory archive',f=>f.data.captures[1].settlements[0].result='YES'],
 ['unaccounted payout',f=>f.history.events[1].cash_delta_micros='5'],
 ['wrong cost',f=>f.history.events[0].cash_delta_micros='0'],
 ['different account',f=>f.history.events[0].account_id='other'],
 ['extra execution',f=>f.history.events.push(f.history.events[0])],
 ['wrong settlement id',f=>f.history.events[1].event_id='settlement:other'],
 ['prior holding',f=>f.data.captures[0].positions=[{market:f.fill.market}]],
 ['independent clock disagreement',f=>f.data.captures[0].observedAtMs=1],
] as [string,(f:ReturnType<typeof losses>)=>unknown][])check('cannot supplement from '+label,async f=>{
 mutate(f);assert.deepEqual(await f.read(),[]);
});
for(const [label,mutate] of [
 ['without current buy',s=>s.fills=[]],['missing order',s=>s.orders=[]],
 ['changed fill',s=>s.fills[0].feeMicros='0'],['other credential',s=>s.identity.keyFingerprint='other'],
 ['incomplete history',s=>s.complete=false],['open position',s=>s.positions=[{}]],
 ['stale read',s=>s.observedAtMs=5],['unexplained cash',s=>s.unexplainedCashActivity=true],
 ['duplicate fill',s=>s.fills.push(s.fills[0])],['open order',s=>s.orders[0].terminal=false],
] as [string,(s:ReturnType<typeof losses>['snapshot'])=>unknown][])check('refuse '+label,async f=>{
 const proofs=await f.read();mutate(f.snapshot);assert.throws(()=>championAccountingLosses([],f.snapshot,proofs));
});
for(const offset of [-1,0,1])check('reservation at settlement time plus '+offset+' ms',async f=>{
 const clientOrderId='v13p-exit';
 const request={...f.parent.request,clientOrderId,action:'SELL',reduceOnly:true};
 f.history.rows.push({id:'exit',kind:'EXIT',account_id:account,market:f.parent.market,side:'YES',state:'TERMINAL',
  parent_id:'parent',request,filled_hundredths:'0',client_order_id:clientOrderId,exchange_order_id:'exit-id'});
 f.history.expectedRequests.push(request);
 f.snapshot.orders.push({orderId:'exit-id',request,filledHundredths:'0',terminal:true});
 f.history.markers.push({state:'RECONCILED',client_order_id:clientOrderId,position_observed_at_ms:f.settlement.occurredAtMs+offset,initial_position_fp:'2.00'});
 f.history.championLossPairs=await f.read();
 if(offset<0)assert.doesNotThrow(()=>verify(f.history,f.snapshot));
 else assert.throws(()=>verify(f.history,f.snapshot));
});

check('real history reader revalidates archive commitments under the final account lock',async f=>{
 const {identity,observedAtMs:now}=f.snapshot;
 const makeIntent=(id:string)=>{
  const entry=id==='parent';
  const request={...f.parent.request,clientOrderId:'v13p-'+id,market:entry?f.fill.market:'KXBTC15M-ZERO-'+id};
  const decision={identity},policyHash='a'.repeat(64),fee='b'.repeat(64);
  return {...f.parent,id,request,decision,market:request.market,client_order_id:request.clientOrderId,
   parent_id:null,terminal:true,cancel_attempted:false,reserved_micros:'0',filled_hundredths:entry?'200':'0',
   created_at:new Date(now-25000),dispatch_at:new Date(now-24000),exchange_order_id:entry?'order':id,
   policy_hash:policyHash,fee_fingerprint:fee,capability_digest:digest({id,request,decision,policyHash,fee})};
 };
 const intents=['parent','first','second'].map(makeIntent);
 const positions=intents.map(i=>({account_id:account,id:i.id,market:i.market,side:'YES',basis_micros:'0',quantity_hundredths:'0',
  realized_pnl_micros:i.id==='parent'?f.history.positions[0].realized_pnl_micros:'0'}));
 const archives=f.data.captures.map((snapshot,i)=>{
  const intent=intents[i+1]!;
  snapshot.orders.push({orderId:intent.id,request:intent.request,filledHundredths:'0',terminal:true});
  const summary=reconciliationObservation(snapshot);
  const payload={accountId:account,ownerId:owner,intentId:intent.id,sourceObservationId:'obs-'+i,version:1,
   authority:'OPERATOR_HISTORY_RECOVERY_ONLY',sourceObservationDigest:digest(summary),
   sourceSnapshotDigest:summary.fullSnapshotDigest,snapshot,tradingAuthorized:false};
  return {id:'receipt-'+i,account_id:account,kind:'TERMINAL_ZERO_FILL_ARCHIVE_V1',payload,digest:digest(payload),
   observed_at:new Date(now-10),source_id:payload.sourceObservationId,source_kind:'RECONCILIATION',
   source_payload:summary,source_digest:digest(summary),source_observed_at:new Date(snapshot.observedAtMs+10),
   owner_id:owner,has_financial_events:false,nonzero_position:false};
 });
 let locked=false;
 const db={async query(sql:string){
  assert.match(sql,/^SELECT/);
  if(sql.startsWith('SELECT id FROM public.v13_production_account')){locked=sql.includes('FOR UPDATE');return {rows:[{id:account}]};}
  if(sql.includes('pg_catalog.pg_constraint'))return {rows:[{relation:'reservations'},{relation:'receipts'}]};
  if(sql.includes('strata_owner_bot_selection'))return {rows:[{id:account,bot_id:null,position_bots:[]}]};
  if(sql.includes('TERMINAL_ZERO_FILL_ARCHIVE_V1')||sql.startsWith('SELECT id,payload,digest'))return {rows:archives};
  if(sql.includes('FROM public.v13_production_intent i'))return {rows:intents};
  if(sql.includes('FROM public.v13_production_event e'))return {rows:f.history.events};
  if(sql.includes('FROM public.v13_production_position p'))return {rows:positions};
  if(/PROVEN_NOT_POSTED|strata_emergency_exit_reservations|strata_protective_exit_reconciliations|strata_economic_exit_discharge/.test(sql))return {rows:[]};
  throw Error('unexpected query');
 }};
 const first=await readReconciledReleaseRenewalHistory(db,account,owner);
 assert.equal(locked,false);assert.equal(first.championLossPairs?.length,1);
 const final=await readReconciledReleaseRenewalHistory(db,account,owner,true);
 assert.equal(locked,true);assert.equal(first.reconciliationDigest,final.reconciliationDigest);
 assert.doesNotThrow(()=>verify(final,f.snapshot));
 assert.ok(final.retainedZeroFillOrders);
 const hook={async query(sql:string){
  if(sql.includes('FROM public.v13_production_event WHERE'))return {rows:f.history.events};
  return db.query(sql);
 }};
 await verifyChampionCashEvents(hook,owner,account,final.retainedZeroFillOrders,f.snapshot,[],true,()=>now);
 archives[0]!.payload.snapshot.settlements[0].result='YES';
 await assert.rejects(readReconciledReleaseRenewalHistory(db,account,owner,true));
});

check('locked cash verification reconciles an archived loss without adding to the signed snapshot',async f=>{
 const before=digest(f.snapshot);
 await f.cash();
 assert.equal(digest(f.snapshot),before);
 await assert.rejects(f.cash(false));
});
check('the original deadline is enforced on both sides of the archive read',async f=>{
 for(const stop of [1,2,3,4]){
  let calls=0;
  await assert.rejects(f.cash(true,()=>{if(++calls===stop)throw Error('expired');return f.snapshot.observedAtMs;}),/expired/);
 }
});
for(const [name,mutate] of [
 ['unavailable archive',f=>f.data.captures.pop()],
 ['unrelated runtime',f=>f.data.bot='strike-quantitative-v4'],
 ['another owner',f=>f.history.events[0].account_id='not-the-owner'],
 ['unaccounted ledger event',f=>f.history.events.push({...f.history.events[1],event_id:'settlement:extra'})],
 ['contradictory current result',f=>f.snapshot.settlements=[{...f.settlement,result:'YES'}]],
 ['unmatched current fill',f=>f.snapshot.fills.push({...f.fill,id:'another',market:'another'})],
 ['changed P&L',f=>f.history.events[1].pnl_micros='1'],
 ['changed current balance state',f=>f.snapshot.cashExact=false],
 ['ambiguous record',f=>f.history.events.push(f.history.events[0])],
 ['corrupt prior digest',f=>f.data.tamper=true],
] as [string,(f:ReturnType<typeof losses>)=>unknown][])check('locked cash rejects '+name,async f=>{
 mutate(f);await assert.rejects(f.cash());
});
