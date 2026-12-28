// The original classifier, paired observer, queued local admission, and opposite
// planner share no submitter. No ACK, fill, result, secret, or service is used.
import assert from 'node:assert/strict';
import test from 'node:test';
import {FinalPublicMetadataPhases} from '../../artifacts/api-server/src/lib/strata/finalPublicMetadataPhases';
import {randomUUID} from 'node:crypto';
import {normalizeLinkedLiveDecision} from '../../artifacts/api-server/src/lib/v13-production/liveDecisionAnalytics';
import {V13_CHAMPION_PARAMETER_SET} from '../../lib/v13-strategy/src/index';
import {observePairedAdmission} from '../../artifacts/api-server/src/lib/v13-production/pairedBookCapture';
import {observationJoin} from '../../artifacts/api-server/src/lib/v13-production/oppositeObservation';
import {beginExecutionStage,timedFinalFetch} from '../../artifacts/api-server/src/lib/v13-production/stageTiming';
import {switchBeforeSubmission,switchedDecisions} from './afterGate';

const ticker='KXBTC15M-26JAN011230-30',t0=1800000000000;
const scope={accountId:'paper-acct',ownerId:randomUUID(),releaseSha:'a'.repeat(40),
  policyHash:'b'.repeat(64),evaluationId:randomUUID(),intentId:randomUUID()};
const seed=[ticker,t0,1010,1000,-2,3,5200,4900,'SCOUT','UP','YES',5200,
   t0+110,5200,3700,5000,3700,5200,37,2000,2000,'DIRECT_CENTICENT_FRAGMENTS_V1',true,
   'standard-quadratic-0.07-v1',114,180,161,t0+600000,t0+60,5000,5000];
function setup(t){
 const previous=process.env.STRATA_PASSIVE_PAIRED_BOOKS;
 t.after(()=>{if(previous===undefined)delete process.env.STRATA_PASSIVE_PAIRED_BOOKS;
  else process.env.STRATA_PASSIVE_PAIRED_BOOKS=previous;});
 process.env.STRATA_PASSIVE_PAIRED_BOOKS='true';
 t.mock.method(Date,'now',()=>t0+290);
}

async function capture(o={}){
 Date.now.mock.mockImplementation(()=>t0+290);
 const origin={ownerId:scope.ownerId,accountId:scope.accountId,botId:V13_CHAMPION_PARAMETER_SET.id,
  releaseSha:scope.releaseSha,sourceId:scope.evaluationId};
 const record={...origin,policyHash:scope.policyHash,market:ticker,direction:o.down?'DOWN':'UP',
   stage:'OBSERVATION',observedAtMs:t0,outcome:'QUALIFIED',reasonCode:'qualifying_live_trigger'};
 const source={evaluationId:scope.evaluationId,marketTicker:ticker,evaluatedAtMs:t0};
 const value={fee:{cashRisk:{side:o.down?'NO':'YES',marketTicker:ticker}},observedAtMs:t0+160,
   bestBidDollars:'0.5000',bestAskDollars:'0.5200',
   bids:[{priceDollars:'0.5000',availableContracts:'37.00'}],
   asks:[{priceDollars:'0.5200',availableContracts:'37.00'}]};
 const phase=new FinalPublicMetadataPhases({},()=>({...scope,...o.read}),()=>false);
 const read=()=>phase.finalMarket({source,intentId:scope.intentId,policyHash:scope.policyHash,
  invocation:Symbol()},async()=>value);
 normalizeLinkedLiveDecision(record);assert.equal(await read(),value);
 if(o.duplicateRead)await read();
 const e={accountId:scope.accountId,releaseCommitSha:scope.releaseSha,evaluationId:scope.evaluationId,
   intentId:scope.intentId,mode:'LIVE',stage:'wire_source_admission',outcome:'eligible',
   sourceAgeMs:300,finalBookAgeMs:140,finalAskMicros:520000,pinnedLimitMicros:520000,...o.event};
 const outer={...e,sourceAgeMs:290,finalBookAgeMs:130,outcome:'eligible',...o.outer};
 const mid={...e,stage:'final_fee_and_authorization',outcome:'completed',evaluationId:null,...o.middle};
 const advance=()=>Date.now.mock.mockImplementation(()=>t0+300);
 if(o.queued){
  const observed=[];
  const log=item=>{observed.push(item);throw Error('fixture_observer');};
  const wire=clock=>beginExecutionStage(log,'wire_source_admission',clock)(clock.outcome,clock);
  // Only the timing wrapper is real. An inert in-process sentinel replaces
  // HTTP. Check for a decision before the sentinel has returned any value.
  let resolve;
  const sentinel=new Promise(done=>{resolve=done;});
  const timing=timedFinalFetch(next=>label=>{wire(outer);return next(label);},label=>{
    assert.equal(label,'offline-fixture');advance();wire(e);return sentinel;
  },log,{accountId:e.accountId,mode:e.mode,intentId:e.intentId});
  const pending=timing('offline-fixture');
  assert.equal(observed.length,0);
  await Promise.resolve();
  assert.deepEqual(observed.map(m=>m.stage),['wire_source_admission','final_fee_and_authorization','wire_source_admission']);
  assert.ok(observed.every(m=>Object.isFrozen(m)));
  const result=finish();
  resolve({status:204});await pending;
  return result;
 }
 if(!o.absent)observePairedAdmission(outer);
 if(o.duplicateOuter)observePairedAdmission(outer);
 if(!o.missingMiddle)observePairedAdmission(mid);
 if(o.duplicateMiddle)observePairedAdmission(mid);
 advance();
 if(!o.absent&&!o.missingInner)observePairedAdmission(e);
 if(o.duplicate)observePairedAdmission(e);
 return finish();
 function finish(){return normalizeLinkedLiveDecision({...origin,observedAtMs:t0+300,stage:'DISPATCH',
  outcome:'QUALIFIED',reasonCode:'direct_entry_observed_dispatch_returned',policyHash:o.policy}).facts.pairedBooksV1;}
}

function run(pair,changes={},values=seed,expectedJoin=observationJoin(scope)){
 const check={ticker,evaluatedMs:t0,gate:'ORIGINAL_PASS',admissionMs:t0+300,originalAsk:5200,
    final:pair.final,observation:pair.comparison,...changes};
 return switchBeforeSubmission([{values,expectedJoin}],[check])[0];
}
test('frozen admission → paper opposite on both sides without any response information',async t=>{
 setup(t);
 // Isolated process metadata only. This fixture is never a hosting attestation.
 const saved=process.env.RAILWAY_GIT_COMMIT_SHA;
 t.after(()=>{if(saved===undefined)delete process.env.RAILWAY_GIT_COMMIT_SHA;
   else process.env.RAILWAY_GIT_COMMIT_SHA=saved;});
 process.env.RAILWAY_GIT_COMMIT_SHA=scope.releaseSha;
 const pair=await capture({queued:true});
 assert.equal(pair.comparison.admissionMs,t0+300);
 assert.equal(pair.comparison.side,'NO');
 assert.equal(pair.comparison.executionAuthority,'NONE');
 assert.equal(pair.final.status,'OBSERVED');
 assert.equal(run(pair).selectedSide,'NO');
 assert.equal((await capture({queued:true,event:{outcome:'rejected'}})).comparison,undefined);
 assert.equal(run(pair).executionAuthority,'NONE');
 assert.equal(run(pair).reason,'paper_depth_only');
 for(const token of Object.values(scope))assert.equal(JSON.stringify(pair).includes(token),false);
 const down=[...seed];down.splice(2,10,990,1000,2,-3,4900,5200,'SCOUT','DOWN','NO',5200);
 const other=await capture({down:true,queued:true});
 assert.equal(other.comparison.side,'YES');
 assert.equal(run(other,{},down).selectedSide,'YES');
});
test('observer remains queued and cannot grant paper eligibility with unavailable runtime identity',async t=>{
 setup(t);
 const pair=await capture({queued:true});
 assert.equal(pair.comparison,undefined);
});
test('price and time agreement cannot substitute for the same source and same retained ladder',async t=>{
 setup(t);
 const pair=await capture();
 for(const field of Object.keys(scope)){
   const alt=field==='releaseSha'?'c'.repeat(40):field==='policyHash'?'d'.repeat(64):'other';
   assert.throws(()=>run(pair,{},seed,observationJoin({...scope,[field]:alt})),/mismatched_frame/);
 }
 const reordered=Object.fromEntries(Object.entries(pair.final).reverse());
 assert.equal(run(pair,{final:reordered}).selectedSide,'NO');
 assert.throws(()=>run(pair,{final:{...pair.final,yesBids:[[5000,4000]]}}),/mismatched_frame/);
 assert.throws(()=>run(pair,{admissionMs:t0+301}),/mismatched_frame/);
 assert.throws(()=>run(pair,{observation:{...pair.comparison,side:'YES'}}),/mismatched_frame/);
 assert.throws(()=>run(pair,{},seed,null),/invalid_join/);
 assert.throws(()=>run(pair,{observation:undefined}),/unbound_frame/);
 const loose={ticker,evaluatedMs:t0,gate:'ORIGINAL_PASS',admissionMs:t0+300,originalAsk:5200,final:pair.final};
 assert.throws(()=>switchBeforeSubmission([seed],[loose]),/unbound_frame/);
 assert.throws(()=>switchedDecisions([seed],[{...loose,gate:'POST_ATTEMPT'}]),/unbound_frame/);
});
test('refused, missing, stale, wrong scope, contradictory and duplicate events cannot produce a comparison',async t=>{
 setup(t);
 for(const event of [{stage:'http_ack'},{mode:'SIMULATION'},{outcome:'rejected'},{intentId:'other'},
  {accountId:'other'},{releaseCommitSha:'c'.repeat(40)},{evaluationId:'other'},
  {sourceAgeMs:301},{sourceAgeMs:3001},{finalBookAgeMs:141},{finalAskMicros:510000},
  {pinnedLimitMicros:510000},{pinnedLimitMicros:520001}]){
    assert.equal((await capture({event})).comparison,undefined);
 }
 for(const o of [{missingInner:true},{missingMiddle:true},{duplicateOuter:true},
  {duplicateMiddle:true},{outer:{outcome:'rejected'}},{middle:{outcome:'rejected'}},
  {middle:{intentId:'other'}},{outer:{pinnedLimitMicros:530000}},{absent:true},{duplicate:true},{duplicateRead:true},{read:{ownerId:'other'}},
  {read:{releaseSha:'c'.repeat(40)}},{read:{accountId:'other'}},{read:{policyHash:'d'.repeat(64)}},
  {policy:'e'.repeat(64)}])assert.equal((await capture(o)).comparison,undefined);
 process.env.STRATA_PASSIVE_PAIRED_BOOKS='false';
 assert.equal(await capture(),undefined);
});
