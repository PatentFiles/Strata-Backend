import test from 'node:test';import assert from 'node:assert/strict';
import {V13_CHAMPION_PARAMETER_HASH,V13_CHAMPION_PARAMETER_SET} from '@workspace/v13-strategy';
import {PARAMETER_HASH as ACTIVE_V41_HASH,STRIKE as ACTIVE_V41} from '../strike/v4/spec';
import {PARAMETER_HASH as FROZEN_V40_HASH} from '../strike/v4_0/spec';
import {ownerArmBotBinding} from '../strata/ownerArmBotBinding';
import {readOwnerBotCatalog,selectOwnedBot,prepareOwnerBotChange,qualifiedWarrenRelease,readRuntimeBotChoice,CHAMPION_BOT,WARREN_BOT,WARREN_BOT_HASH,STRIKE_WARREN_BOT,STRIKE_WARREN_BOT_HASH} from './ownerBotCatalog';
const owner='10000000-0000-4000-8000-000000000001';
const policyHash='a'.repeat(64),sha='b'.repeat(40);
const row={id:'synthetic-owned-account',policy_state:'APPROVED',policy_hash:policyHash,
 strategy_parameter_set_id:V13_CHAMPION_PARAMETER_SET.id,strategy_parameter_hash:V13_CHAMPION_PARAMETER_HASH,
 worker_state:'released',arm_requested:false,account_kill:false,kill_switch:false,execution_enabled:true,
 blocked_reason:null,reserved_micros:'0',open_positions:0,unresolved_intents:0,pending_exits:0,reconciled_at:new Date(),selected_bot:null,selection_revision:null};
const db=(rows:Record<string,unknown>[])=>( {query:async(sql:string,args?:unknown[])=>{
 assert.match(sql,/owner_user_id/);assert.deepEqual(args,[owner]);
 assert.doesNotMatch(sql,/\b(UPDATE|INSERT|DELETE)\b/);return {rows};
}} );
test('V4.1 keeps the existing saved Warren identity while versioning execution independently',()=>{
 assert.equal(STRIKE_WARREN_BOT_HASH,FROZEN_V40_HASH);
 assert.equal(STRIKE_WARREN_BOT_HASH,'052de6269548d1cd4f041da469ca3c74f76997dcbeef22456018eb7222f0443e');
 assert.equal(ACTIVE_V41.version,'4.7.0');
 assert.notEqual(ACTIVE_V41_HASH,STRIKE_WARREN_BOT_HASH);
});
test('owner ARM read-only review projects only exact unchanged-policy SHA renewal',async()=>{
 const previous=process.env.RAILWAY_GIT_COMMIT_SHA;
 process.env.RAILWAY_GIT_COMMIT_SHA=sha;
 try{
 const old='c'.repeat(40),common={...row,selected_bot:STRIKE_WARREN_BOT,
  selected_fingerprint:STRIKE_WARREN_BOT_HASH,selected_policy_hash:policyHash,
  selection_revision:37,selection_sha:old};
 const stale=await readOwnerBotCatalog(owner,db([common]));
 assert.equal(stale.ok,true);
 if(!stale.ok)return;
 assert.equal(stale.releaseOnlyReauthorization,true);
 assert.equal(stale.currentPolicyVerified,false);
 const projected=ownerArmBotBinding(stale);
 assert.equal(projected.botId,STRIKE_WARREN_BOT);
 assert.equal(projected.botRevision,38);
 const renewed=await readOwnerBotCatalog(owner,db([{...common,selection_revision:38,selection_sha:sha}]));
 assert.equal(renewed.ok,true);
 if(renewed.ok)assert.deepEqual(ownerArmBotBinding(renewed),{...projected,releaseOnly:false});
 const changed=await readOwnerBotCatalog(owner,db([{...common,selected_policy_hash:'e'.repeat(64)}]));
 assert.equal(changed.ok,true);
 assert.throws(()=>ownerArmBotBinding(changed),/owner_arm_bot_selection_unverified/);
 const forged=await readOwnerBotCatalog(owner,db([{...common,selected_fingerprint:'f'.repeat(64)}]));
 assert.throws(()=>ownerArmBotBinding(forged),/owner_arm_bot_selection_unverified/);
 }finally{if(previous===undefined)delete process.env.RAILWAY_GIT_COMMIT_SHA;
   else process.env.RAILWAY_GIT_COMMIT_SHA=previous;}
});
test('original champion identity stays owner scoped and selectable only when stopped',async()=>{
 const r=await readOwnerBotCatalog(owner,db([row]));assert.equal(r.ok,true);
 if(r.ok){assert.equal(r.currentBotId,CHAMPION_BOT);assert.equal(r.currentPolicyVerified,true);
  assert.equal(r.selectionEnabled,true);assert.equal(r.executionAuthority,'ACCOUNT_OWNER_ONLY');
  assert.equal(r.bots[1].id,STRIKE_WARREN_BOT);assert.equal(r.bots[1].name,'Warren Buffett');assert.equal(r.bots[1].status,'LIVE_QUALIFIED');
  assert.equal(r.bots[1].parameterHash,STRIKE_WARREN_BOT_HASH);}
});
test('a running worker, old cash or missing approval cannot save strategy',async()=>{
 for(const patch of [{worker_state:'owned',arm_requested:true},{blocked_reason:'hold'},
  {reconciled_at:new Date(0)},{open_positions:1},{unresolved_intents:1},{pending_exits:1},{policy_state:'DRAFT'},{strategy_parameter_hash:'f'.repeat(64)},
   {worker_state:'released',arm_requested:false,account_kill:true},
   {worker_state:'killed',account_kill:true,kill_switch:false,execution_enabled:true}]){
  const r=await readOwnerBotCatalog(owner,db([{...row,...patch}]));
  assert.equal(r.ok,true);if(r.ok)assert.equal(r.selectionEnabled,false);
 }
});
test('exact one-plan, KILLed, flat funding hold only permits a STOPPED bot preference; never trade',async()=>{
 const staging={...row,worker_state:null,arm_requested:null,account_kill:null,
  kill_switch:true,execution_enabled:false,commissioned:true,cash_precision_verified:true,
  cash_micros:'25000000',active_topups:1,blocked_reason:'owner_topup_maintenance',
  reconciled_at:new Date(0)};
 const ok=await readOwnerBotCatalog(owner,db([staging]));
 assert.equal(ok.ok,true);
 if(ok.ok){assert.equal(ok.selectionEnabled,true);assert.equal(ok.fundingHoldSelectionOnly,true);
  assert.equal(ok.reason,'owner_bot_choice_pending_funding_reconciliation');
  assert.equal(ok.workerMayBeActive,false);}
 for(const bad of [
  {active_topups:0},{active_topups:2},{blocked_reason:'fee_hold'},
  {commissioned:false},{cash_precision_verified:false},{cash_micros:'unknown'},
  {worker_state:'owned',arm_requested:true,account_kill:false},
  {kill_switch:false},{execution_enabled:true},{open_positions:1},
  {pending_exits:1},{unresolved_intents:1},{reserved_micros:'10'}
 ]){
  const out=await readOwnerBotCatalog(owner,db([{...staging,...bad}]));
  assert.equal(out.ok,true);
  if(out.ok)assert.equal(out.selectionEnabled,false,JSON.stringify(bad));
 }
});
test('no owner spoofing or guessed default for missing/ambiguous account',async()=>{
 assert.equal((await readOwnerBotCatalog('wrong',db([row]))).ok,false);
 for(const rows of [[],[row,row]])assert.equal((await readOwnerBotCatalog(owner,db(rows))).ok,false);
});
test('saved legacy Warren stays visible and requires an explicit STRIKE upgrade',async()=>{
 for(const selection_sha of [sha,'d'.repeat(40)]){
  const r=await readOwnerBotCatalog(owner,db([{...row,selected_bot:WARREN_BOT,
   selected_fingerprint:WARREN_BOT_HASH,selected_policy_hash:policyHash,selection_revision:1,selection_sha}]));
  assert.ok(r.ok);
  assert.equal(r.currentBotId,WARREN_BOT);assert.equal(r.currentPolicyVerified,false);
  assert.equal(r.reason,'warren_strike_upgrade_required');assert.equal(r.selectionEnabled,true);
  assert.equal(r.requiresReauthorization,true);assert.equal(r.releaseOnlyReauthorization,false);
  assert.equal(r.savedPolicyReauthorization,false);assert.equal(r.bots[1].id,STRIKE_WARREN_BOT);
  assert.equal(r.bots[1].status,'LIVE_QUALIFIED');
 }
});
test('legacy Warren cannot be newly selected or silently substituted',async()=>{
 assert.equal(qualifiedWarrenRelease(sha,{} as NodeJS.ProcessEnv),false);
 const failed=await selectOwnedBot(owner,{botId:WARREN_BOT,confirmation:'wrong'},{} as never);
 assert.equal(failed.ok,false);
 const legacy=await selectOwnedBot(owner,{botId:WARREN_BOT,confirmation:'I_SELECT_THIS_EXACT_BOT_FOR_MY_OWN_STOPPED_ACCOUNT_V1',
  requestId:'10000000-0000-4000-8000-000000000099',expectedPolicyHash:policyHash,expectedRevision:0,expectedSha:sha},{} as never);
 assert.equal(legacy.ok,false);
 assert.match(WARREN_BOT_HASH,/^[a-f0-9]{64}$/);assert.match(STRIKE_WARREN_BOT_HASH,/^[a-f0-9]{64}$/);
 const current=await readRuntimeBotChoice({query:async()=>({rows:[]})},owner,'account',policyHash,sha);
 assert.equal(current,CHAMPION_BOT);
 assert.equal(await readRuntimeBotChoice({query:async()=>({rows:[{
  bot_id:WARREN_BOT,bot_fingerprint:WARREN_BOT_HASH,policy_hash:policyHash,release_sha:sha}]})},
  owner,'account',policyHash,sha),WARREN_BOT);
});

test('cash expiry alone explains why a safely stopped account cannot switch; explicit maintenance renews it',async()=>{
 const current={...row,reconciled_at:new Date(0)};
 let cashCalls=0;
 const result=await prepareOwnerBotChange(owner,{confirmation:'PREPARE_STOPPED_OWNER_BOT_CHANGE_V1'},db([current]),
  async()=>{cashCalls++;current.reconciled_at=new Date();return {ok:true,reason:'cash_reconciled'};});
 assert.equal(result.ok,true);assert.equal(cashCalls,1);
 if(result.ok){assert.equal(result.catalog.selectionEnabled,true);assert.equal(result.ordersSubmitted,false);assert.equal(result.transferAttempted,false);}
});
test('preparation cannot reconcile running worker, uncertain order, reserved cash or financial hold',async()=>{
 for(const patch of [{worker_state:'owned',arm_requested:true},{unresolved_intents:1},
  {reserved_micros:'50000'},{blocked_reason:'fee_hold'},{open_positions:1},{pending_exits:1}]){
  let attempts=0;
  const r=await prepareOwnerBotChange(owner,{confirmation:'PREPARE_STOPPED_OWNER_BOT_CHANGE_V1'},
   db([{...row,reconciled_at:new Date(0),...patch}]),async()=>{attempts++;return {ok:true,reason:'cash_reconciled'};});
  assert.equal(r.ok,false);assert.equal(attempts,0);
 }
});
test('preparation rejects unapproved spoofed requests and refuses changed account readback',async()=>{
 let calls=0;
 const no=await prepareOwnerBotChange(owner,{confirmation:'wrong'},db([row]),async()=>{calls++;return {ok:true,reason:'cash_reconciled'};});
 assert.equal(no.ok,false);assert.equal(calls,0);
 const mutable={...row,reconciled_at:new Date(0),selection_revision:0};
 const changed=await prepareOwnerBotChange(owner,{confirmation:'PREPARE_STOPPED_OWNER_BOT_CHANGE_V1'},db([mutable]),async()=>{
  mutable.reconciled_at=new Date();mutable.selection_revision=1;return {ok:true,reason:'cash_reconciled'};
 });
 assert.equal(changed.ok,false);
});

test('only unchanged approved policy can be marked as exact-release-only reauthorization',async()=>{
 const before=process.env.RAILWAY_GIT_COMMIT_SHA;
 const fixture={NODE_ENV:'production',STRATA_WARREN_BUFFETT_LIVE_ENABLED:'true',STRATA_WARREN_BUFFETT_LIVE_SHA:sha};
 const saved=Object.keys(fixture).map(k=>[k,process.env[k]] as const);
 try{
  Object.assign(process.env,fixture,{RAILWAY_GIT_COMMIT_SHA:sha});
  assert.equal(qualifiedWarrenRelease(sha),true);
  const common={...row,selected_bot:STRIKE_WARREN_BOT,selected_fingerprint:STRIKE_WARREN_BOT_HASH,
   selected_policy_hash:policyHash,selection_sha:'c'.repeat(40),selection_revision:7};
  const rotated=await readOwnerBotCatalog(owner,db([common]));
  assert.equal(rotated.ok,true);
  if(rotated.ok){assert.equal(rotated.requiresReauthorization,true);
   assert.equal(rotated.releaseOnlyReauthorization,true);
   assert.equal(rotated.reason,'owner_bot_requires_exact_release_reauthorization');}
  const changed=await readOwnerBotCatalog(owner,db([{...common,selected_policy_hash:'d'.repeat(64)}]));
  assert.equal(changed.ok,true);
  if(changed.ok){assert.equal(changed.requiresReauthorization,true);
   assert.equal(changed.releaseOnlyReauthorization,false);
   assert.equal(changed.reason,'owner_bot_changed_financial_policy_requires_review');}
  const stale=await readOwnerBotCatalog(owner,db([{...common,reconciled_at:new Date(0)}]));
  assert.equal(stale.ok,true);
  if(stale.ok){assert.equal(stale.selectionEnabled,false);
   assert.equal(stale.reason,'owner_bot_cash_reconciliation_stale');}
  const unknown=await readOwnerBotCatalog(owner,db([{...common,selected_fingerprint:'f'.repeat(64)}]));
  assert.equal(unknown.ok,true);
  if(unknown.ok){assert.equal(unknown.selectionEnabled,false);
   assert.equal(unknown.reason,'owner_bot_selection_invalid');}
 }finally{
  if(before===undefined)delete process.env.RAILWAY_GIT_COMMIT_SHA;
  else process.env.RAILWAY_GIT_COMMIT_SHA=before;
  for(const [key,value] of saved)if(value===undefined)delete process.env[key];else process.env[key]=value;
 }
});

test('owner bot catalog keeps the economic discharge projection gated and fail closed',async()=>{
 const previous=process.env.STRATA_ECONOMIC_EXIT_FINALITY_ENABLED;
 try{
  for(const enabled of [false,true]){
   process.env.STRATA_ECONOMIC_EXIT_FINALITY_ENABLED=enabled?'true':'false';
   let captured='';
   const db={query:async(sql:string,args?:unknown[])=>{
    captured=sql;
    assert.deepEqual(args,[owner]);
    return {rows:[row]};
   }};
   const result=await readOwnerBotCatalog(owner,db);
   assert.equal(result.ok,true);
   if(enabled){
    assert.match(captured,/i\.kind IS DISTINCT FROM 'EXIT'/);
    assert.match(captured,/x\.execution_account_id,x\.client_order_id/);
    assert.match(captured,/CASE WHEN EXISTS/);
   }else{
    assert.doesNotMatch(captured,/strata_has_economic_exit_discharge/);
   }
  }
 }finally{
  if(previous===undefined)delete process.env.STRATA_ECONOMIC_EXIT_FINALITY_ENABLED;
  else process.env.STRATA_ECONOMIC_EXIT_FINALITY_ENABLED=previous;
 }
});

test('V5 trial selection requires trial consent and exact trial status and fingerprint at ARM',async()=>{
 const {V5_TRIAL_ID:id,V5_TRIAL_HASH:parameterHash}=await import('../strike/v5/spec');
 assert.equal(parameterHash,'9199d721e03c557e5c9ab9876b27113a1945e23f8e310e029a8745ffd760bf8a');
 const request={botId:id,confirmation:'I_SELECT_THIS_EXACT_BOT_FOR_MY_OWN_STOPPED_ACCOUNT_V1',
   requestId:'10000000-0000-4000-8000-000000000099',expectedPolicyHash:policyHash,expectedRevision:0,expectedSha:sha};
 const denied=await selectOwnedBot(owner,request,{} as never);
 assert.equal(denied.ok,false);
 const spec={id,parameterHash,status:'LIVE_TRIAL'};
 const catalog={ok:true,currentBotId:id,currentPolicyVerified:true,selectionRevision:3,bots:[spec]};
 assert.equal(ownerArmBotBinding(catalog).botId,id);
 assert.throws(()=>ownerArmBotBinding({...catalog,currentPolicyVerified:false,releaseOnlyReauthorization:true}));
 for(const bad of [{...spec,status:'LIVE_QUALIFIED'},{...spec,parameterHash:policyHash}])
   assert.throws(()=>ownerArmBotBinding({...catalog,bots:[bad]}));
});

test('Live reversal requires its own consent, live rule status and fingerprint at ARM',async()=>{
 const {FIXED_ID:id,FIXED_HASH:parameterHash}=await import('../strike/v5/spec');
 assert.equal(parameterHash,'f3616bfac63e1bc4c0eeea6c7f2e7c1a7c7aeed18e6d6da6ee2544e506579f83');
 const request={botId:id,confirmation:'I_SELECT_THIS_EXACT_BOT_FOR_MY_OWN_STOPPED_ACCOUNT_V1',
   requestId:'10000000-0000-4000-8000-000000000099',expectedPolicyHash:policyHash,expectedRevision:0,expectedSha:sha};
 const denied=await selectOwnedBot(owner,request,{} as never);
 assert.equal(denied.ok,false);
 const spec={id,parameterHash,status:'LIVE_FIXED'};
 const catalog={ok:true,currentBotId:id,currentPolicyVerified:true,selectionRevision:3,bots:[spec]};
 assert.equal(ownerArmBotBinding(catalog).botId,id);
 assert.throws(()=>ownerArmBotBinding({...catalog,currentPolicyVerified:false,releaseOnlyReauthorization:true}));
 for(const bad of [{...spec,status:'LIVE_TRIAL'},{...spec,status:'LIVE_QUALIFIED'},{...spec,parameterHash:policyHash}])
   assert.throws(()=>ownerArmBotBinding({...catalog,bots:[bad]}));
});
