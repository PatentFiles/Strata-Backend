import assert from 'node:assert/strict';
import test from 'node:test';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {reconcileTelemetryWindow} from './owner-coverage-replay.mjs';

const uuid=i=>'00000000-1111-4222-8333-'+String(i).padStart(12,'0');
const scope={ownerId:uuid(90),accountId:'replay-a',releaseSha:'a'.repeat(40),fromMs:1200,throughMs:2400};
const base={ownerId:scope.ownerId,accountId:scope.accountId,releaseSha:scope.releaseSha};
const q={...base,id:uuid(1),atMs:1400,signal:'SCOUT',direction:'DOWN',market:'KXBTC15M-FIXTURE'};
const i={...base,id:uuid(2),atMs:1401,sourceId:q.id,market:q.market,kind:'ENTRY'};
const obs={...base,id:uuid(3),atMs:1400,sourceId:q.id,stage:'OBSERVATION'};
const dispatch={...base,id:uuid(4),atMs:1401,sourceId:q.id,stage:'DISPATCH'};
const replay=(rows={})=>reconcileTelemetryWindow(scope,{qualifications:[q],intents:[i],advisory:[],...rows});

test('real child death loses RAM-only telemetry, but stable fixture rows still reconcile',async()=>{
  // Parent-owned fixtures model DB rows already committed before child death.
  // The child's advisory object is never emitted, serialized, or reconstructed.
  const code='const evidence='+JSON.stringify(obs)+'; setInterval(()=>void evidence,50); process.send("volatile_enqueued");';
  const child=spawn(process.execPath,['-e',code],{stdio:['ignore','ignore','ignore','ipc']});
  const exited=once(child,'exit');
  try {
    const reason=await Promise.race([once(child,'message').then(([msg])=>msg),exited.then(()=>null)]);
    assert.equal(reason,'volatile_enqueued');
    assert.equal(child.kill('SIGKILL'),true);
    assert.deepEqual(await exited,[null,'SIGKILL']);
  } finally { if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');}
  const out=replay();
  assert.deepEqual(out.qualifications,[{
    sourceId:q.id,atMs:q.atMs,market:q.market,direction:q.direction,signal:q.signal,durableIntentId:i.id,
    existingAdvisoryIds:[],observationEvidence:'DURABLE_SOURCE_ONLY',dispatchAdvisoryLinked:false,
  }]);
  assert.equal(out.materializedAdvisoryRows,0);
  assert.equal(out.windowCoverage,'INCOMPLETE_FOR_UNEVIDENCED_ACTIVITY');
  assert.equal(JSON.stringify(out).includes(obs.id),false);
});
test('a committed observation and dispatch marker retain their original IDs',()=>{
  const out=replay({advisory:[dispatch,obs,obs]});
  const row=out.qualifications[0];
  assert.equal(row.observationEvidence,'EXISTING_ADVISORY_LINKED');
  assert.equal(row.dispatchAdvisoryLinked,true);
  assert.deepEqual(row.existingAdvisoryIds,[obs.id,dispatch.id]);
  assert.equal(row.durableIntentId,i.id);
  assert.equal(Object.hasOwn(row,'fill'),false);
  assert.deepEqual(out,replay({advisory:[obs,dispatch]}));
});
test('an existing dispatch advisory or durable intent is not a missing observation',()=>{
  const row=replay({advisory:[dispatch]}).qualifications[0];
  assert.equal(row.dispatchAdvisoryLinked,true);
  assert.equal(row.observationEvidence,'DURABLE_SOURCE_ONLY');
});
test('never join another owner/account, release, or a non-entry intent',()=>{
  const out=replay({
    qualifications:[q,{...q,ownerId:uuid(91),id:uuid(99)}],
    intents:[{...i,ownerId:uuid(91)},{...i,accountId:'replay-b'},{...i,releaseSha:'b'.repeat(40)},{...i,kind:'EXIT'}],
    advisory:[{...obs,ownerId:uuid(91)},{...obs,accountId:'replay-b'},{...obs,releaseSha:'b'.repeat(40)}],
  });
  assert.equal(out.qualifications.length,1);
  assert.equal(out.qualifications[0].durableIntentId,null);
  assert.deepEqual(out.qualifications[0].existingAdvisoryIds,[]);
});
test('duplicate inconsistent UUIDs fail closed and same event repeat is harmless',()=>{
  assert.deepEqual(replay({qualifications:[q,q],intents:[i,i]}),replay());
  assert.throws(()=>replay({qualifications:[q,{...q,signal:'CONFIRM'}]}),/conflicting_evidence_uuid/);
  assert.throws(()=>replay({advisory:[obs,{...obs,stage:'PREPARE'}]}),/conflicting_evidence_uuid/);
});
test('invalid linkage cannot be inferred by same market or timestamp',()=>{
  assert.equal(replay({intents:[{...i,sourceId:uuid(8)}]}).qualifications[0].durableIntentId,null);
  assert.throws(()=>replay({intents:[{...i,market:'KXBTC15M-OTHER'}]}),/durable_intent_source_mismatch/);
  assert.throws(()=>replay({intents:[{...i,atMs:1300}]}),/durable_intent_source_mismatch/);
  assert.throws(()=>replay({intents:[i,{...i,id:uuid(9)}]}),/multiple_entry_intents_for_source/);
});
test('a surviving advisory row without durable qualification does not prove a lost signal',()=>{
  const out=replay({qualifications:[],advisory:[obs]});
  assert.deepEqual(out.qualifications,[]);
  assert.equal(out.windowCoverage,'INCOMPLETE_FOR_UNEVIDENCED_ACTIVITY');
});
test('half-open bounded window and result with no evidence stay incomplete',()=>{
  const out=replay({qualifications:[{...q,atMs:scope.throughMs},{...q,atMs:scope.fromMs-1}]});
  assert.deepEqual(out.qualifications,[]);
  assert.equal(out.windowCoverage,'INCOMPLETE_FOR_UNEVIDENCED_ACTIVITY');
  assert.throws(()=>reconcileTelemetryWindow({...scope,accountId:undefined},{qualifications:[],intents:[],advisory:[]}),/invalid_replay_scope/);
  assert.throws(()=>reconcileTelemetryWindow({...scope,throughMs:3_601_201},{qualifications:[],intents:[],advisory:[]}),/invalid_replay_scope/);
  assert.throws(()=>replay({qualifications:Array(4097).fill(q)}),/replay_input_exceeds_bound/);
});
