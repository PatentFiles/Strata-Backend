import test from 'node:test';import assert from 'node:assert/strict';import express from 'express';import type {AddressInfo} from 'node:net';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {economicSettlementRouter} from './ownerEconomicSettlementRoute';
import {captureEconomicSettlementScope,createEconomicSettlementService,economicSettlementEnabled,ECONOMIC_SETTLEMENT_CONFIRM,RETIRE_SETTLED_TASK_CONFIRM,releaseRetirementReadLocks} from '../lib/strata/ownerEconomicSettlementService';
const owner='11111111-1111-4111-8111-111111111111',requestId='22222222-2222-4222-8222-222222222222';

test('economic recovery is default-off and exact release bound',()=>{
 assert.equal(economicSettlementEnabled({}),false);
 assert.equal(economicSettlementEnabled({RAILWAY_GIT_COMMIT_SHA:'a'.repeat(40),STRATA_ECONOMIC_SETTLEMENT_RECOVERY_SHA:'b'.repeat(40)}),false);
 assert.equal(economicSettlementEnabled({RAILWAY_GIT_COMMIT_SHA:'a'.repeat(40),STRATA_ECONOMIC_SETTLEMENT_RECOVERY_SHA:'a'.repeat(40)}),true);
});
test('service refuses selector injection and implicit authorization before touching a database',async()=>{
 const db={connect:()=>{throw Error('unexpected_database');},query:()=>{throw Error('unexpected_database');}};
 const s=createEconomicSettlementService({db:db as never,enabled:()=>true,sha:()=> 'a'.repeat(40),isScheduled:()=>false});
 for(const v of [null,[],{}, {requestId,scopeDigest:'b'.repeat(64),releaseSha:'a'.repeat(40)},
  {requestId,scopeDigest:'b'.repeat(64),releaseSha:'a'.repeat(40),confirmation:ECONOMIC_SETTLEMENT_CONFIRM,ownerId:'other'}]){
  const r=await s.apply(owner,v);assert.equal(r.ok,false);assert.equal(r.reason,'economic_settlement_explicit_owner_scope_required');
 }
});
test('mounted routes bind authenticated owner, require explicit intent and retain readback after disable',async()=>{
 const calls:string[]=[];let enabled=true;
 const result={ok:true,status:'RECORDED',reason:'economic_settlement_posted_transport_remains_unknown',accountingPosted:true};
 const service={enabled:()=>enabled,preview:async(who:string)=>{calls.push('preview:'+who);return {...result,accountingPosted:false};},
  retireStoppedTask:async(who:string,confirmation:unknown)=>{calls.push('retire:'+who);assert.equal(confirmation,RETIRE_SETTLED_TASK_CONFIRM);return {ok:true,taskRetired:true,accountingPosted:false};},
  apply:async(who:string)=>{calls.push('apply:'+who);return result;},
  outcome:async(who:string,id:string)=>{calls.push('outcome:'+who+':'+id);return result;},
  cancel:async(who:string,id:string)=>{calls.push('cancel:'+who+':'+id);return {ok:false,status:'CANCELED',accountingPosted:false};}} as unknown as ReturnType<typeof createEconomicSettlementService>;
 const app=express();app.use(express.json());app.use((req,res,next)=>{res.locals.strata={subject:req.get('X-Test-Owner')??''};next();});
 app.use('/economic',economicSettlementRouter(service));const server=app.listen(0,'127.0.0.1');await new Promise<void>(resolve=>server.once('listening',resolve));
 const base=`http://127.0.0.1:${(server.address() as AddressInfo).port}/economic`;
 const post=(path:string,body:unknown={},auth=true,header:Record<string,string>={})=>fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json',...(auth?{'X-Test-Owner':owner}:{}),...header},body:JSON.stringify(body)});
 try{
  assert.equal((await post('/preview',{},false)).status,401);
  assert.equal((await post('/preview')).status,400);
  assert.equal((await post('/preview?owner=other',{},true,{'X-Strata-Read-Intent':'inspect-economic-settlement'})).status,400);
  assert.equal((await post('/preview',{accountId:'foreign'},true,{'X-Strata-Read-Intent':'inspect-economic-settlement'})).status,400);
  assert.equal(calls.length,0);
  const p=await post('/preview',{},true,{'X-Strata-Read-Intent':'inspect-economic-settlement'});assert.equal(p.status,200);assert.equal(p.headers.get('cache-control'),'private, no-store');
  const retirement={confirmation:RETIRE_SETTLED_TASK_CONFIRM,releaseRetirementReadLocks},intent={'X-Strata-Action-Intent':'retire-settled-stopped-task'};
  assert.equal((await post('/retire-stopped-task',retirement,false,intent)).status,401);
  assert.equal((await post('/retire-stopped-task',retirement)).status,400);
  assert.equal((await post('/retire-stopped-task?owner=foreign',retirement,true,intent)).status,400);
  assert.equal((await post('/retire-stopped-task',{...retirement,accountId:'foreign'},true,intent)).status,400);
  const retired=await post('/retire-stopped-task',retirement,true,intent);
  assert.equal(retired.status,200);
  assert.deepEqual(await retired.json(),{ok:true,taskRetired:true,accountingPosted:false});
  assert.equal((await post('/apply')).status,400);
  assert.equal((await post('/apply',{},true,{'X-Strata-Action-Intent':'post-economic-settlement'})).status,200);
  enabled=false;assert.equal((await post('/preview',{},true,{'X-Strata-Read-Intent':'inspect-economic-settlement'})).status,404);
  assert.equal((await post('/apply',{},true,{'X-Strata-Action-Intent':'post-economic-settlement'})).status,404);
  const out=await fetch(`${base}/outcome?requestId=${requestId}`,{headers:{'X-Test-Owner':owner}});assert.equal(out.status,200);
  assert.equal((await post('/cancel',{requestId,confirmation:'CANCEL_ONLY_THIS_ECONOMIC_SETTLEMENT_REQUEST'})).status,200);
  assert.deepEqual(calls,[`preview:${owner}`,`retire:${owner}`,`apply:${owner}`,`outcome:${owner}:${requestId}`,`cancel:${owner}:${requestId}`]);
 }finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
});
test('ordinary reconciliation retains reserve when a settled parent still has uncertain exit transport',()=>{
 const ledger=readFileSync('src/lib/v13-production/ledger.ts','utf8');
 assert.match(ledger,/const economicDischarges=await readEconomicExitDischarges\(tx,a\.id,true\)/);
 assert.match(ledger,/assertNoEconomicExitContradiction\(economicDischarges,snapshot\)/);
 assert.match(ledger,/uncertainExit = intents\.some\(child => child\.parent_id === i\.id && !child\.terminal && child\.state !== "BLOCKED" && !financiallyDischarged\.has\(child\.id\)\)/);
 assert.match(ledger,/uncertainExit \? money\(i\.reserved_micros\) : 0n/);
 const routes=readFileSync('src/routes/userExecutionRouter.ts','utf8');
 assert.ok(routes.indexOf('economicSettlementRouter(createEconomicSettlementService')>routes.indexOf('requireUser'));
 const commit=readFileSync('src/lib/strata/ownerEconomicSettlementCommit.ts','utf8');
 assert.doesNotMatch(commit,/UPDATE\s+(?:public\.)?v13_production_intent|UPDATE\s+private\.kalshi_account_worker_lease|UPDATE\s+private\.strata_emergency_exit_reservations/i);
 assert.doesNotMatch(commit,/SET\s+(?:kill_switch|execution_enabled|reserved_micros|arm_requested)\s*=/i);
});
test('only a stale disarmed owned lease can reach the read-only evidence path while scheduled',async()=>{
 const build='a'.repeat(40), now=1700000000000;
 const market='KXBTC15M-FIXTURE', clientOrder='v13p-fixture';
 const raw=JSON.stringify({client_order_id:clientOrder,ticker:market,reduce_only:true,post_only:false,
  time_in_force:'immediate_or_cancel',subaccount:1,exchange_index:2,side:'ask'});
 const pin={account_id:'fixture-account',owner_id:owner,reservation_id:requestId,key_fingerprint:'b'.repeat(64),
  client_order_id:clientOrder,market_ticker:market,order_request_json:raw,
  order_digest:createHash('sha256').update(raw).digest('hex'),revision:['1','2','3']};
 const lease={state:'owned',account_kill:false,arm_requested:false,heartbeat_at:new Date(now-60000)};
 const readIntentCases=[
  {state:{},expected:'economic_settlement_current_credential_pair_unverified',reached:true},
  {state:{arm_requested:true},expected:'economic_settlement_worker_not_stale_or_released',reached:false},
  {state:{heartbeat_at:new Date(now-1000)},expected:'economic_settlement_worker_not_stale_or_released',reached:false},
  {state:{state:'killed',account_kill:true},expected:'economic_settlement_worker_not_stale_or_released',reached:false},
  {state:{state:'released'},expected:'economic_settlement_worker_not_stale_or_released',reached:false},
 ];
 for(const c of readIntentCases){
  const log:string[]=[];
  const tx={release:()=>log.push('released'),query:async(sql:string,params?:unknown[])=>{
   log.push(sql);
   if(sql.includes('r.order_request_json,r.order_digest')){assert.deepEqual(params,[owner]);return {rows:[pin]};}
   if(sql.includes('SELECT * FROM public.v13_production_account')){assert.deepEqual(params,['fixture-account',owner]);return {rows:[{}]};}
   if(sql.includes('SELECT w.*,w.xmin'))return {rows:[{...lease,...c.state}]};
   return {rows:[]};
  }};
  const db={connect:async()=>tx};
  const scheduled=(who:string,id:string)=>{assert.equal(who,owner);assert.equal(id,'fixture-account');return true;};
  const s=createEconomicSettlementService({db:db as never,now:()=>now,enabled:()=>true,sha:()=>build,isScheduled:scheduled});
  const result=await s.preview(owner);
  assert.equal(result.ok,false);
  assert.equal(result.reason,c.expected);
  assert.equal(result.accountingPosted,false);assert.equal(result.ordersSubmitted,false);assert.equal(result.reserveReleased,false);
  assert.equal('scopeDigest' in result,false);assert.equal('releaseSha' in result,false);
  assert.equal(log.some(sql=>sql.includes('ORDER BY c.role,c.id')),c.reached);
  assert.equal(log.some(sql=>/^(?:INSERT|UPDATE|DELETE|COMMIT)|FOR UPDATE/i.test(sql.trim())),false);
  assert.deepEqual(log.slice(-2),['ROLLBACK','released']);
  log.length=0;
  await assert.rejects(captureEconomicSettlementScope(tx as never,owner,build,now,scheduled),/economic_settlement_worker_must_be_stopped/);
  assert.equal(log.some(sql=>sql.includes('SELECT w.*,w.xmin')),false);
 }
});

test('retirement lock cleanup discards a broken connection without reversing known task retirement',async()=>{
 const changes:(boolean|undefined)[]=[];
 await releaseRetirementReadLocks({query:async()=>{throw Error('unacknowledged rollback');},release:(discard?:boolean)=>{changes.push(discard);}} as never);
 await releaseRetirementReadLocks({query:async()=>({}),release:(discard?:boolean)=>{changes.push(discard);}} as never);
 assert.deepEqual(changes,[true,undefined]);
});
