import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync} from 'node:crypto';
import {createHeldUnknownAccountingRecovery} from './ownerUnknownRecoveryHeld';
import {OWNER_UNKNOWN_ACCOUNTING_CONFIRMATION,ownerUnknownEvidenceDigest as hash} from './ownerUnknownRecoveryPlan';
import {dedicatedSignerFingerprint} from './commissioning';
import {readOwnedKalshiFeeds} from './personalExchangeRead';
import {digest} from '../v13-production/types';
const owner='11111111-1111-4111-8111-111111111111',target='22222222-2222-4222-8222-222222222222';
const receiptId='33333333-3333-4333-8333-333333333333',now=Date.parse('2026-11-08T23:30:00Z');
const material={keyId:'synthetic-key',privateKey:generateKeyPairSync('rsa',{modulusLength:2048}).privateKey.export({type:'pkcs8',format:'pem'}).toString()};
const fingerprint=dedicatedSignerFingerprint(material.keyId,material.privateKey)!;
const input={ownerId:owner,targetIntentId:target,fenceReceiptId:receiptId,confirmation:OWNER_UNKNOWN_ACCOUNTING_CONFIRMATION};
function fixture(change=''){
 const account={id:'synthetic-account',owner_user_id:owner,kalshi_connection_id:'connection',subaccount:1,exchange_index:2,
  key_fingerprint:fingerprint,revision:'8',cash_micros:'25000000',reserved_micros:'6000000',
  blocked_reason:'personal_exchange_history_unreconciled',kill_switch:true,execution_enabled:false,
  commissioned:true,cash_precision_verified:true,state:'killed',arm_requested:false,account_kill:true,
  fencing_token:'8',lease_owner:owner,credential_fingerprint:fingerprint,
  revisions:{account:'28',lease:'29',credential:'10',policy:'11',financial:'12',provider:'13'}};
 const request={market:'KXBTC15M-SYNTHETIC',side:'NO',action:'BUY',contracts:3,limitMicros:430000,
  timeInForce:'IOC',reduceOnly:false,clientOrderId:'synthetic-client'};
 const intent={id:target,account_id:account.id,kind:'ENTRY',state:'UNKNOWN',terminal:false,
  created_at:new Date(now-100000),request,reserved_micros:'6000000',filled_hundredths:'0',
  exchange_order_id:'synthetic-order',client_order_id:request.clientOrderId,
  decision:{},policy_hash:'policy',fee_fingerprint:'fee',capability_digest:'capability',row_revision:'30'};
 const dischargeScenario=['dischargedExit','dischargeUnevidenced','dischargeContradiction','dischargeChanged','dischargeInvalid','dischargeForeign','dischargePlusLiveExit'].includes(change);
 const oldExit={...intent,id:'old-exit',kind:'EXIT',created_at:new Date(now-90000),
  request:{...request,action:'SELL',reduceOnly:true,clientOrderId:'old-exit-client'},
  reserved_micros:'0',exchange_order_id:null,client_order_id:'old-exit-client'};
 const settlement={id:request.market+':'+new Date(now-50000).toISOString(),market:request.market,side:'NO',result:'YES',quantityHundredths:'300',
  payoutMicros:'0',feeMicros:'0',occurredAtMs:now-50000};
 const receiptPayload={accountId:account.id,ownerId:owner,exitId:oldExit.id,parentId:'parent',reservationId:'reservation',
  settlementEventId:'settlement:'+settlement.id,settlementDigest:digest(settlement),bookingRequestId:'book',
  bookingDigest:'book-digest',transportOutcome:'UNKNOWN',tradingAuthorized:false,exitRequest:oldExit.request,exitCapabilityDigest:'capability'};
 const discharge={execution_account_id:account.id,client_order_id:oldExit.client_order_id,payload:receiptPayload,
  payload_digest:digest(receiptPayload),owner_user_id:owner,exit_intent_id:oldExit.id,entry_intent_id:'parent',
  reservation_id:'reservation',settlement_event_id:receiptPayload.settlementEventId,
  settlement_digest:receiptPayload.settlementDigest,booking_request_id:'book',booking_digest:'book-digest',
  exit_request:oldExit.request,exit_capability_digest:'capability',row_revision:'31'};
 const payload={ownerId:owner,accountId:account.id,targetIntentId:target,priorToken:'7',nextToken:'8',
  priorRevision:'7',nextRevision:'8',financialStateChanged:false,tradingAuthorized:false,attemptClaimRequired:true};
 let accountReads=0,signers=0,reads=0,connects=0,clock=now;
 const calls:string[]=[];
 const db={query:async(sql:string)=>{
  calls.push(sql);
  if(sql.startsWith('WITH scoped AS MATERIALIZED')) return {rows:[{id:'synthetic-claim'}]};
  if(sql.startsWith('SELECT a.id')){
   accountReads++;const a=structuredClone(account);
   if(change==='notKilled')a.kill_switch=false;
   if(change==='notFenced')a.state='owned';
   if(change==='metadataAba'&&accountReads>1)a.revisions.lease='99';
   if(change==='wrongOwner')a.owner_user_id='other';
   return {rows:[a]};
  }
  if(sql.startsWith('SELECT payload,digest'))return {rows:change==='missingReceipt'?[]:[{payload,
   digest:change==='badReceipt'?'0'.repeat(64):hash(payload),observed_at:new Date(now-2000)}]};
  if(sql.startsWith('SELECT\n (SELECT count'))return {rows:[{exits:change==='protective'||change==='dischargePlusLiveExit'||
   dischargeScenario&&!sql.includes('strata_has_economic_exit_discharge')?'1':'0',transfers:change==='transfer'?'1':'0'}]};
  if(sql.startsWith('SELECT d.*,d.xmin'))return {rows:dischargeScenario?[{...discharge,
   ...(change==='dischargeChanged'&&accountReads>1?{row_revision:'99'}:{}),
   ...(change==='dischargeForeign'?{payload:{...receiptPayload,accountId:'other'}}:{})}]:[]};
  if(sql.startsWith('SELECT private.strata_has_economic_exit_discharge'))return {rows:[{verified:change!=='dischargeInvalid'}]};
  if(sql.startsWith('SELECT id,account_id,kind'))return {rows:[{...intent,
   ...(change==='terminal'?{state:'TERMINAL',terminal:true}:{}),
   ...(change==='historyRace'&&accountReads>1?{row_revision:'99'}:{})},...(dischargeScenario?[oldExit]:[])]};
  throw Error('unexpected_query');
 },connect:async()=>{connects++;throw Error('offline_positive_collection_reached_ledger_boundary');}};
 const run=createHeldUnknownAccountingRecovery({db:db as never,now:()=>clock,
  isScheduled:()=>change==='running',material:async()=>{signers++;if(change==='signerThrows')throw Error('private-fixture-sentinel');return change==='wrongSigner'?{...material,keyId:'other'}:material;},
  readFeeds:async(creds,at)=>{
   const read=await readOwnedKalshiFeeds(creds,at,async(_c,path)=>{
    reads++;
    if(path.endsWith('/balance'))return {balance_dollars:'23.7200',subaccount:1,exchange_index:2};
    if(path.includes('/historical/'))return {orders:[],fills:[],cursor:''};
    if(path.endsWith('/orders'))return {orders:change==='noOrder'?[]:[{order_id:'synthetic-order',client_order_id:request.clientOrderId,
     ticker:request.market,status:'executed',book_side:'ask',side:'no',action:'buy',yes_price_dollars:'0.5700',
     initial_count_fp:'3.00',fill_count_fp:'3.00'},
     ...(change==='dischargeContradiction'?[{order_id:'old-order',client_order_id:oldExit.client_order_id,
      ticker:request.market,status:'canceled',book_side:'bid',side:'no',action:'sell',yes_price_dollars:'0.5700',
      initial_count_fp:'3.00',fill_count_fp:'0.00'}]:[])],cursor:''};
    if(path.endsWith('/fills'))return {fills:change==='noOrder'?[]:[{trade_id:'synthetic-fill',order_id:'synthetic-order',
     ticker:request.market,count_fp:'3.00',yes_price_dollars:'0.5900',no_price_dollars:'0.4100',fee_cost:'0.0500',
     ts:Math.floor((now-99000)/1000)}],cursor:''};
    if(path.endsWith('/positions'))return {market_positions:[],cursor:''};
    if(path.endsWith('/settlements'))return {settlements:change==='noOrder'||change==='dischargeUnevidenced'?[]:[{ticker:request.market,yes_count_fp:'0.00',
     no_count_fp:'3.00',market_result:'yes',revenue:0,settled_time:new Date(now-50000).toISOString()}],cursor:''};
    throw Error('unexpected_feed');
   });
   if(change==='expired')clock+=16000;
   if(read.ok&&change==='archive')read.historicalCoverageComplete=false;
   return read;
  }});
 return {run:()=>run(input),db,calls,signers:()=>signers,reads:()=>reads,connects:()=>connects};
}
test('actual seven-feed mapper accepts ts-only synthetic losing settlement and reaches only locked ledger boundary',async()=>{
 const f=fixture(),r=await f.run();assert.equal(f.reads(),7);assert.equal(f.signers(),1);assert.equal(f.connects(),1);
 assert.equal(r.ok,false);assert.equal(r.reason,'recovery_accounting_failed');
 assert.equal(f.calls.some(x=>/^(UPDATE|INSERT|DELETE)/.test(x)),false);
});
for(const change of ['notKilled','notFenced','wrongOwner','missingReceipt','badReceipt','protective','transfer','terminal','running'])
 test(`held collector refuses ${change} before signer and provider access`,async()=>{
  const f=fixture(change),r=await f.run();assert.equal(r.ok,false);assert.equal(f.signers(),0);
  assert.equal(f.reads(),0);assert.equal(f.connects(),0);
 });
test('signer fingerprint mismatch refuses before provider access',async()=>{
 const f=fixture('wrongSigner'),r=await f.run();assert.equal(r.ok,false);assert.equal(f.signers(),1);
 assert.equal(f.reads(),0);assert.equal(f.connects(),0);
});
for(const change of ['metadataAba','historyRace','noOrder','expired','archive'])
 test(`post-read ${change} refuses before financial transaction`,async()=>{
  const f=fixture(change),r=await f.run();assert.equal(r.ok,false,JSON.stringify(r));assert.equal(f.reads(),7);
  assert.equal(f.connects(),0);assert.equal(f.calls.some(x=>/^(UPDATE|INSERT|DELETE)/.test(x)),false);
 });

test('discharged historical exit is projected without losing its signed contradiction and receipt checks',async()=>{
 const key='STRATA_ECONOMIC_EXIT_FINALITY_ENABLED',prior=process.env[key];
 try{
  process.env[key]='true';
  const eligible=fixture('dischargedExit');const result=await eligible.run();
  assert.equal(eligible.connects(),1,JSON.stringify(result));assert.equal(eligible.reads(),7);
  for(const change of ['dischargeUnevidenced','dischargeContradiction','dischargeChanged','dischargeInvalid','dischargeForeign','dischargePlusLiveExit']){
   const f=fixture(change),r=await f.run();assert.equal(r.ok,false,change);assert.equal(f.connects(),0,change);
  }
  process.env[key]='false';const disabled=fixture('dischargedExit');
  assert.equal((await disabled.run()).reason,'recovery_independent_exposure_or_transfer_pending');
  assert.equal(disabled.signers(),0);
 }finally{if(prior===undefined)delete process.env[key];else process.env[key]=prior;}
});

test('unexpected failures identify only fixed recovery stages and preserve refusal',async(t)=>{
 const warn=t.mock.method(console,'warn',()=>{});
 const a=fixture('signerThrows'),first=await a.run();
 const b=fixture(),second=await b.run();
 assert.equal(first.reason,'recovery_accounting_failed');
 assert.equal(second.reason,'recovery_accounting_failed');
 assert.ok('accountingCommitted' in first && 'accountingCommitted' in second);
 assert.equal(first.accountingCommitted,false);assert.equal(second.accountingCommitted,false);
 assert.equal(a.reads(),0);assert.equal(b.connects(),1);
 const events=warn.mock.calls.map(c=>JSON.parse(String(c.arguments[0])));
 assert.deepEqual(events,[
  {level:40,event:'strata_owner_unknown_accounting_refused',stage:'signer',commitOutcomeUnverified:false},
  {level:40,event:'strata_owner_unknown_accounting_refused',stage:'ledger_transaction',commitOutcomeUnverified:false},
 ]);
});
