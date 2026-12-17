import test from 'node:test';import assert from 'node:assert/strict';
import {directTargetReadiness,TARGET_INITIALIZATION_MS} from './directTargetReadiness';
import {liveAnalyticsFailure,normalizeLiveDecision} from './liveDecisionAnalytics';
const base={target:null,status:'pending',openMs:100000,nowMs:100001,previouslyReady:false};
test('only genuine initial absence receives a bounded wait, never trading readiness',()=>{
 assert.equal(directTargetReadiness(base),'waiting');
 assert.equal(directTargetReadiness({...base,nowMs:base.openMs+TARGET_INITIALIZATION_MS}),'waiting');
 assert.equal(directTargetReadiness({...base,nowMs:base.openMs+TARGET_INITIALIZATION_MS+1}),'unavailable');
 for(const target of [undefined,0,-1,'100',NaN,Infinity])assert.equal(directTargetReadiness({...base,target}),'invalid');
 assert.equal(directTargetReadiness({...base,status:'invalid'}),'invalid');
 assert.equal(directTargetReadiness({...base,status:undefined}),'invalid');
 assert.equal(directTargetReadiness({...base,previouslyReady:true}),'invalid');
 assert.equal(directTargetReadiness({...base,nowMs:99999}),'invalid');
 assert.equal(directTargetReadiness({...base,target:60542.28,status:'ready'}),'ready');
});
test('specific price protection is retained without accepting arbitrary diagnostic text',()=>{
 const reason='live_money_best_ask_above_signal_ceiling';assert.equal(liveAnalyticsFailure(Error(reason)),reason);
 for(const s of ['live_money_secret_material',reason+' SECRET',reason+'\nsecret'])assert.equal(liveAnalyticsFailure(Error(s)),'live_evaluation_or_execution_failed');
});

test('only fixed target readiness enums survive analytics normalization',()=>{
 const input={accountId:'test',ownerId:'11111111-1111-4111-8111-111111111111',releaseSha:'a'.repeat(40),observedAtMs:Date.now(),stage:'OBSERVATION' as const,outcome:'PASS' as const,reasonCode:'market_target_initializing'};
 assert.equal(normalizeLiveDecision({...input,facts:{targetReadiness:'waiting'}})?.facts.targetReadiness,'waiting');
 assert.equal(normalizeLiveDecision({...input,facts:{targetReadiness:'arbitrary secret'}})?.facts.targetReadiness,undefined);
});

test('bounded dispatch audit retains exact no-send codes only, never raw exceptions or observation facts',()=>{
 const input={accountId:'audit-test',ownerId:'11111111-1111-4111-8111-111111111111',releaseSha:'a'.repeat(40),
  observedAtMs:Date.now(),stage:'DISPATCH' as const,outcome:'BLOCKED' as const,reasonCode:'production_final_fee_or_quote_changed'};
 for(const code of ['final_ask_above_sealed_limit','fee_comparison_refused','quote_stale_or_invalid','fee_evidence_stale_or_invalid','source_changed','source_stale_or_invalid']){
  const saved=normalizeLiveDecision({...input,facts:{entryRefusalAudit:code}});
  assert.equal(saved?.facts.entryRefusalAudit,code);
  assert.equal(saved?.reason_code,input.reasonCode);
 }
 for(const code of ['private exception text','future_or_wrong_code',42]){
  assert.equal(normalizeLiveDecision({...input,facts:{entryRefusalAudit:code}})?.facts.entryRefusalAudit,undefined);
 }
 assert.equal(normalizeLiveDecision({...input,stage:'OBSERVATION',facts:{entryRefusalAudit:'quote_stale_or_invalid'}})?.facts.entryRefusalAudit,undefined);
});

test('PREPARE price diagnostics are source-linked and reject partial or out-of-range groups',()=>{
 const reasonCode='live_money_best_ask_above_signal_ceiling';
 const input={accountId:'audit-test',ownerId:'11111111-1111-4111-8111-111111111111',
  releaseSha:'a'.repeat(40),observedAtMs:1234,sourceId:'22222222-2222-4222-8222-222222222222',
  stage:'PREPARE' as const,outcome:'BLOCKED' as const,reasonCode};
 const facts={referenceOfferMicros:450000,effectiveCeilingMicros:450000,recheckAskMicros:460000};
 const clean=normalizeLiveDecision({...input,facts:{...facts,privateProviderValue:'drop'}});
 for(const [key,value] of Object.entries(facts))assert.equal(clean?.facts[key],value);
 assert.equal(clean?.facts.privateProviderValue,undefined);
 for(const variant of [{sourceId:undefined},{sourceId:'invalid'},{stage:'DISPATCH' as const},
  {outcome:'ERROR' as const},{reasonCode:'production_other_refusal'}]){
  const row=normalizeLiveDecision({...input,...variant,facts});
  for(const key of Object.keys(facts))assert.equal(row?.facts[key],undefined);
 }
 for(const bad of [{recheckAskMicros:450000},{recheckAskMicros:1_000_000},{effectiveCeilingMicros:450001},
  {referenceOfferMicros:null},{recheckAskMicros:'460000'}]){
  const row=normalizeLiveDecision({...input,facts:{...facts,...bad}});
  for(const key of Object.keys(facts))assert.equal(row?.facts[key],undefined);
 }
});

test('class-level recheck evidence stays scoped to a linked Champion price refusal',()=>{
 const facts={priceClass:'SCOUT',referenceOfferMicros:500000,effectiveCeilingMicros:520000,recheckAskMicros:530000};
 const input={accountId:'test',ownerId:'11111111-1111-4111-8111-111111111111',
  botId:'v13-champion-2-c52-confirm53',releaseSha:'a'.repeat(40),observedAtMs:1001,
  sourceId:'33333333-3333-4333-8333-333333333333',stage:'PREPARE' as const,outcome:'BLOCKED' as const,
  reasonCode:'live_money_best_ask_above_signal_ceiling',facts};
 const row=normalizeLiveDecision(input);
 for(const [k,v] of Object.entries(facts))assert.equal(row?.facts[k],v);
 for(const bad of [{botId:undefined},{sourceId:undefined},{stage:'DISPATCH' as const},{reasonCode:'production_other_refusal'}])
   assert.equal(normalizeLiveDecision({...input,...bad})?.facts.priceClass,undefined);
});
