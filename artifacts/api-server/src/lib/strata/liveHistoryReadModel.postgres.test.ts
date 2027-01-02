import test,{after,before} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {pool} from "@workspace/db";
import {V13_CHAMPION_PARAMETER_SET,V13_CHAMPION_PARAMETER_HASH} from '@workspace/v13-strategy';
import {PARAMETER_HASH as STRIKE_PARAMETER_HASH,STRIKE as STRIKE_CONFIG} from '../strike/v4/spec';
import {normalizeLiveDecision,writeLiveDecisionBatch,liveAnalyticsFailure,normalizeLinkedLiveDecision,confirmedBatch} from "../v13-production/liveDecisionAnalytics";
import {readLiveHistory,readLiveHistoryAccounts,parseLiveHistoryQuery,LiveHistoryRequestError} from "./liveHistoryReadModel";
const url=process.env.V13_DISPOSABLE_DATABASE_URL;
assert.match(url??"",/^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/);
assert.equal(process.env.DATABASE_URL,url);
assert.equal(process.env.NODE_ENV,"test");
const A="10000000-0000-4000-8000-000000000001",B="20000000-0000-4000-8000-000000000002",ADMIN="30000000-0000-4000-8000-000000000003";
const now=Date.now(),sha="a".repeat(40);
const owner={subject:A,role:"STANDARD"},admin={subject:ADMIN,role:"ADMIN"};
const base={ownerId:A,accountId:"account-a",releaseSha:sha,observedAtMs:now-1000,
 stage:"OBSERVATION" as const,outcome:"PASS" as const,reasonCode:"no_fresh_cross",reasonDetail:"No new crossing",
 market:"KXBTC15M-TEST",configuredStakeCents:500,allocationPreset:"preset",facts:{btcPrice:50000,target:50001,velocity:0}};
before(async()=>{
 // Disposable, exact projection-column fixture; no provider or execution.
 await pool.query(`CREATE TABLE public.profiles(id uuid PRIMARY KEY,role text,display_name text);
 CREATE TABLE public.v13_production_account(id text PRIMARY KEY,owner_user_id uuid,subaccount int,exchange_index int);
 CREATE TABLE public.v13_live_money_policy(execution_account_id text,policy_hash text,version int,strategy_version text,strategy_parameter_hash text);
 CREATE TABLE public.v13_production_intent(id text PRIMARY KEY,account_id text,market text,side text,kind text,state text,
 terminal boolean,created_at timestamptz,filled_hundredths bigint,exchange_order_id text,parent_id text,evaluation_id text,
 direct_source_id text,decision jsonb,request jsonb,policy_hash text,client_order_id text,dispatch_at timestamptz);
 CREATE TABLE public.v13_production_position(id text PRIMARY KEY,account_id text,quantity_hundredths bigint,realized_pnl_micros bigint);
 CREATE TABLE public.v13_production_event(account_id text,event_id text,intent_id text,kind text,payload jsonb,cash_delta_micros bigint,pnl_micros bigint,occurred_at timestamptz);
 CREATE TABLE public.v13_production_observation(id text,account_id text,kind text,payload jsonb,observed_at timestamptz);
 CREATE ROLE anon;CREATE ROLE authenticated;CREATE ROLE service_role;`);
 await pool.query(readFileSync("../../lib/db/drizzle/0050_strata_live_decision_history.sql","utf8"));
 // The exact live-history read model requires historical owner selection evidence.
 // Disposable fixture creates only the read columns; production migrations own the actual table.
 await pool.query(`CREATE TABLE private.strata_strike_v4_live_source(
  id uuid PRIMARY KEY,execution_account_id text,owner_user_id uuid,market_ticker text,original_evidence jsonb)`);
 await pool.query(`CREATE TABLE private.strata_protective_exit_local_no_send(
  reservation_id uuid PRIMARY KEY,owner_user_id uuid NOT NULL,execution_account_id text NOT NULL,
  client_order_id text NOT NULL,market_ticker text NOT NULL,reducing_side text NOT NULL,reason text NOT NULL,
  UNIQUE(execution_account_id,client_order_id))`);
 await pool.query(`CREATE TABLE private.strata_owner_bot_selection_history(
  execution_account_id text NOT NULL,owner_user_id uuid NOT NULL,
  to_bot_id text NOT NULL,approved_at timestamptz NOT NULL,
  release_sha text NOT NULL,revision bigint NOT NULL)`);
 await pool.query("INSERT INTO public.profiles VALUES($1,'STANDARD','Owner A'),($2,'STANDARD','Owner B'),($3,'ADMIN','Administrator')",[A,B,ADMIN]);
 await pool.query("INSERT INTO public.v13_production_account VALUES('account-a',$1,1,2),('account-b',$2,1,2)",[A,B]);
 const row=normalizeLiveDecision(base)!;
 assert.equal(await writeLiveDecisionBatch(pool,[row]),1);
 assert.equal(await writeLiveDecisionBatch(pool,[row]),0);
 assert.equal(await writeLiveDecisionBatch(pool,[normalizeLiveDecision({...base,ownerId:B})!]),0);
 assert.equal(await writeLiveDecisionBatch(pool,[normalizeLiveDecision({...base,ownerId:B,accountId:"account-b",reasonCode:"strategy_pass"})!]),1);
 await pool.query(`INSERT INTO public.v13_live_money_policy VALUES('account-a','policy-hash',2,'V1.3','parameter-hash');
 INSERT INTO public.v13_production_intent VALUES
 ('entry-1','account-a','KXBTC15M-TEST','YES','ENTRY','TERMINAL',true,clock_timestamp()-interval '3 seconds',300,'real-order',NULL,'old-eval',NULL,
 '{"configuredStakeCents":500,"source":{"signal":"SCOUT","entry_offer":0.49}}','{"limitMicros":490000}','policy-hash'),
 ('blocked-exit','account-a','KXBTC15M-TEST','YES','EXIT','BLOCKED',true,clock_timestamp()-interval '2 seconds',0,NULL,'entry-1',NULL,NULL,'{}','{}','policy-hash');
 INSERT INTO public.v13_production_position VALUES('entry-1','account-a',0,1477500);
 INSERT INTO public.v13_production_event VALUES
 ('account-a','fill:one','entry-1','FILL','{"action":"BUY","feeMicros":"52500","grossMicros":"1470000","priceMicros":490000,"quantityHundredths":"300"}',-1522500,0,clock_timestamp()-interval '3 seconds'),
 ('account-a','settlement:one','entry-1','SETTLEMENT','{"feeMicros":"0","payoutMicros":"3000000"}',3000000,1477500,clock_timestamp()-interval '1 second');
 INSERT INTO public.v13_production_observation VALUES('reason-one','account-a','PROVEN_NOT_POSTED','{"id":"blocked-exit","reason":"production_prepared_entry_expired"}',clock_timestamp());`);
});
after(()=>pool.end());
test("immutable, private, scoped decision journal",async()=>{
 const grants=await pool.query("SELECT relrowsecurity FROM pg_class WHERE oid='private.strata_live_decision_log_v1'::regclass");
 assert.equal(grants.rows[0].relrowsecurity,true);
 const acl=await pool.query("SELECT has_table_privilege('authenticated','private.strata_live_decision_log_v1','SELECT') AS allowed");
 assert.equal(acl.rows[0].allowed,false);
 await assert.rejects(pool.query("UPDATE private.strata_live_decision_log_v1 SET reason_code='fake'"),/live_decision_immutable/);
 await assert.rejects(pool.query("DELETE FROM private.strata_live_decision_log_v1"),/live_decision_immutable/);
});
test("owner isolation, administrator scope, rejected forged role and safe filters",async()=>{
 const mine=await readLiveHistory(owner,{});
 assert.equal(mine.rows.length,3);
 assert.ok(mine.rows.every(r=>r.account_id==="account-a"));
 assert.equal((await readLiveHistory(owner,{account:"account-b"})).rows.length,0);
 await assert.rejects(readLiveHistory(owner,{scope:"all"}),e=>e instanceof LiveHistoryRequestError&&e.status===403);
 await assert.rejects(readLiveHistory({...owner,role:"ADMIN"},{scope:"all"}),e=>e instanceof LiveHistoryRequestError&&e.status===403);
 const all=await readLiveHistory(admin,{scope:"all"});
 assert.equal(all.rows.length,4);
 assert.equal(all.accounts.length,2);
 assert.equal((await readLiveHistory(admin,{scope:"all",status:"PASS",reason:"strategy_pass"})).rows.length,1);
 assert.throws(()=>parseLiveHistoryQuery({scope:"all",to:"invalid"},admin),LiveHistoryRequestError);
 assert.throws(()=>parseLiveHistoryQuery({limit:"101"},owner),LiveHistoryRequestError);
});
test("actual ledger P&L and fees counted once; no fill or P&L for PASS/blocked",async()=>{
 const page=await readLiveHistory(owner,{});
 assert.equal(page.summary.submittedOrders,1);
 assert.equal(page.summary.fills,1);
 assert.equal(page.summary.wins,1);
 assert.equal(page.summary.netPnlMicros,"1477500");
 assert.equal(page.summary.feeMicros,"52500");
 assert.equal(page.summary.passes,1);
 assert.equal(page.summary.evaluations,1);
 assert.equal(page.summary.blockedRecords,1);
 assert.equal(page.rows.find(r=>r.status==="PASS")?.net_pnl_micros,null);
 assert.equal(page.rows.find(r=>r.status==="BLOCKED")?.submitted_orders,0);
 assert.equal(page.rows.find(r=>r.status==="SETTLED_WIN")?.net_pnl_micros,"1477500");
 assert.equal((page.rows.find(r=>r.status==="SETTLED_WIN")?.details as Record<string,unknown>)?.closedTradeGrossPnlMicros,"1530000");
 assert.equal(page.coverage.historicalPassesBackfilled,false);
});
test("cursor pages retain distinct rows",async()=>{
 const a=await readLiveHistory(admin,{scope:"all",limit:"2"});
 assert.ok(a.nextCursor);
 const b=await readLiveHistory(admin,{scope:"all",limit:"2",from:a.from,to:a.to,cursor:a.nextCursor!});
 assert.equal(new Set([...a.rows,...b.rows].map(r=>r.row_id)).size,4);
 assert.equal(b.nextCursor,null);
 assert.deepEqual(a.summary,b.summary);
 assert.deepEqual(a.reasons,b.reasons);
 const decisions=[...a.rows,...b.rows].filter(r=>r.record_type==="LIVE_DECISION");
 assert.equal(decisions.length,2);
 for (const row of decisions) {
  const details=row.details as Record<string,unknown>;
  assert.equal(details.stage,"OBSERVATION");
  assert.equal("decision:"+details.decisionId,row.row_id);
  assert.equal((details.facts as Record<string,unknown>).btcPrice,50000);
  assert.equal("decision_key" in row,false);
 }
 assert.equal(a.summary.evaluations,2);
});
test("normalization strips unknown fields and arbitrary error text",()=>{
 const v=normalizeLiveDecision({...base,facts:{btcPrice:1,secret:"fixture-private-value"}})!;
 assert.equal(v.facts.btcPrice,1);assert.equal("secret" in v.facts,false);
 assert.equal(liveAnalyticsFailure(new Error("fixture-private-value")),"live_evaluation_or_execution_failed");
});

test("linked exit fills and parent settlement reconcile gross and net without double counting",async()=>{
 await pool.query(`INSERT INTO public.v13_production_intent VALUES
 ('entry-2','account-a','KXBTC15M-LINKED','YES','ENTRY','TERMINAL',true,clock_timestamp()-interval '4 seconds',200,'entry-order',NULL,NULL,NULL,'{}','{}','policy-hash'),
 ('exit-2','account-a','KXBTC15M-LINKED','YES','EXIT','TERMINAL',true,clock_timestamp()-interval '3 seconds',100,'exit-order','entry-2',NULL,NULL,'{}','{}','policy-hash');
 INSERT INTO public.v13_production_position VALUES('entry-2','account-a',0,670000);
 INSERT INTO public.v13_production_event VALUES
 ('account-a','fill:entry2','entry-2','FILL','{"action":"BUY","feeMicros":"20000","grossMicros":"800000","priceMicros":400000,"quantityHundredths":"200"}',-820000,0,clock_timestamp()-interval '4 seconds'),
 ('account-a','fill:exit2','exit-2','FILL','{"action":"SELL","feeMicros":"10000","grossMicros":"500000","priceMicros":500000,"quantityHundredths":"100"}',490000,80000,clock_timestamp()-interval '3 seconds'),
 ('account-a','settlement:entry2','entry-2','SETTLEMENT','{"feeMicros":"0","payoutMicros":"1000000"}',1000000,590000,clock_timestamp()-interval '2 seconds');`);
 const page=await readLiveHistory(owner,{market:"LINKED"});
 assert.equal(page.summary.submittedOrders,2);
 assert.equal(page.summary.fills,2);
 assert.equal(page.summary.netPnlMicros,"670000");
 assert.equal(page.summary.feeMicros,"30000");
 assert.equal(page.summary.wins,1);
 const entry=page.rows.find(r=>r.row_id==="intent:entry-2")?.details as Record<string,unknown>;
 assert.equal(entry.closedTradeNetPnlMicros,"670000");
 assert.equal(entry.closedTradeGrossPnlMicros,"700000");
 assert.equal(entry.closedTradeTotalFeesMicros,"30000");
 assert.equal((entry.linkedExitEvents as unknown[]).length,1);
});

import {readLiveHistoryExportBatch} from './liveHistoryExport';
test('bounded export equals screen financial and decision projections without truncation or tenant leakage',async()=>{
 const scope={scope:'all',from:new Date(now-60000).toISOString(),to:new Date().toISOString(),limit:'1'};
 let cursor:string|undefined,rows:any[]=[],pages=0,watermark:string|undefined;
 do{
  const page=await readLiveHistoryExportBatch(admin,{...scope,cursor});pages++;
  assert.equal(page.version,'LIVE_HISTORY_EXPORT_V1');
  assert.ok(page.rows.length<=1);assert.ok(page.scannedRows<=1);
  if(watermark)assert.equal(page.watermark,watermark);watermark=page.watermark;
  rows.push(...page.rows);cursor=page.nextCursor??undefined;
  assert.ok(pages<30,'bounded progress');
 }while(cursor);
 const screen=await readLiveHistory(admin,{...scope,limit:'100'});
 assert.equal(rows.length,screen.rows.length);assert.equal(new Set(rows.map(r=>r.row_id)).size,rows.length);
 for(const row of rows)assert.deepEqual(row,screen.rows.find(r=>r.row_id===row.row_id));
 const own=await readLiveHistoryExportBatch(owner,{from:scope.from,to:scope.to,account:'account-b'});
 assert.deepEqual(own.rows,[]);
 await assert.rejects(readLiveHistoryExportBatch(owner,{...scope}),e=>e instanceof LiveHistoryRequestError&&e.status===403);
 await assert.rejects(readLiveHistoryExportBatch({...owner,role:'ADMIN'},{...scope}),e=>e instanceof LiveHistoryRequestError&&e.status===403);
});
test('export supports all dates and binds cursors to owner, filters and immutable recording watermark',async()=>{
 const raw={scope:'all',from:'1970-01-01T00:00:00.000Z',to:new Date().toISOString(),limit:'1'};
 const page=await readLiveHistoryExportBatch(admin,raw);assert.ok(page.nextCursor);
 await assert.rejects(readLiveHistoryExportBatch(admin,{...raw,cursor:page.nextCursor,reason:'changed'}),LiveHistoryRequestError);
 await assert.rejects(readLiveHistoryExportBatch(owner,{...raw,scope:'own',cursor:page.nextCursor}),LiveHistoryRequestError);
 await assert.rejects(readLiveHistoryExportBatch(admin,{...raw,cursor:'garbage'}),LiveHistoryRequestError);
 await assert.rejects(readLiveHistoryExportBatch(admin,{...raw,limit:'1001'}),LiveHistoryRequestError);
 // A decision arriving later with old observed_at must not enter this export.
 const late=normalizeLiveDecision({...base,observedAtMs:now-5000,reasonCode:'late_export_fixture'})!;
 await writeLiveDecisionBatch(pool,[late]);
 let cursor:string|undefined=page.nextCursor??undefined,found=false,pages=0;
 while(cursor){const next=await readLiveHistoryExportBatch(admin,{...raw,cursor});found ||= next.rows.some(r=>r.reason_code==='late_export_fixture');cursor=next.nextCursor??undefined;assert.ok(++pages<30);}
 assert.equal(found,false);
});
test('filtered ledger export advances past empty batches and retains exact microsecond ties',async()=>{
 const at='2026-11-24T00:00:00.123456Z';
 for(let n=0;n<5;n++){
  await pool.query(`INSERT INTO public.v13_production_intent(id,account_id,market,side,kind,state,terminal,created_at,filled_hundredths,decision,request,policy_hash)
   VALUES($1,'account-a','KXBTC15M-FILTER','YES','ENTRY','BLOCKED',true,$2,0,'{}','{}','policy-hash')`,['filter-'+n,at]);
 }
 const raw={from:'2026-11-24T00:00:00Z',to:'2026-11-24T00:01:00Z',status:'PASS',limit:'2'};
 let cursor:string|undefined,pages=0,scanned=0;
 do{const p=await readLiveHistoryExportBatch(owner,{...raw,cursor});assert.equal(p.rows.length,0);scanned+=p.scannedRows;cursor=p.nextCursor??undefined;assert.ok(++pages<10);}while(cursor);
 assert.equal(scanned,5);
 const ids=new Set();cursor=undefined;pages=0;
 do{const p=await readLiveHistoryExportBatch(owner,{...raw,status:'BLOCKED',cursor});for(const row of p.rows){assert.ok(!ids.has(row.row_id));ids.add(row.row_id);assert.match(row.observed_at,/123456/);}cursor=p.nextCursor??undefined;assert.ok(++pages<10);}while(cursor);
 assert.equal(ids.size,5);
});

test('record-type filtering is identical for screen and export and cannot change tenant scope',async()=>{
 const dates={from:new Date(now-60000).toISOString(),to:new Date().toISOString()};
 for(const recordType of ['LEDGER_INTENT','LIVE_DECISION']){
  const screen=await readLiveHistory(owner,{...dates,recordType,limit:'100'});
  assert.equal(screen.recordType,recordType);assert.ok(screen.rows.every(r=>r.record_type===recordType&&r.account_id==='account-a'));
  if(recordType==='LEDGER_INTENT'){assert.equal(screen.summary.evaluations,0);assert.equal(screen.summary.passes,0);}
  else{assert.equal(screen.summary.submittedOrders,0);assert.equal(screen.summary.netPnlMicros,null);}
  let cursor:string|undefined;const rows:any[]=[];let n=0;
  do{const p=await readLiveHistoryExportBatch(owner,{...dates,recordType,limit:'1000',cursor});rows.push(...p.rows);cursor=p.nextCursor??undefined;assert.ok(++n<100);}while(cursor);
  assert.ok(rows.every(r=>r.record_type===recordType&&r.account_id==='account-a'));
  for(const row of screen.rows)assert.deepEqual(rows.find(r=>r.row_id===row.row_id),row);
 }
 assert.throws(()=>parseLiveHistoryQuery({recordType:'PAPER'},owner),LiveHistoryRequestError);
 const first=await readLiveHistoryExportBatch(owner,{...dates,limit:'1'});
 if(first.nextCursor)await assert.rejects(readLiveHistoryExportBatch(owner,{...dates,limit:'1',recordType:'LEDGER_INTENT',cursor:first.nextCursor}),LiveHistoryRequestError);
});
test('journal delivery retries confirm an identical retained row and reject different payloads',async()=>{
 const row=normalizeLiveDecision({...base,reasonCode:'delivery_retry_fixture'})!;
 const c=await pool.connect();try{
  assert.equal(await confirmedBatch(c,[row]),1);assert.equal(await confirmedBatch(c,[row]),1);
  assert.equal(await confirmedBatch(c,[{...row,reason_code:'different_payload'}]),0);
  assert.equal((await c.query('SELECT count(*)::int AS n FROM private.strata_live_decision_log_v1 WHERE id=$1',[row.id])).rows[0].n,1);
 }finally{c.release();}
});
test('stage context is original, sanitized, and isolated by owner/account/release/source',()=>{
 const sourceId='40000000-0000-4000-8000-000000000004';
 const original=normalizeLinkedLiveDecision({...base,sourceId,outcome:'QUALIFIED',market:'KXBTC15M-CONTEXT',direction:'DOWN',signal:'SCOUT',facts:{btcPrice:50000,target:50001,velocity:-2,previousBuffer:3}})!;
 const blocked=normalizeLinkedLiveDecision({...base,sourceId,observedAtMs:now,stage:'PREPARE',outcome:'BLOCKED',market:undefined,facts:{}})!;
 assert.equal(blocked.market_ticker,original.market_ticker);assert.equal(blocked.facts.previousBuffer,3);assert.equal(blocked.facts.velocity,-2);
 assert.equal(blocked.facts.sourceObservationAtMs,base.observedAtMs);assert.equal(blocked.observed_at,new Date(now).toISOString());
 for(const change of [{ownerId:B},{accountId:'account-b'},{releaseSha:'b'.repeat(40)}]){
  const foreign=normalizeLinkedLiveDecision({...base,...change,sourceId,stage:'DISPATCH',facts:{}})!;
  assert.equal(foreign.facts.previousBuffer,undefined);
 }
});


test('booked settlement and UNKNOWN exit remain separate in the screen and export',async()=>{
 // Reuse the existing closed trade but preserve the real unresolved transport
 // semantics. This may never manufacture a second fill, win or confirmed order.
 try{
  await pool.query("UPDATE public.v13_production_intent SET state='DISPATCHED',terminal=false WHERE id='blocked-exit'");
  const page=await readLiveHistory(owner,{market:'KXBTC15M-TEST'});
  const exit=page.rows.find(r=>r.row_id==='intent:blocked-exit');
  assert.equal(exit?.status,'SUBMISSION_UNCERTAIN');assert.equal(exit?.submitted_orders,0);
  assert.equal(exit?.fill_count,'0');assert.equal(exit?.net_pnl_micros,null);
  assert.equal(page.summary.submittedOrders,1);assert.equal(page.summary.fills,1);
  assert.equal(page.summary.wins,1);assert.equal(page.summary.netPnlMicros,'1477500');
  assert.equal(page.summary.feeMicros,'52500');
  // Export intentionally scans bounded decision and ledger pages separately.
  // An empty intermediate batch is not EOF; follow the exact frozen scope.
  const query={market:'KXBTC15M-TEST',from:new Date(now-60000).toISOString(),to:new Date().toISOString(),limit:'2'};
  const rows:Record<string,unknown>[]=[];let cursor:string|undefined,pages=0;
  do{const batch=await readLiveHistoryExportBatch(owner,{...query,cursor});rows.push(...batch.rows);cursor=batch.nextCursor??undefined;assert.ok(++pages<20);}while(cursor);
  assert.equal(rows.find(r=>r.row_id==='intent:blocked-exit')?.status,'SUBMISSION_UNCERTAIN');
  assert.equal(rows.find(r=>r.row_id==='intent:entry-1')?.net_pnl_micros,'1477500');
 }finally{await pool.query("UPDATE public.v13_production_intent SET state='BLOCKED',terminal=true WHERE id='blocked-exit'");}
});

import {WARREN_BOT,WARREN_BOT_HASH} from '../strategies/warrenBotIdentity';
import {attributeBot} from './historyBotAttribution';
test('live bot identity is immutable on observations and matches both history and CSV export',async()=>{
 const event=normalizeLiveDecision({...base,botId:WARREN_BOT,
  reasonCode:'warren_observation_fixture',observedAtMs:now-1700})!;
 assert.equal(event.strategy_parameter_hash,V13_CHAMPION_PARAMETER_HASH);
 assert.equal(event.facts.botId,WARREN_BOT);
 assert.equal(event.facts.botParameterHash,WARREN_BOT_HASH);
 assert.equal(await writeLiveDecisionBatch(pool,[event]),1);
 const screen=await readLiveHistory(owner,{recordType:'LIVE_DECISION',limit:'100'});
 const found=screen.rows.find(x=>x.row_id==='decision:'+event.id);
 assert.equal(found?.bot_id,WARREN_BOT);
 assert.equal(found?.bot_name,'Warren Buffett (legacy delayed-cross)');
 assert.equal(found?.bot_source,'RECORDED_OBSERVATION');
 const first=await readLiveHistoryExportBatch(owner,{recordType:'LIVE_DECISION',limit:'1000'});
 assert.deepEqual(first.rows.find(x=>x.row_id==='decision:'+event.id),found);
});
test('old observations never borrow current bot; historical inference is explicitly flagged',()=>{
 const row={row_id:'decision:past',observed_at:'2026-11-20T17:00:00Z',account_id:'account-a',
  record_type:'LIVE_DECISION',reason_code:'no_fresh_cross',details:{facts:{},releaseSha:sha}};
 const choice={execution_account_id:'account-a',to_bot_id:WARREN_BOT,
  approved_at:'2026-11-21T00:00:00Z',release_sha:sha};
 assert.equal(attributeBot(row,[choice]).bot_source,'UNATTRIBUTED');
 const after=attributeBot({...row,observed_at:'2026-11-22T00:00:00Z'},[choice]);
 assert.equal(after.bot_source,'SELECTION_HISTORY_INFERRED');
 assert.equal(after.bot_name,'Warren Buffett (legacy delayed-cross)');
 const strike=attributeBot({...row,details:{facts:{botId:'strike-quantitative-v4'}}},[]);
 assert.equal(strike.bot_id,'strike-quantitative-v4');
 assert.equal(strike.bot_name,'Warren Buffett — STRIKE V4');
 assert.equal(strike.bot_source,'RECORDED_OBSERVATION');
 assert.equal(attributeBot({...row,observed_at:'2026-11-22T00:00:00Z',details:{releaseSha:'b'.repeat(40),facts:{}}},[choice]).bot_id,null);
 assert.equal(attributeBot({...row,reason_code:'warren_market_signal_already_emitted'},[]).bot_source,'WARREN_REASON_INFERRED');
 const recorded=attributeBot({...row,details:{facts:{botId:WARREN_BOT}}},[]);
 assert.equal(recorded.bot_source,'RECORDED_OBSERVATION');
});

import {STRIKE} from '../strike/v4/spec';
import {persistStrikeLiveDecision,setStrikeLiveDecisionWriter} from '../strike/v4/strikeLiveDecision';
test('STRIKE V4 observations appear in authenticated history and export without relabeling legacy rows',async()=>{
 process.env.STRATA_STRIKE_V4_ISOLATED_EXECUTION='true';
 process.env.NODE_ENV='test';
 setStrikeLiveDecisionWriter(pool);
 const at=now-400;
 assert.equal(await persistStrikeLiveDecision({accountId:'account-a',ownerId:A,observedAtMs:at,stage:'OBSERVATION',
  outcome:'PASS',reason:'NO_NET_EDGE_OR_SIZE',market:'KXBTC15M-TEST',
  facts:{yesProbability:0.51,noProbability:0.49,previousBuffer:null}}),true);
 const screen=await readLiveHistory(owner,{recordType:'LIVE_DECISION',strategy:STRIKE.version,limit:'100'});
 const found=screen.rows.find(x=>x.reason_code==='no_net_edge_or_size');
 assert.equal(found?.bot_name,'Warren Buffett — STRIKE V4');
 assert.equal(found?.strategy_version,STRIKE.version);
 assert.equal(found?.status,'PASS');
 const exported=await readLiveHistoryExportBatch(owner,{recordType:'LIVE_DECISION',strategy:STRIKE.version,limit:'1000'});
 assert.equal(exported.rows.find(x=>x.row_id===found?.row_id)?.bot_id,'strike-quantitative-v4');
 const legacy=await readLiveHistory(owner,{recordType:'LIVE_DECISION',limit:'100'});
 assert.ok(legacy.rows.some(x=>x.bot_name==='Warren Buffett (legacy delayed-cross)'||x.strategy_version==='V1.3'));
 const page=await readLiveHistory(owner,{recordType:'LIVE_DECISION',strategy:STRIKE.version,limit:'1'});
 assert.equal(page.rows.length,1);
});



test('transport acknowledgment exposes timing but never guesses a fill, order or P&L',async()=>{
 const at='2026-12-02T10:01:01.000Z',dispatch='2026-12-02T10:01:02.000Z',post='2026-12-02T10:01:03.000Z';
 const ids=['matched','ambiguous','wrong-client','wrong-ledger-order','invalid','other-owner','contradictory'];
 for(const id of ids){
  await pool.query(`INSERT INTO public.v13_production_intent
   (id,account_id,market,side,kind,state,terminal,created_at,filled_hundredths,client_order_id,dispatch_at,exchange_order_id,decision,request)
   VALUES($1,'account-a','KXBTC15M-POST-ACK','YES','ENTRY','UNKNOWN',false,$2,0,$3,$4,$5,'{}','{}')`,
   [id,at,'v13p-'+id,dispatch,id==='wrong-ledger-order'?'signed-order':null]);
 }
 async function observe(id:string,options:{account?:string,kind?:string,client?:string,order?:unknown,observation?:string}={}){
  await pool.query('INSERT INTO public.v13_production_observation VALUES($1,$2,$3,$4,$5)',
   [options.observation??id+'-post',options.account??'account-a',options.kind??'POST_ATTEMPT',
    {id,clientOrderId:options.client??'v13p-'+id,acknowledgedOrderId:options.order??'venue-order',
     outcome:'GET_RECONCILIATION_REQUIRED',wireEvidenceTiming:{originalEvidenceAgeMs:4326,finalBookAgeMs:1100,preSendBestAskMicros:520000,localWireAdmissionAtMs:Date.parse(dispatch),finalAdmissionToAckElapsedMs:'malformed',venueAckTimestampMs:Date.parse(post),irrelevant:'not exposed'}},
    post]);
 }
 await observe('matched');
 await observe('matched',{account:'account-b',order:'other-account-shadow'});
 await observe('ambiguous');await observe('ambiguous',{observation:'ambiguous-second',order:'other-order'});
 await observe('wrong-client',{client:'different-client'});
 await observe('wrong-ledger-order');
 await observe('invalid',{order:['not-a-string']});
 await observe('other-owner',{account:'account-b'});
 await observe('contradictory');await observe('contradictory',{observation:'conflicting-no-send',kind:'PROVEN_NOT_POSTED'});
 const query={market:'POST-ACK',from:'2026-12-02T10:00:00Z',to:'2026-12-02T10:02:00Z'};
 const page=await readLiveHistory(owner,query);
 assert.equal(page.rows.length,ids.length);
 const row=page.rows.find(r=>r.row_id==='intent:matched')!;
 assert.equal(row.status,'SUBMISSION_UNCERTAIN');
 assert.equal(row.submitted_orders,0);
 assert.equal(row.fill_count,'0');
 assert.equal(row.net_pnl_micros,null);
 const details=row.details as Record<string,unknown>;
 assert.equal(details.exchangeOrderId,null);
 assert.equal(Date.parse(details.dispatchAt as string),Date.parse(dispatch));
 assert.deepEqual(details.entryAt,null);
 assert.deepEqual(details.exitAt,null);
 const ack=details.postAcknowledgment as Record<string,unknown>;
 assert.equal(Date.parse(ack.observedAt as string),Date.parse(post));
 assert.deepEqual({...ack,observedAt:post},{observationId:'matched-post',observedAt:post,clientOrderId:'v13p-matched',
  acknowledgedOrderId:'venue-order',outcome:'GET_RECONCILIATION_REQUIRED',
  wireEvidenceTiming:{originalEvidenceAgeMs:4326,finalBookAgeMs:1100,preSendBestAskMicros:520000,localWireAdmissionAtMs:Date.parse(dispatch),venueAckTimestampMs:Date.parse(post)}});
 assert.equal(page.summary.submittedOrders,1,'sole count is the preexisting signed-order fixture');
 assert.equal(page.summary.fills,0);
 assert.equal(page.summary.netPnlMicros,null);
 for(const r of page.rows.filter(r=>r!==row)){
  assert.equal(r.status,'SUBMISSION_UNCERTAIN');
  assert.equal((r.details as Record<string,unknown>).postAcknowledgment,null,r.row_id);
 }
 await pool.query(`UPDATE public.v13_production_intent SET exchange_order_id='venue-order',state='DISPATCHED' WHERE id='matched'`);
 const reconciled=(await readLiveHistory(owner,query)).rows.find(r=>r.row_id==='intent:matched')!;
 assert.equal(reconciled.status,'ORDER_SUBMITTED');
 assert.deepEqual((reconciled.details as Record<string,unknown>).postAcknowledgment,ack,'keep the transport trace after normal ledger update');
 await pool.query(`UPDATE public.v13_production_observation
  SET payload=jsonb_set(payload,'{wireEvidenceTiming,finalAdmissionToAckElapsedMs}',to_jsonb(84))
  WHERE account_id='account-a' AND id='matched-post'`);
 const withElapsed=(await readLiveHistory(owner,query)).rows.find(r=>r.row_id==='intent:matched')!;
 const withElapsedAck=(withElapsed.details as Record<string,unknown>).postAcknowledgment as Record<string,unknown>;
 assert.equal((withElapsedAck.wireEvidenceTiming as Record<string,unknown>).finalAdmissionToAckElapsedMs,84);
});

test('Warren V2 observation fields are scoped, numeric, non-authoritative and exportable',async()=>{
 const facts={warrenV2ValuationAvailable:true,warrenV2YesProbability:.65,warrenV2RemainingClosingSamples:15,
  warrenV2GrossYesEdge:.13,warrenV2Refusal:'arbitrary-secret-like-string',warrenV2OrderAuthority:true};
 const event=normalizeLiveDecision({...base,botId:WARREN_BOT,stage:'OBSERVATION',
  reasonCode:'warren_v2_valuation_fixture',observedAtMs:now-1650,facts})!;
 assert.equal(event.facts.warrenV2ValuationAvailable,true);
 assert.equal(event.facts.warrenV2YesProbability,.65);
 assert.equal(event.facts.warrenV2RemainingClosingSamples,15);
 assert.equal(event.facts.warrenV2Refusal,undefined);
 assert.equal(event.facts.warrenV2OrderAuthority,undefined);
 const other=normalizeLiveDecision({...base,stage:'OBSERVATION',botId:'v13-champion-2-c52-confirm53',facts})!;
 assert.equal(other.facts.warrenV2YesProbability,undefined);
 assert.equal(await writeLiveDecisionBatch(pool,[event]),1);
 const exported=await readLiveHistoryExportBatch(owner,{recordType:'LIVE_DECISION',limit:'1000'});
 const found=exported.rows.find(x=>x.row_id==='decision:'+event.id);
 assert.ok(found);assert.equal((found.details as any).facts.warrenV2YesProbability,.65);
});

test('exit history uses its exact immutable parent bot and retained no-send receipt without inventing fills',async()=>{
 const m='KXBTC15M-EXIT-HISTORY',at=new Date(now-500).toISOString();
 const entry={source:{bot_strategy_id:WARREN_BOT,worker_pin:{releaseSha:sha}}};
 const held={ownedEvaluation:{source:{btc_price:44596.53,target:44659.77,signed_buffer:-63.24,
  velocity:4.5979,evaluated_at:at,worker_pin:{releaseSha:sha}},
  decision:{reason:'Exited because directional velocity faded',positionExitReason:'Momentum invalidated'}}};
 const ids=['parent-audit','foreign-parent','child-audit','foreign-child','wrong-market-child','recorded-child'];
 try{
  for(const [id,account] of [['parent-audit','account-a'],['foreign-parent','account-b']])
   await pool.query(`INSERT INTO public.v13_production_intent
    (id,account_id,market,side,kind,state,terminal,created_at,filled_hundredths,decision,request)
    VALUES($1,$2,$3,'NO','ENTRY','TERMINAL',true,$4,700,$5,'{}')`,[id,account,m,new Date(now-1000),entry]);
  for(const [id,parent,market,decision] of [
   ['child-audit','parent-audit',m,held],['foreign-child','foreign-parent',m,held],
   ['wrong-market-child','parent-audit',m+'-OTHER',held],
   ['recorded-child','parent-audit',m,{...held,source:{bot_strategy_id:'v13-champion-2-c52-confirm53'}}]]){
   await pool.query(`INSERT INTO public.v13_production_intent
    (id,account_id,market,side,kind,state,terminal,created_at,filled_hundredths,parent_id,decision,request,client_order_id)
    VALUES($1,'account-a',$2,'NO','EXIT','BLOCKED',true,$3,0,$4,$5,'{"limitMicros":700000}',$6)`,
    [id,market,at,parent,decision,'v13p-'+id]);
  }
  await pool.query(`INSERT INTO private.strata_protective_exit_local_no_send VALUES
   ('90000000-0000-4000-8000-000000000001',$1,'account-a','v13p-child-audit',$2,'NO','final_evidence_expired')`,[A,m]);
  await pool.query(`INSERT INTO public.v13_production_observation VALUES
   ('warren-refusal-fixture','account-a','PROTECTIVE_EXIT_REFUSAL',$1,$2)`,
   [{id:'child-audit',reason:'protective_exit_unknown_marker_unverified',diagnosticOnly:true},at]);
  const query={market:m,from:new Date(now-2000).toISOString(),to:new Date(now+1000).toISOString()};
  const page=await readLiveHistory(owner,query),child=page.rows.find(r=>r.row_id==='intent:child-audit')!;
  assert.equal(child.bot_id,WARREN_BOT);assert.equal(child.bot_source,'RECORDED_INTENT');
  assert.equal(child.details.botIdentityOrigin,'parent_entry');
  assert.equal(child.reason_code,'protective_exit_final_evidence_expired');
  assert.match(String(child.reason_detail),/Exit was not sent/);
  assert.equal(child.details.btcPrice,'44596.53');assert.equal(child.details.velocity,'4.5979');
  assert.equal(child.details.exitTrigger,'Momentum invalidated');
  assert.equal(child.details.originalRefusal,'protective_exit_unknown_marker_unverified');
  assert.equal(child.submitted_orders,0);assert.equal(child.fill_count,'0');assert.equal(child.net_pnl_micros,null);
  assert.equal(page.rows.find(r=>r.row_id==='intent:foreign-child')?.bot_id,null);
  assert.equal(page.rows.find(r=>r.row_id==='intent:wrong-market-child')?.bot_id,null);
  assert.equal(page.rows.find(r=>r.row_id==='intent:recorded-child')?.bot_id,'v13-champion-2-c52-confirm53');
  const exported:Record<string,unknown>[]=[];let cursor:string|undefined,scanned=0;
  do{const batch=await readLiveHistoryExportBatch(owner,{...query,limit:'1000',cursor});
   exported.push(...batch.rows);cursor=batch.nextCursor??undefined;assert.ok(++scanned<10);
  }while(cursor);
  assert.deepEqual(exported.find(r=>r.row_id==='intent:child-audit'),child);
  // A receipt from a different owner can never explain this account's order.
  await pool.query('UPDATE private.strata_protective_exit_local_no_send SET owner_user_id=$1',[B]);
  const denied=(await readLiveHistory(owner,query)).rows.find(r=>r.row_id==='intent:child-audit')!;
  assert.equal(denied.reason_code,'ledger_blocked_reason_unrecorded');
 }finally{
  await pool.query("DELETE FROM public.v13_production_observation WHERE id='warren-refusal-fixture'");
  await pool.query("DELETE FROM private.strata_protective_exit_local_no_send WHERE client_order_id='v13p-child-audit'");
  await pool.query('DELETE FROM public.v13_production_intent WHERE id=ANY($1::text[])',[ids]);
 }
});
test('lightweight account directory survives unavailable history and never trusts a forged administrator',async()=>{
 const own=await readLiveHistoryAccounts(owner,{});assert.equal(own.version,'LIVE_HISTORY_ACCOUNTS_V1');
 assert.deepEqual(own.accounts.map(a=>a.id),['account-a']);
 const all=await readLiveHistoryAccounts(admin,{scope:'all'});assert.deepEqual(new Set(all.accounts.map(a=>a.id)),new Set(['account-a','account-b']));
 await assert.rejects(readLiveHistoryAccounts(owner,{scope:'all'}),e=>e instanceof LiveHistoryRequestError&&e.status===403);
 await assert.rejects(readLiveHistoryAccounts({...owner,role:'ADMIN'},{scope:'all'}),e=>e instanceof LiveHistoryRequestError&&e.status===403);
 await assert.rejects(readLiveHistoryAccounts(admin,{scope:'all',account:'account-b'}),e=>e instanceof LiveHistoryRequestError&&e.status===400);
 // The directory depends only on owner/account metadata, not the activity log.
 const client=await pool.connect();await client.query('BEGIN');
 try{await client.query('ALTER TABLE private.strata_live_decision_log_v1 RENAME TO unavailable_test_log');
  const oneConnection={connect:async()=>({query:(sql:string,v?:unknown[])=>{
   if(sql.startsWith('BEGIN')||sql==='COMMIT'||sql==='ROLLBACK')return Promise.resolve({rows:[]});
   return client.query(sql,v);
  },release(){}})};
  const result=await readLiveHistoryAccounts(admin,{scope:'all'},oneConnection as never);assert.equal(result.accounts.length,2);
 }finally{await client.query('ROLLBACK');client.release();}
});

test('reporting index is idempotent and high-volume noise cannot hide exact owner refusal evidence',async()=>{
 const migration=readFileSync('../../supabase/migrations/20261215145627_live_history_exit_refusal_lookup.sql','utf8');
 const c=await pool.connect();try{await c.query('BEGIN');await c.query(migration);await c.query(migration);await c.query('COMMIT');}finally{c.release();}
 await pool.query(`INSERT INTO public.v13_production_observation(id,account_id,kind,payload,observed_at)
 SELECT 'noise-'||g,'account-b','UNRELATED',jsonb_build_object('id','blocked-exit','padding',repeat('x',500)),clock_timestamp()
 FROM generate_series(1,30000) g`);
 const indexes=await pool.query("SELECT indisvalid FROM pg_index WHERE indexrelid='public.strata_history_exit_refusal_lookup_v1'::regclass");assert.equal(indexes.rows[0].indisvalid,true);
 const scope=await readLiveHistory(owner,{});assert.ok(scope.rows.every(r=>r.account_id==='account-a'));
 assert.equal(scope.rows.filter(r=>r.row_id==='intent:blocked-exit').length,1);
 await pool.query("DELETE FROM public.v13_production_observation WHERE kind='UNRELATED'");
});

test('summary covering index stays private and does not change projected records or totals',async()=>{
 const before=await readLiveHistory(admin,{scope:'all'});
 const c=await pool.connect();try{await c.query('BEGIN');const sql=readFileSync('../../supabase/migrations/20261215150624_live_history_summary_cover.sql','utf8');await c.query(sql);await c.query(sql);await c.query('COMMIT');}finally{c.release();}
 const after=await readLiveHistory(admin,{scope:'all',from:before.from,to:before.to});assert.deepEqual(after,before);
 const p=await pool.query("SELECT has_table_privilege('authenticated','private.strata_live_decision_log_v1','SELECT') AS allowed");assert.equal(p.rows[0].allowed,false);
});


test('legacy Champion attribution requires exact sealed parameter identity, never present-day selection',async()=>{
 const market='KXBTC15M-SEALED-IDENTITY',ids=['legacy-champion','explicit-warren','wrong-hash','unknown-explicit'];
 const source={strategy_parameter_set_id:'v13-champion-2-c52-confirm53',strategy_parameter_hash:V13_CHAMPION_PARAMETER_HASH};
 try{
  for(const [id,extra] of [[ids[0],{}],[ids[1],{bot_strategy_id:WARREN_BOT}],
    [ids[2],{strategy_parameter_hash:'0'.repeat(64)}],[ids[3],{bot_strategy_id:'unknown-future-bot'}]] as const){
   await pool.query(`INSERT INTO public.v13_production_intent(id,account_id,market,side,kind,state,terminal,created_at,filled_hundredths,decision,request)
    VALUES($1,'account-a',$2,'YES','ENTRY','TERMINAL',true,$3,0,$4,'{}')`,
    [id,market,new Date(now-1000),{source:{...source,...extra}}]);
  }
  const query={market,from:new Date(now-2000).toISOString(),to:new Date(now+1000).toISOString()};
  const page=await readLiveHistory(owner,query),row=(id:string)=>page.rows.find(r=>r.row_id==='intent:'+id)!;
  assert.equal(row(ids[0]).bot_id,source.strategy_parameter_set_id);
  assert.equal(row(ids[0]).bot_source,'RECORDED_INTENT');
  assert.equal(row(ids[0]).details.botIdentityOrigin,'intent_parameters');
  assert.equal(row(ids[1]).bot_id,WARREN_BOT);
  assert.equal(row(ids[2]).bot_id,null);assert.equal(row(ids[3]).bot_id,null);
  const exported:Record<string,unknown>[]=[];let cursor:string|undefined,scanned=0;
  do{const batch=await readLiveHistoryExportBatch(owner,{...query,recordType:'LEDGER_INTENT',limit:'1000',cursor});
   exported.push(...batch.rows);cursor=batch.nextCursor??undefined;assert.ok(++scanned<10);
  }while(cursor);
  assert.deepEqual(exported.find(r=>r.row_id==='intent:'+ids[0]),row(ids[0]));
 }finally{await pool.query('DELETE FROM public.v13_production_intent WHERE id=ANY($1::text[])',[ids]);}
});

test('price-return telemetry remains inspectable without creating evaluations, passes or top reasons',async()=>{
 const from=new Date(now-75000).toISOString(),to=new Date(now).toISOString();
 const before=await readLiveHistory(owner,{from,to});
 const codes=['champion_ask_in_range_observed','champion_ask_return_unmeasured'];
 const audit=codes.map((reasonCode,n)=>normalizeLiveDecision({...base,observedAtMs:now-40000+n,reasonCode,
   facts:{askReturnAuthority:'NONE',askReturnCapTicks:5200}})!);
 assert.equal(await writeLiveDecisionBatch(pool,audit),2);
 const after=await readLiveHistory(owner,{from,to});
 assert.deepEqual(after.rows.filter(r=>codes.includes(String(r.reason_code))).map(r=>r.reason_code).sort(),codes);
 assert.deepEqual(after.summary,before.summary);
 assert.deepEqual(after.reasons,before.reasons);
});

test('V5 original market DATA remains auditable but never inflates trading performance',async()=>{
 const range={from:new Date(now-60000).toISOString(),
   to:new Date(now).toISOString(),limit:"100"};
 const before=await readLiveHistory(owner,range);
 const baseline=normalizeLiveDecision({...base,observedAtMs:now-6000,
   reasonCode:"live_observation_only",market:"KXBTC15M-26DEC231215-15"})!;
 const original={...baseline,strategy_version:"5.0.0-data",
   strategy_parameter_hash:"4d65e5e370fc4b1cb003d13c9c0965736b2588c9868f9da702da862186078029",
   facts:{botId:"strike-quantitative-v5-data",yesProbability:0.62,
     strategyVersion:"5.0.0-data",remainingMs:120000,
     executableYesPriceMicros:510000,executableNoPriceMicros:510000,
     v5GenuineSource:true,ordersSubmitted:0,actualFillObserved:false}};
 assert.equal(await writeLiveDecisionBatch(pool,[original]),1);
 const after=await readLiveHistory(owner,range);
 const found=after.rows.find(r=>r.row_id==="decision:"+original.id);
 assert.ok(found);
 assert.equal(found?.record_type,"LIVE_DECISION");
 assert.equal(found?.strategy_version,"5.0.0-data");
 assert.equal(found?.net_pnl_micros,null);
 assert.equal(found?.submitted_orders,0);
 assert.deepEqual(after.summary,before.summary,
   "original DATA must not create trading evaluations, passes, fills, wins or P&L");
 assert.deepEqual(after.reasons,before.reasons,
   "frequent V5 DATA collection must not take over trade refusal statistics");
 const exported=await readLiveHistoryExportBatch(owner,{
   ...range,strategy:"5.0.0-data",recordType:"LIVE_DECISION"});
 assert.equal(exported.rows.length,1);
 assert.equal(exported.rows[0]?.row_id,"decision:"+original.id);
});

test('a unique owner-bound refusal explains a blocked Champion intent without a decision row',async()=>{
 const at='2026-12-03T08:00:00Z',post='2026-12-03T08:00:02Z';
 const query={market:'COMPARE-AUDIT',from:'2026-12-03T07:59:59Z',to:'2026-12-03T08:01:00Z'};
 const cases=['price','fee','quote','clock','cross','early','bad','misc','other-bot','clash','unknown-post','duplicate','wrong-limit','nonnumeric','wrong-code','source','no-source'];
 for(const name of cases){
   const id='review-'+name;
   const source=name==='other-bot'?{bot_strategy_id:WARREN_BOT}:name==='no-source'?{}:
     {strategy_parameter_set_id:V13_CHAMPION_PARAMETER_SET.id,strategy_parameter_hash:V13_CHAMPION_PARAMETER_HASH};
   await pool.query(`INSERT INTO public.v13_production_intent
    (id,account_id,market,side,kind,state,terminal,created_at,filled_hundredths,client_order_id,dispatch_at,exchange_order_id,decision,request)
    VALUES($1,'account-a','KXBTC15M-COMPARE-AUDIT','NO','ENTRY','BLOCKED',true,$2,0,$3,$4,NULL,$5,$6)`,
    [id,at,'v13p-'+id,post,{source},{limitMicros:520000}]);
   const gate=({fee:'fee_comparison_refused',quote:'quote_stale_or_invalid',clock:'fee_evidence_stale_or_invalid',
     misc:'unapproved_code',source:'source_changed'} as Record<string,string>)[name]??'final_ask_above_sealed_limit';
   const payload={id,reason:name==='source'?'production_final_source_changed_or_expired':'production_final_fee_or_quote_changed',
    entryRefusalAudit:gate,diagnostic:{code:name==='wrong-code'?'bad':gate,finalAskMicros:name==='bad'?510000:name==='nonnumeric'?['malformed']:530000,
      pinnedLimitMicros:name==='wrong-limit'?500000:520000,extra:'unapproved_detail'}};
   await pool.query('INSERT INTO public.v13_production_observation VALUES($1,$2,$3,$4,$5)',
    [id+'-refusal',name==='cross'?'account-b':'account-a','PROVEN_NOT_POSTED',payload,name==='early'?'2026-12-03T07:59:59Z':post]);
   if(['clash','unknown-post','duplicate'].includes(name))await pool.query(
    'INSERT INTO public.v13_production_observation VALUES($1,$2,$3,$4,$5)',
    [id+'-extra','account-a',name==='duplicate'?'PROVEN_NOT_POSTED':name==='clash'?'POST_ATTEMPT':'POST_UNCERTAIN',payload,post]);
 }
 const page=await readLiveHistory(owner,query);
 const exported:Array<Record<string,unknown>>=[];
 let cursor:string|undefined;
 do{
   const part=await readLiveHistoryExportBatch(owner,{...query,limit:'6',cursor});
   exported.push(...part.rows);cursor=part.nextCursor??undefined;
   assert.ok(exported.length<=cases.length);
 }while(cursor);
 assert.equal(page.rows.length,cases.length);
 assert.equal(exported.length,cases.length);
 for(const rows of [page.rows,exported]){
  const find=(name:string)=>rows.find(x=>x.row_id==='intent:review-'+name)!;
  assert.equal(find('price').reason_detail,'Final ask 53¢ exceeded the sealed limit of 52¢. No order was sent.');
  assert.equal(find('price').reason_code,'production_final_fee_or_quote_changed');
  assert.equal(find('fee').reason_detail,'The final fee comparison failed.');
  assert.equal(find('quote').reason_detail,'The final quote failed its freshness check.');
  assert.equal(find('clock').reason_detail,'The final fee evidence failed its freshness check.');
  assert.equal(find('source').reason_detail,'The final source comparison failed.');
  for(const name of cases.filter(x=>!['price','fee','quote','clock','source'].includes(x)))assert.equal(find(name).reason_detail,null,name);
  assert.doesNotMatch(JSON.stringify(rows),/unapproved_detail|unapproved_code|malformed/);
 }
 assert.equal(page.summary.submittedOrders,0);
 assert.equal(page.summary.fills,0);
 assert.equal((await readLiveHistory(owner,{...query,reason:'sealed limit'})).rows.length,1);
 assert.equal((await readLiveHistory({subject:B,role:'STANDARD'},query)).rows.length,0);
});

test('terminal zero displays only the last bound ask, never a claim about match depth',async()=>{
 const at='2026-12-03T06:00:00Z',post='2026-12-03T06:00:02Z';
 const query={market:'ZERO-AUDIT',from:'2026-12-03T05:59:59Z',to:'2026-12-03T06:01:00Z'};
 const cases=['edge','below','uncertain','partial','bad-ask','missing','wrong','cross','other-bot','conflict','higher'];
 for(const n of cases){
  const id='zero-'+n;
  const source={bot_strategy_id:n==='other-bot'?WARREN_BOT:V13_CHAMPION_PARAMETER_SET.id};
  await pool.query(`INSERT INTO public.v13_production_intent
   (id,account_id,market,side,kind,state,terminal,created_at,filled_hundredths,client_order_id,dispatch_at,exchange_order_id,decision,request)
   VALUES($1,'account-a','KXBTC15M-ZERO-AUDIT','YES','ENTRY',$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
   [id,n==='uncertain'?'UNKNOWN':'TERMINAL',n!=='uncertain',at,n==='partial'?100:0,'v13p-'+id,post,'venue-'+id,{source},{limitMicros:520000}]);
  const ask=n==='missing'?undefined:n==='bad-ask'?'not-a-number':n==='below'?510000:n==='higher'?530000:520000;
  await pool.query('INSERT INTO public.v13_production_observation VALUES($1,$2,$3,$4,$5)',
   [id+'-post',n==='cross'?'account-b':'account-a','POST_ATTEMPT',{id,clientOrderId:'v13p-'+id,
    acknowledgedOrderId:n==='wrong'?'unrelated':'venue-'+id,outcome:'GET_RECONCILIATION_REQUIRED',
    wireEvidenceTiming:{preSendBestAskMicros:ask,finalBookAgeMs:1039,localWireAdmissionAtMs:Date.parse(post)}},post]);
  if(n==='conflict')await pool.query('INSERT INTO public.v13_production_observation VALUES($1,$2,$3,$4,$5)',
   [id+'-other','account-a','POST_UNCERTAIN',{id},post]);
 }
 const page=await readLiveHistory(owner,query);
 assert.equal(page.rows.length,cases.length);
 for(const n of cases){
  const r=page.rows.find(x=>x.row_id==='intent:zero-'+n)!;
  if(n==='edge'||n==='below'){
   assert.equal(r.status,'CANCELED_UNFILLED');assert.equal(r.fill_count,'0');assert.equal(r.net_pnl_micros,null);
   assert.equal(r.reason_detail,'Zero filled. Last pre-send ask '+(n==='edge'?'52¢ at':'51¢ below')+
    ' the 52¢ limit. Book age at admission was 1039 ms. Matching depth is unknown.');
  }else assert.equal(r.reason_detail,null,n);
 }
 assert.equal((await readLiveHistory({subject:B,role:'STANDARD'},query)).rows.length,0);
});

test("STRIKE V4.1 waiting reports PASS consistently without rewriting history or changing Champion",async()=>{
 const financialBefore=(await readLiveHistory(owner,{})).summary;
 const reason="win_probability_below_target";
 const add=async(input:Partial<Parameters<typeof normalizeLiveDecision>[0]>={},identity:"original"|"current"|"champion"="original")=>{
  const row=normalizeLiveDecision({...base,outcome:"BLOCKED",reasonCode:reason,
   signal:"PASS",direction:"NONE",...input})!;
  // The projection only applies to the immutable 4.1.0 monitor. Keep a separate current control.
  if(identity==="original"){row.strategy_version="4.1.0";row.strategy_parameter_hash="bec882bd6b9f3858d55fa8fff022f5f0b5de5e68331352017001e54f5269fbc6";}
  if(identity==="current"){row.strategy_version=STRIKE_CONFIG.version;row.strategy_parameter_hash=STRIKE_PARAMETER_HASH;}
  assert.equal(await writeLiveDecisionBatch(pool,[row]),1);
  return row.id;
 };
 const waiting=await add();
 const champion=await add({},"champion");
 const newer=await add({observedAtMs:base.observedAtMs+1},"current");
 const actualError=await add({outcome:"ERROR"});
 const preparation=await add({stage:"PREPARE"});
 await add({ownerId:B,accountId:"account-b"});
 const page=await readLiveHistory(owner,{reason});
 assert.equal(page.rows.length,5);
 assert.equal(page.summary.passes,1);
 assert.equal(page.summary.blockedRecords,3);
 const byId=(id:string)=>page.rows.find(r=>r.row_id==="decision:"+id)!;
 assert.equal(byId(waiting).status,"PASS");
 assert.equal(byId(waiting).details.recordedOutcome,"BLOCKED");
 assert.equal(byId(champion).status,"BLOCKED");
 assert.equal(byId(newer).status,"BLOCKED");
 assert.equal(byId(actualError).status,"ERROR");
 assert.equal(byId(preparation).status,"BLOCKED");
 const pass=await readLiveHistory(owner,{reason,status:"PASS",limit:"1"});
 assert.equal(pass.rows.length,1);
 assert.equal(pass.rows[0]!.row_id,"decision:"+waiting);
 assert.equal(pass.nextCursor,null);
 const exported=await readLiveHistoryExportBatch(owner,{reason,status:"PASS",recordType:"LIVE_DECISION",limit:"1000"});
 assert.deepEqual(exported.rows,[byId(waiting)]);
 const exportedBlocked=await readLiveHistoryExportBatch(owner,{reason,status:"BLOCKED",recordType:"LIVE_DECISION",limit:"1000"});
 assert.deepEqual(new Set(exportedBlocked.rows.map(r=>r.row_id)),new Set([byId(champion).row_id,byId(preparation).row_id,byId(newer).row_id]));
 assert.equal((await readLiveHistory(owner,{reason,status:"BLOCKED"})).rows.length,3);
 assert.equal((await pool.query("SELECT outcome FROM private.strata_live_decision_log_v1 WHERE id=$1",[waiting])).rows[0].outcome,"BLOCKED");
 const financialAfter=(await readLiveHistory(owner,{})).summary;
 for(const key of ["submittedOrders","fills","netPnlMicros","feeMicros"] as const)
  assert.equal(financialAfter[key],financialBefore[key]);
});


test("STRIKE ledger history uses its retained entry identity, source facts and exact stake",async()=>{
 const id="40000000-0000-4000-8000-000000000004",market="KXBTC15M-STRIKE-HISTORY";
 const source={strategyId:"strike-quantitative-v4",version:"4.1.1",parameterHash:STRIKE_PARAMETER_HASH,
  implementationHash:"b".repeat(64),snapshot:{risk:{stakeLimit:"20000000"},
   market:{settlement:{targetUsd:"49064.48",openMs:now-900000,closeMs:now,ticks:[{priceUsd:"49018.81"}]}}}};
 const decision={strategyId:source.strategyId,version:source.version,parameterHash:source.parameterHash,
  source:{bot_strategy_id:source.strategyId,strike_source_id:id,evaluated_at:new Date(now-1000).toISOString()}};
 await pool.query("INSERT INTO public.v13_production_intent (id,account_id,market,side,kind,state,terminal,created_at,filled_hundredths,exchange_order_id,decision,request,policy_hash) VALUES($1,'account-a',$2,'NO','ENTRY','TERMINAL',true,$3,3000,'strike-history-order',$4,'{\"limitMicros\":610000}','policy-hash')",
 [id,market,new Date(now-1000),decision]);
 await pool.query("INSERT INTO private.strata_strike_v4_live_source VALUES($1,'account-a',$2,$3,$4)",[id,A,market,source]);
 const page=await readLiveHistory(owner,{market,recordType:"LEDGER_INTENT"});
 assert.equal(page.rows.length,1);const row=page.rows[0]!;
 assert.equal(row.strategy_version,"4.1.1");
 assert.equal(row.details.strategyParameterHash,STRIKE_PARAMETER_HASH);
 assert.equal(row.details.sourceProvenance,"STRIKE_LIVE_SOURCE");
 assert.equal(Number(row.details.configuredStakeCents),2000);
 assert.equal(row.details.btcPrice,"49018.81");assert.equal(row.details.target,"49064.48");
 assert.equal(row.details.releaseSha,null,"missing historical release identity stays unavailable");
 assert.equal(row.details.directSourceId,id);
 assert.equal((await readLiveHistory({subject:B,role:"STANDARD"},{market})).rows.length,0);
 // A mismatched owner can never contribute evidence to a ledger row.
 await pool.query("UPDATE private.strata_strike_v4_live_source SET owner_user_id=$2 WHERE id=$1",[id,B]);
 const mismatched=(await readLiveHistory(owner,{market,recordType:"LEDGER_INTENT"})).rows[0]!;
 assert.equal(mismatched.details.sourceProvenance,"HISTORICAL_LEDGER_INTENT");
 assert.equal(mismatched.details.btcPrice,null);
 assert.equal(mismatched.strategy_version,"4.1.1","ledger identity never falls back to the Champion policy");
 // The production source primary key is UUID. Invalid legacy JSON must not
 // throw a UUID cast error or make every history page unavailable.
 await pool.query("UPDATE private.strata_strike_v4_live_source SET owner_user_id=$2 WHERE id=$1",[id,A]);
 await pool.query("UPDATE public.v13_production_intent SET decision=jsonb_set(decision,'{source,strike_source_id}',to_jsonb($2::text)) WHERE id=$1",[id,"invalid-source-id"]);
 const malformed=(await readLiveHistory(owner,{market,recordType:"LEDGER_INTENT"})).rows[0]!;
 assert.equal(malformed.details.sourceProvenance,"HISTORICAL_LEDGER_INTENT");
 assert.equal(malformed.details.btcPrice,null);
 assert.equal(malformed.strategy_version,"4.1.1");
});

import {readHistorySessions,startHistorySession} from "./historySessions";

test("testing sessions preserve the ledger, survive controls, and keep a late exit with its opening session",async()=>{
 await pool.query(readFileSync("../../lib/db/drizzle/0056_strata_history_sessions.sql","utf8"));
 await pool.query(readFileSync("../../lib/db/drizzle/0057_history_session_policy_initplans.sql","utf8"));
 const financialBefore=await pool.query("SELECT (SELECT count(*) FROM public.v13_production_intent)::int intents,(SELECT count(*) FROM public.v13_production_event)::int events");
 const request={account:"account-a",name:"STRIKE tuning",requestId:"40000000-0000-4000-8000-000000000001"};
 const first=await startHistorySession(owner,request),replay=await startHistorySession(owner,request);
 assert.equal(first.session.id,replay.session.id);assert.equal(replay.replayed,true);
 assert.deepEqual((await pool.query("SELECT (SELECT count(*) FROM public.v13_production_intent)::int intents,(SELECT count(*) FROM public.v13_production_event)::int events")).rows,financialBefore.rows);
 const listing=await readHistorySessions(owner,{});
 assert.equal(listing.sessions.length,2);assert.equal(listing.currentSessionId,first.session.id);
 const archive=listing.sessions.find(s=>s.endedAt!==null)!;
 assert.equal(archive.startedAt,"1970-01-01T00:00:00.000Z");assert.equal(archive.endedAt,first.session.startedAt);
 const before=new Date(Date.parse(first.session.startedAt)-1).toISOString(),after=new Date(Date.parse(first.session.startedAt)+1).toISOString();
 await pool.query(`INSERT INTO public.v13_production_intent
  (id,account_id,market,side,kind,state,terminal,created_at,filled_hundredths,exchange_order_id,parent_id,decision,request,policy_hash)
  VALUES('session-old-entry','account-a','KXBTC15M-SESSION','YES','ENTRY','TERMINAL',true,$1,200,'session-buy',NULL,'{}','{}','policy-hash'),
  ('session-late-exit','account-a','KXBTC15M-SESSION','YES','EXIT','TERMINAL',true,$3,200,'session-sell','session-old-entry','{}','{}','policy-hash'),
  ('session-boundary-entry','account-a','KXBTC15M-SESSION','YES','ENTRY','BLOCKED',true,$2,0,NULL,NULL,'{}','{}','policy-hash')`,
  [before,first.session.startedAt,after]);
 await pool.query("INSERT INTO public.v13_production_position VALUES('session-old-entry','account-a',0,760000)");
 await pool.query(`INSERT INTO public.v13_production_event VALUES
 ('account-a','session-buy-event','session-old-entry','FILL','{"action":"BUY","feeMicros":"20000","grossMicros":"1000000","priceMicros":500000,"quantityHundredths":"200"}',-1020000,0,$1),
 ('account-a','session-sell-event','session-late-exit','FILL','{"action":"SELL","feeMicros":"20000","grossMicros":"1800000","priceMicros":900000,"quantityHundredths":"200"}',1780000,760000,$2)`,[before,after]);
 const old=await readLiveHistory(owner,{period:"session",sessionId:archive.id,market:"KXBTC15M-SESSION"});
 const current=await readLiveHistory(owner,{period:"session",sessionId:first.session.id,market:"KXBTC15M-SESSION"});
 assert.deepEqual(old.rows.map(r=>r.row_id).sort(),["intent:session-late-exit","intent:session-old-entry"]);
 assert.deepEqual(current.rows.map(r=>r.row_id),["intent:session-boundary-entry"]);
 assert.equal(old.summary.wins,1);assert.equal(old.summary.netPnlMicros,"760000");assert.equal(old.summary.feeMicros,"40000");
 assert.equal(current.summary.wins,0);assert.equal(current.summary.losses,0);
 const entire=await readLiveHistory(owner,{period:"all",market:"KXBTC15M-SESSION"});
 assert.equal(entire.rows.length,3);assert.equal(entire.summary.netPnlMicros,"760000");
 assert.doesNotThrow(()=>parseLiveHistoryQuery({period:"session",sessionId:first.session.id,from:"2020-01-01T00:00:00.000Z"},owner));
 assert.doesNotThrow(()=>parseLiveHistoryQuery({period:"all",from:"2020-01-01T00:00:00.000Z"},owner));
 assert.throws(()=>parseLiveHistoryQuery({period:"range",from:"2020-01-01T00:00:00.000Z"},owner),LiveHistoryRequestError);
 const params={period:"session",sessionId:archive.id,market:"KXBTC15M-SESSION",from:"1970-01-01T00:00:00.000Z",to:new Date().toISOString(),limit:"1"};
 let batch=await readLiveHistoryExportBatch(owner,params),rows=[...batch.rows],rounds=0;
 const firstCursor=batch.nextCursor!;
 await assert.rejects(readLiveHistoryExportBatch(owner,{...params,sessionId:first.session.id,cursor:firstCursor}),LiveHistoryRequestError);
 while(batch.nextCursor){assert.ok(++rounds<200);batch=await readLiveHistoryExportBatch(owner,{...params,cursor:batch.nextCursor});rows.push(...batch.rows);}
 assert.deepEqual(rows.map(r=>r.row_id).sort(),old.rows.map(r=>r.row_id).sort());
 await assert.rejects(pool.query("UPDATE private.strata_history_session_v1 SET name='rewritten' WHERE id=$1",[archive.id]),/history_session_immutable/);
 await assert.rejects(pool.query("DELETE FROM private.strata_history_session_v1 WHERE id=$1",[archive.id]),/history_session_delete_forbidden/);
 const concurrent={account:"account-a",name:"Second experiment",requestId:"40000000-0000-4000-8000-000000000002"};
 const both=await Promise.all([startHistorySession(owner,concurrent),startHistorySession(owner,concurrent)]);
 assert.equal(both[0].session.id,both[1].session.id);
 const saved=await readHistorySessions(owner,{});
 assert.equal(saved.sessions.length,3);assert.equal(saved.sessions.filter(s=>s.endedAt===null).length,1);
 for(let n=1;n<saved.sessions.length;n++)assert.equal(saved.sessions[n].endedAt,saved.sessions[n-1].startedAt);
 assert.equal((await readLiveHistory(owner,{period:"all",market:"KXBTC15M-SESSION"})).summary.netPnlMicros,"760000");
});

test("session resets are owner-only, administrators can read, and runtime RLS does not expose another owner",async()=>{
 const other={subject:B,role:"STANDARD"};
 const created=await startHistorySession(other,{account:"account-b",name:"Owner B",requestId:"50000000-0000-4000-8000-000000000001"});
 await assert.rejects(startHistorySession(owner,{account:"account-b",name:"forged",requestId:"50000000-0000-4000-8000-000000000002"}),e=>e instanceof LiveHistoryRequestError&&e.status===403);
 await assert.rejects(readHistorySessions(owner,{account:"account-b"}),LiveHistoryRequestError);
 await assert.rejects(readLiveHistory(owner,{period:"session",sessionId:created.session.id}),LiveHistoryRequestError);
 await assert.rejects(readLiveHistory({...owner,role:"ADMIN"},{scope:"all",period:"session",sessionId:created.session.id}),LiveHistoryRequestError);
 const administrative=await readHistorySessions(admin,{scope:"all",account:"account-b"});
 assert.equal(administrative.canReset,false);assert.equal(administrative.currentSessionId,created.session.id);
 await assert.rejects(startHistorySession(admin,{account:"account-b",name:"not owner",requestId:"50000000-0000-4000-8000-000000000003"}),LiveHistoryRequestError);
 assert.equal((await readHistorySessions(owner,{})).sessions.every(s=>s.accountId==="account-a"),true);
 await pool.query(`CREATE ROLE history_session_runtime NOLOGIN;
  GRANT USAGE ON SCHEMA private,public TO history_session_runtime;
  GRANT SELECT ON public.v13_production_account TO history_session_runtime;
  GRANT SELECT,INSERT ON private.strata_history_session_v1 TO history_session_runtime;
  GRANT UPDATE(ended_at) ON private.strata_history_session_v1 TO history_session_runtime;`);
 const c=await pool.connect();
 try{
  await c.query("BEGIN");await c.query("SET LOCAL ROLE history_session_runtime");
  assert.equal((await c.query("SELECT * FROM private.strata_history_session_v1")).rowCount,0);
  await c.query("SELECT set_config('strata.history_owner',$1,true),set_config('strata.history_admin','false',true)",[A]);
  const mine=(await c.query("SELECT owner_user_id::text FROM private.strata_history_session_v1")).rows;
  assert.ok(mine.length>0);assert.ok(mine.every(r=>r.owner_user_id===A));
  await assert.rejects(c.query(`INSERT INTO private.strata_history_session_v1(execution_account_id,owner_user_id,name,started_at)
   VALUES('account-b',$1,'forged',clock_timestamp())`,[B]),/row-level security/);
 }finally{await c.query("ROLLBACK");c.release();}
 assert.equal((await pool.query("SELECT has_table_privilege('anon','private.strata_history_session_v1','SELECT') a,has_table_privilege('authenticated','private.strata_history_session_v1','SELECT') b,has_table_privilege('service_role','private.strata_history_session_v1','SELECT') c")).rows.every(r=>!r.a&&!r.b&&!r.c),true);
});
test("STRIKE wait counts and receipt links span pages, preserve raw alerts and reject cross-account matches",async()=>{
 const market="KXBTC15M-26DEC300215-15", strategyId="strike-quantitative-v4";
 const insert=async(reasonCode:string,orderId?:string,intentId?:string)=>{
  const row=normalizeLiveDecision({...base,market,reasonCode,signal:"PASS",direction:orderId?"DOWN":"NONE",
   outcome:orderId?"ERROR":"BLOCKED",stage:orderId?"DISPATCH":"OBSERVATION"})!;
  row.strategy_version="4.3.0";
  row.strategy_parameter_hash=STRIKE_PARAMETER_HASH;
  row.facts={strategyId,orderId:orderId??null,intentId:intentId??null};
  assert.equal(await writeLiveDecisionBatch(pool,[row]),1);
 };
 for(const code of ["stop","stop_completed","settlement_pending","book_liquidity_unavailable","market_rollover_pending","account_hold"])
   await insert(code);
 for (const id of ["same","other","pending","bad"]) {
   const pending=id==="pending";
   await pool.query(`INSERT INTO public.v13_production_intent
    (id,account_id,market,side,kind,state,terminal,created_at,filled_hundredths,client_order_id,dispatch_at,exchange_order_id,decision,request)
    VALUES($1,$2,$3,'NO','ENTRY',$4,$5,$6,0,$7,$6,$8,$9,$10)`,
    ["receipt-"+id,id==="other"?"account-b":"account-a",market,pending?"UNKNOWN":"TERMINAL",!pending,
     new Date(now-3000),"client-"+id,"order-"+id,{strategyId,version:"4.3.0"},{limitMicros:500000}]);
   await insert("ack_unknown",id==="bad"?"mismatch":"order-"+id,"receipt-"+id);
 }
 const query={market,recordType:"LIVE_DECISION" as const};
 const page=await readLiveHistory(owner,{...query,limit:"1"});
 const summary=page.summary as Record<string,number>;
 assert.equal(summary.errors,4);
 assert.equal(summary.verifiedReceipts,1);
 assert.equal(summary.blockedRecords,6);
 assert.equal(summary.quoteWaits,2);
 assert.equal(summary.settlementWaits,1);
 assert.equal(summary.stopEvents,2);
 const alerts=await readLiveHistory(owner,{...query,status:"ERROR"});
 assert.equal(alerts.rows.filter(r=>r.details.strikeActivity==="VERIFIED_RECEIPT").length,1);
 assert.ok(alerts.rows.every(r=>r.status==="ERROR"&&r.details.recordedOutcome==="ERROR"));
 assert.equal((await readLiveHistory({subject:B,role:"STANDARD"},query)).rows.length,0);
});
test("latest stopped live run pins its owner, ignores failed ARM and spans reporting resets",async()=>{
 await pool.query(`CREATE TABLE private.strata_owner_arm_attempt(execution_account_id text,owner_user_id uuid,
   control_epoch bigint,created_at timestamptz,state text);
   CREATE TABLE private.kalshi_account_worker_lease(execution_account_id text,owner_user_id uuid,
   arm_requested boolean,state text,released_at timestamptz);`);
 const when=new Date(Date.now()-120000).toISOString();
 await pool.query(`INSERT INTO private.strata_owner_arm_attempt VALUES
   ('account-a',$1,1,$3::timestamptz-interval '2 hours','STARTED'),
   ('account-a',$1,2,$3,'STARTED'),('account-a',$1,3,$3::timestamptz+interval '15 seconds','BLOCKED'),
   ('account-b',$2,4,$3::timestamptz+interval '12 seconds','STARTED')`,[A,B,when]);
 await pool.query(`INSERT INTO private.kalshi_account_worker_lease VALUES
   ('account-a',$1,false,'owned',null),('account-b',$2,false,'released',clock_timestamp())`,[A,B]);
 const run=()=>readHistorySessions(owner,{latestLive:"1"});
 const live=(await run()).latestLive!;
 assert.equal(live.accountId,"account-a");
 assert.equal(live.from,when);
 assert.equal(live.recovering,true);
 assert.ok(Date.parse(live.to)>Date.parse(when));
 assert.equal((await readHistorySessions(admin,{scope:"all",latestLive:"1"})).latestLive,null);
 await assert.rejects(readHistorySessions(owner,{account:"account-b",latestLive:"1"}),LiveHistoryRequestError);
 await pool.query("UPDATE private.kalshi_account_worker_lease SET state='released',released_at=clock_timestamp() WHERE execution_account_id='account-a'");
 assert.equal((await run()).latestLive!.recovering,false);
 await pool.query("UPDATE private.kalshi_account_worker_lease SET state='owned',arm_requested=true WHERE execution_account_id='account-a'");
 assert.equal((await run()).latestLive,null);
 await assert.rejects(readHistorySessions(owner,{latestLive:"other"}),LiveHistoryRequestError);
});

test("GTB reports the offset BUY once, without adding a second flat trade",async()=>{
 const {GTB_ID,GTB_HASH}=await import("../gtb/identity");
 const identity=JSON.stringify({strategyId:GTB_ID,parameterHash:GTB_HASH,source:{bot_strategy_id:GTB_ID}});
 const query=(suffix:string)=>readLiveHistory(owner,{period:"all",market:"KXBTC15M-GTB-"+suffix});
 // qty, quantity netted on this purchase, fee on each leg, and price of the offset.
 for(const [name,qty,matched,fee,price] of [
   ["WIN",100,100,0,300000],["LOSS",100,100,10000,620000],
   ["FLAT",100,100,0,610000],["PART",100,50,1000,300000],
   ["OPEN",100,0,0,300000]
 ] as const){
  const market="KXBTC15M-GTB-"+name;
  const net=matched*(1000000-390000-price)/100-fee-fee*matched/qty;
  for(const [side,q,cost,credit,pnl] of [["YES",matched,390000,0,0],["NO",qty,price,matched*10000,net]] as const){
   if(!q)continue;
   const id=market+side;
   await pool.query(`INSERT INTO public.v13_production_intent
    (id,account_id,market,side,kind,state,terminal,created_at,filled_hundredths,exchange_order_id,decision,request,policy_hash)
    VALUES($1,'account-a',$2,$3,'ENTRY','TERMINAL',true,clock_timestamp()-interval '1 second',$4,$1,$5::jsonb,'{}','policy-hash')`,
    [id,market,side,q,identity]);
   await pool.query("INSERT INTO public.v13_production_position VALUES($1,'account-a',$2,$3)",
    [id,side==="YES"?0:qty-matched,side==="YES"?net:0]);
   const gross=cost*q/100;
   await pool.query(`INSERT INTO public.v13_production_event VALUES
    ('account-a',$1,$1,'FILL',$2::jsonb,$3,$4,clock_timestamp()-interval '1 second')`,
    [id,JSON.stringify({action:"BUY",priceMicros:cost,quantityHundredths:q,grossMicros:gross,feeMicros:fee}),credit-gross-fee,pnl]);
  }
  const page=await query(name);
  assert.equal(page.summary.netPnlMicros,matched?String(net):null);
  assert.equal(page.summary.feeMicros,String(fee*2));
  assert.equal(page.summary.wins,Number(net>0));
  assert.equal(page.summary.losses,Number(net<0));
  assert.equal(page.summary.breakeven,Number(name==="FLAT"));
  const closing=page.rows.find(r=>r.row_id==="intent:"+market+"NO")!;
  assert.equal(closing.status,matched===qty?"FILLED_EXIT":"FILLED_OPEN");
  assert.equal(closing.net_pnl_micros,matched?String(net):null);
  const facts=closing.details as Record<string,unknown>;
  assert.equal(facts.closedTradeNetPnlMicros,null);
  assert.equal(facts.strategyParameterHash,GTB_HASH);
  assert.equal(closing.strategy_version,null);
  assert.equal((await readLiveHistory({subject:B,role:"STANDARD"},{period:"all",market})).rows.length,0);
 }
});
