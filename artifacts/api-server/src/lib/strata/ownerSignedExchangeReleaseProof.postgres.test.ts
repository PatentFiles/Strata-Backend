import test from 'node:test';
import assert from 'node:assert/strict';
import {pool} from '@workspace/db';
import {commitCommissioningCashEvidence} from './ownerCommissioningCashTransition';
import type {MatchingCommissioningEvidence} from './ownerSignedExchangeReleaseProof';
import {inspectOwnerSignedExchangeReleaseProof,OWNER_SIGNED_PROOF_ACCOUNT_SQL} from './ownerSignedExchangeReleaseProof';

test('owner signed diagnostic uses concurrent committed row revisions without locks or authority writes',async()=>{
 assert.ok(process.env.V13_DISPOSABLE_DATABASE_URL,'isolated runner required');
 const owner='11111111-1111-4111-8111-111111111111',account='main',fa='22222222-2222-4222-8222-222222222222',pc='33333333-3333-4333-8333-333333333333';
 const at=Date.parse('2026-10-31T15:00:00Z');let now=at;
 const reader=await pool.connect(),writer=await pool.connect();
 const rewrite=(s:string)=>s.replaceAll('public.','proof_public.').replaceAll('private.','proof_private.');
 const q=(s:string,p?:unknown[])=>writer.query(rewrite(s),p);
 const db={query:async(s:string,p?:unknown[])=>{assert.doesNotMatch(s,/\b(UPDATE|INSERT|DELETE|FOR UPDATE|FOR SHARE)\b/i);return reader.query(rewrite(s),p)}};
 try{
 await q(`CREATE SCHEMA proof_public;CREATE SCHEMA proof_private;
 CREATE TABLE public.v13_production_account(id text,owner_user_id uuid,kalshi_connection_id uuid,key_fingerprint text,commissioned boolean,kill_switch boolean,blocked_reason text,cash_precision_verified boolean,cash_micros bigint,initial_cash_micros bigint NOT NULL DEFAULT 25000000,reserved_micros bigint,policy_id text,subaccount int,exchange_index int,execution_enabled boolean);
 CREATE TABLE public.v13_live_money_policy(id text,execution_account_id text,created_by text,state text,fee_policy_version text);
 CREATE TABLE private.kalshi_account_worker_lease(execution_account_id text,owner_user_id uuid,fencing_token bigint,holder_id text,state text,arm_requested boolean,account_kill boolean);
 CREATE TABLE public.financial_accounts(id uuid,user_id uuid,provider text);
 CREATE TABLE private.provider_connections(id uuid,financial_account_id uuid);
 CREATE TABLE private.kalshi_connection_credentials(owner_user_id uuid,financial_account_id uuid,provider_connection_id uuid,role text,revoked_at timestamptz,verified_at timestamptz,verification_reason text,key_fingerprint text,vault_secret_id uuid);
 CREATE TABLE public.v13_production_position(account_id text,quantity_hundredths bigint);
 CREATE TABLE public.v13_production_intent(account_id text,terminal boolean,state text,reserved_micros bigint,request jsonb,created_at timestamptz,id text,evaluation_id text);
 CREATE TABLE private.strata_emergency_exit_reservations(execution_account_id text,state text,market_ticker text);`);
 await q("INSERT INTO public.v13_production_account VALUES($1,$2,$3,'key',true,false,NULL,true,25000000,25000000,0,'policy',1,2,true)",[account,owner,fa]);
 await q("INSERT INTO public.v13_live_money_policy VALUES('policy',$1,$2,'APPROVED','fee')",[account,owner]);
 await q("INSERT INTO public.financial_accounts VALUES($1,$2,'kalshi')",[fa,owner]);await q('INSERT INTO private.provider_connections VALUES($1,$2)',[pc,fa]);
 await q("INSERT INTO private.kalshi_connection_credentials VALUES($1,$2,$3,'restricted_execution',NULL,now(),'credential_verified','key',$4)",[owner,fa,pc,'44444444-4444-4444-8444-444444444444']);
 const addLease=()=>q("INSERT INTO private.kalshi_account_worker_lease VALUES($1,$2,24,'held','released',false,false)",[account,owner]);await addLease();
 // Match reviewed production index shapes. Disabling seqscan locally tests
 // index eligibility, not a production latency/performance claim.
 await q(`CREATE UNIQUE INDEX account_pair ON public.v13_production_account(owner_user_id,subaccount,exchange_index) WHERE owner_user_id IS NOT NULL;
 CREATE UNIQUE INDEX policy_id ON public.v13_live_money_policy(id);
 CREATE UNIQUE INDEX lease_account ON private.kalshi_account_worker_lease(execution_account_id);
 CREATE UNIQUE INDEX financial_id ON public.financial_accounts(id);
 CREATE UNIQUE INDEX provider_id_account ON private.provider_connections(id,financial_account_id);
 CREATE INDEX credential_owner ON private.kalshi_connection_credentials(owner_user_id,provider_connection_id);
 CREATE INDEX owned_positions ON public.v13_production_position(account_id) WHERE quantity_hundredths>0;
 CREATE UNIQUE INDEX account_intents ON public.v13_production_intent(account_id,evaluation_id);
 CREATE INDEX unresolved_exits ON private.strata_emergency_exit_reservations(execution_account_id,market_ticker) WHERE state IN ('PREPARED','DISPATCHED','UNKNOWN');`);
 await reader.query('BEGIN');await reader.query('SET LOCAL enable_seqscan=off');
 const plan=JSON.stringify((await reader.query('EXPLAIN (FORMAT JSON) '+rewrite(OWNER_SIGNED_PROOF_ACCOUNT_SQL),[owner])).rows);
 await reader.query('ROLLBACK');
 for(const name of ['owned_positions','account_intents','unresolved_exits'])assert.ok(plan.includes(name),name);
 assert.doesNotMatch(OWNER_SIGNED_PROOF_ACCOUNT_SQL,/production_observation|jsonb_agg|string_agg|FOR UPDATE|FOR SHARE/i);
 console.log('Exact held revision query: indexed position/intent/unresolved-exit probes eligible; no history aggregate');
 let mutate:()=>Promise<unknown>=async()=>{},late:()=>Promise<unknown>=async()=>{};let reads=0;
 const run=(coverage:true|false|"missing"=true)=>inspectOwnerSignedExchangeReleaseProof(owner,{db,now:()=>now,material:async()=>({keyId:'fixture',privateKey:'fixture'}),
  read:async()=>{reads++;await mutate();return {ok:true,observedAtMs:at,...(coverage==="missing"?{}:{historicalCoverageComplete:coverage}),cashMicros:'25000000',orders:[],fills:[],positions:[],settlements:[]}},
  feeProbe:async()=>({ok:true}),v4:async()=>{await late();return {ok:true,checks:{protectiveExitRelease:false,ownerShaApproval:false}}}
 } as never);
 assert.equal((await run()).ok,true,'STOP while saved execution_enabled=true');
 for(const coverage of [false,"missing"] as const){
  const before=reads,r=await run(coverage);
  assert.equal(r.ok,false);assert.equal(r.reason,'personal_exchange_history_unreconciled');
  assert.equal(reads,before+1);assert.equal(r.signedExchangeReadAttempted,true);
  assert.equal(r.authenticatedExchangeFlat,false);assert.equal(r.apiMarketFeeMetadataVerified,false);
  assert.equal(r.tradingAuthorized,false);assert.equal(r.liveEligible,false);
  assert.equal(r.recordPersisted,false);assert.equal(r.ordersSubmitted,false);
 }
 const races=[
  "UPDATE private.kalshi_account_worker_lease SET arm_requested=true",
  "UPDATE private.kalshi_account_worker_lease SET arm_requested=true; UPDATE private.kalshi_account_worker_lease SET arm_requested=false",
  "UPDATE private.kalshi_account_worker_lease SET fencing_token=26",
  "UPDATE private.kalshi_connection_credentials SET revoked_at=now(); UPDATE private.kalshi_connection_credentials SET revoked_at=NULL",
  "UPDATE private.kalshi_connection_credentials SET key_fingerprint='new'",
  "UPDATE public.financial_accounts SET provider='kalshi'",
  "UPDATE private.provider_connections SET financial_account_id=financial_account_id",
  "UPDATE public.v13_production_account SET cash_micros=cash_micros",
  "INSERT INTO public.v13_production_position VALUES('main',100)",
  "INSERT INTO private.strata_emergency_exit_reservations (execution_account_id,state) VALUES('main','UNKNOWN')"
 ];
 for(const sql of races){
  mutate=async()=>{for(const statement of sql.split(";").filter(x=>x.trim()))await q(statement)};const result=await run();assert.equal(result.ok,false,sql);assert.equal(result.reason,'account_changed_during_signed_diagnostic',sql);assert.equal(result.signedExchangeReadAttempted,true);
  await q("UPDATE private.kalshi_account_worker_lease SET arm_requested=false,state='released';UPDATE private.kalshi_connection_credentials SET key_fingerprint='key',revoked_at=NULL;DELETE FROM public.v13_production_position;DELETE FROM private.strata_emergency_exit_reservations");
 }
 mutate=async()=>{};late=async()=>{await q('UPDATE private.kalshi_account_worker_lease SET arm_requested=true')};assert.equal((await run()).ok,false,'post-fee/readiness race caught');
 await q('UPDATE private.kalshi_account_worker_lease SET arm_requested=false');late=async()=>{now=at+45001};assert.equal((await run()).reason,'signed_exchange_read_stale');now=at;late=async()=>{};
 await q('DELETE FROM private.kalshi_account_worker_lease;UPDATE public.v13_production_account SET kill_switch=true');assert.equal((await run()).ok,true,'legitimate KILL no-worker onboarding');
 mutate=addLease;assert.equal((await run()).reason,'account_changed_during_signed_diagnostic','absent worker created during read');
 mutate=async()=>{};assert.equal((await run()).ok,true,'existing KILL released worker');
 await q("UPDATE private.kalshi_account_worker_lease SET state='owned'");const before=reads;assert.equal((await run()).ok,false);assert.equal(reads,before,'unsafe killed worker never loads exchange');
 }finally{reader.release();writer.release();await pool.end();}
});

import pg from 'pg';
import {digest,type Snapshot,type Fill,type Settlement} from '../v13-production/types';
import {reconciliationObservation} from '../v13-production/reconciliationObservation';
import {readRetainedZeroFillOrders} from './retainedZeroFillOrderEvidence';
import {verifyChampionCashEvents} from './championArchivedLoss';

// Disposable server only. Keep fixture objects, synthetic data and role inside
// one transaction. No production schema changes or exchange connections.
test('restricted Champion cash reader verifies 111 events and 13 receipts without mutating signed evidence',async t=>{
 const url=process.env.V13_DISPOSABLE_DATABASE_URL;
 assert.ok(url&&url===process.env.DATABASE_URL&&/^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/.test(url));
 const c=new pg.Client({connectionString:url});
 await c.connect();
 const role=process.env.STRATA_EXECUTION_RUNTIME_ROLE;
 try{
  await c.query(`BEGIN;
   CREATE ROLE proof_cash_reader NOLOGIN NOSUPERUSER NOBYPASSRLS;
   CREATE SCHEMA proof_cash;
   SET LOCAL search_path=proof_cash,pg_catalog;
   CREATE TABLE v13_production_account(id text PRIMARY KEY,owner_user_id uuid);
   CREATE TABLE strata_owner_bot_selection(execution_account_id text,owner_user_id uuid,bot_id text);
   CREATE TABLE v13_production_intent(id text,account_id text,kind text,market text,side text,decision jsonb,direct_source_id text);
   CREATE TABLE v13_production_position(id text,account_id text,market text,side text,quantity_hundredths bigint,basis_micros bigint,realized_pnl_micros bigint);
   CREATE TABLE v13_production_event(account_id text,event_id text PRIMARY KEY,intent_id text,kind text,digest text,
    payload jsonb,cash_delta_micros bigint,pnl_micros bigint,occurred_at timestamptz);
   CREATE TABLE v13_production_observation(account_id text,id text PRIMARY KEY,kind text,payload jsonb,digest text,observed_at timestamptz);
   GRANT USAGE ON SCHEMA proof_cash TO proof_cash_reader;
   GRANT SELECT ON ALL TABLES IN SCHEMA proof_cash TO proof_cash_reader;
   GRANT UPDATE(event_id) ON v13_production_event TO proof_cash_reader;`);
  const owner='11111111-1111-4111-8111-111111111111',account='cash-fixture',at=1800000000000;
  const identity={subaccount:1,exchangeIndex:2,keyFingerprint:'b'.repeat(64)};
  await c.query('INSERT INTO v13_production_account VALUES ($1,$2)',[account,owner]);
  const snapshot:Snapshot={identity,observedAtMs:at,historyFromMs:0,complete:true,authenticated:true,
   cashExact:true,cashMicros:'25000000',orders:[],fills:[],positions:[],settlements:[],unexplainedCashActivity:false};
  const event=async(id:string,kind:string,value:Fill|Settlement,cash:number,pnl:number)=>{
   await c.query('INSERT INTO v13_production_event VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
    [account,kind.toLowerCase()+':'+value.id,id,kind,digest(value),value,cash,pnl,new Date(value.occurredAtMs)]);
  };
  for(let i=0;i<31;i++){
   const id='i'+i,market='KXBTC15M-TEST-'+i,n=i===0?1:i<=19?3:2;
   const request={clientOrderId:'v13p-'+id,market,side:'YES',action:'BUY',limitMicros:450000,
    contracts:n,reduceOnly:false,timeInForce:'IOC'} as const;
   snapshot.orders.push({orderId:id,request,terminal:true,filledHundredths:String(n*100)});
   for(let j=0;j<n;j++){
    const f:Fill={id:id+'-'+j,orderId:id,clientOrderId:request.clientOrderId,market,side:'YES',action:'BUY',
     priceMicros:450000,quantityHundredths:'100',grossMicros:'450000',feeMicros:'10000',occurredAtMs:at-5000+j};
    snapshot.fills.push(f);await event(id,'FILL',f,-460000,0);
   }
   const s:Settlement={id:'s'+i,market,side:'YES',result:'NO',quantityHundredths:String(n*100),
    payoutMicros:'0',feeMicros:'0',occurredAtMs:at-4000};
   snapshot.settlements.push(s);await event(id,'SETTLEMENT',s,0,-460000*n);
  }
  assert.equal(snapshot.fills.length,80);
  const intents:Record<string,unknown>[]=[];
  for(let i=0;i<13;i++){
   const id='z'+i,market='KXBTC15M-ZERO-'+i,request={clientOrderId:'v13p-'+id,market,side:'YES',action:'BUY',
    limitMicros:450000,contracts:1,reduceOnly:false,timeInForce:'IOC'} as const;
   const decision={identity},policyHash='c'.repeat(64),fee='d'.repeat(64);
   intents.push({id,account_id:account,request,decision,market,kind:'ENTRY',state:'TERMINAL',terminal:true,side:'YES',
    filled_hundredths:'0',reserved_micros:'0',cancel_attempted:false,parent_id:null,exchange_order_id:id,
    client_order_id:request.clientOrderId,created_at:new Date(at-3000),dispatch_at:new Date(at-2800),
    policy_hash:policyHash,fee_fingerprint:fee,capability_digest:digest({id,request,decision,policyHash,fee})});
   const source=structuredClone(snapshot);source.observedAtMs=at-2000+i;
   source.orders.push({orderId:id,request,filledHundredths:'0',terminal:true});
   const summary=reconciliationObservation(source);
   const payload={accountId:account,ownerId:owner,intentId:id,sourceObservationId:'source'+i,version:1,
    authority:'OPERATOR_HISTORY_RECOVERY_ONLY',sourceObservationDigest:digest(summary),
    sourceSnapshotDigest:summary.fullSnapshotDigest,snapshot:source,tradingAuthorized:false};
   await c.query(`INSERT INTO v13_production_observation VALUES
    ($1,$2,'RECONCILIATION',$3,$4,$5),($1,$6,'TERMINAL_ZERO_FILL_ARCHIVE_V1',$7,$8,$9)`,
    [account,'source'+i,summary,digest(summary),new Date(source.observedAtMs+1),'receipt'+i,payload,digest(payload),new Date(at-100)]);
  }
  snapshot.settlements.shift();
  const original=digest(snapshot);
  await c.query('SET LOCAL ROLE proof_cash_reader');
  process.env.STRATA_EXECUTION_RUNTIME_ROLE='CHAMPION';
  const db={query:(sql:string,args?:unknown[])=>{
   assert.match(sql,/^SELECT/);
   return c.query(sql.replaceAll('public.','proof_cash.').replaceAll('private.','proof_cash.'),args);
  }};
  const start=performance.now();
  const refs=await readRetainedZeroFillOrders(db,account,intents,true);
  assert.equal(refs.length,13);
  const deadline=()=>{const elapsed=performance.now()-start;assert.ok(elapsed<5000);return at+Math.floor(elapsed);};
  await verifyChampionCashEvents(db,owner,account,refs,snapshot,snapshot.settlements,true,deadline);
  t.diagnostic('synthetic locked projection in '+Math.ceil(performance.now()-start)+' ms');
  assert.equal(digest(snapshot),original);
  await assert.rejects(verifyChampionCashEvents(db,'22222222-2222-4222-8222-222222222222',account,refs,snapshot,snapshot.settlements,true,()=>at),/owner_scope/);
  const changed=structuredClone(snapshot);changed.fills[0]!.feeMicros='0';
  await assert.rejects(verifyChampionCashEvents(db,owner,account,refs,changed,changed.settlements,true,()=>at),/champion_archived_loss_unverified/);
 }finally{
  if(role===undefined)delete process.env.STRATA_EXECUTION_RUNTIME_ROLE;else process.env.STRATA_EXECUTION_RUNTIME_ROLE=role;
  try{await c.query('ROLLBACK');}finally{await c.end();}
 }
});

test('ARM preserves only the fixed Champion archive refusal and rolls back without exposing details',async()=>{
 const owner='11111111-1111-4111-8111-111111111111',at=1800000000000;
 const feeds={ok:true as const,observedAtMs:at,cashMicros:'25000000',historicalCoverageComplete:true,
  orders:[],fills:[],positions:[],settlements:[]};
 const evidence:MatchingCommissioningEvidence={account:{id:'cash-fixture',owner_id:owner},feeds,
  snapshot:{...feeds,identity:{subaccount:1,exchangeIndex:2,keyFingerprint:'b'.repeat(64)},historyFromMs:0,
   complete:true,authenticated:true,cashExact:true,unexplainedCashActivity:false},
  initialFundingCandidate:false,historyDigest:digest([])};
 for(const [reason,expected] of [
  ['champion_archived_loss_unverified','champion_archived_loss_unverified'],
  ['champion_archived_loss_unverified: private fixture','commissioning_cash_reconciliation_refused'],
 ] as const){
  const calls:string[]=[];
  const db={connect:async()=>({
   async query(sql:string){
    const verb=sql.split(' ')[0]!;
    calls.push(verb);
    if(verb!=='BEGIN'&&verb!=='ROLLBACK')throw Error(reason);
    return {rows:[]};
   },
   release(){calls.push('release');},
  })} as unknown as typeof pool;
  const result=await commitCommissioningCashEvidence(owner,evidence,null,db,()=>at);
  assert.equal(result.ok,false);
  assert.equal(result.reason,expected);
  assert.equal(result.recordPersisted,false);
  assert.equal(result.transferAttempted,false);
  assert.deepEqual(calls,['BEGIN','SELECT','ROLLBACK','release']);
 }
});
