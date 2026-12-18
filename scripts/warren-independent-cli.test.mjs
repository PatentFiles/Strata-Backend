import test from 'node:test';import assert from 'node:assert/strict';import {mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs';import {tmpdir} from 'node:os';import {resolve,join} from 'node:path';import {spawnSync} from 'node:child_process';
const root=resolve(import.meta.dirname,'..'),runner=join(root,'research/warren-value-v3/run.mjs');
const invoke=(...args)=>{const r=spawnSync(process.execPath,[runner,...args],{cwd:root,encoding:'utf8',timeout:60000});if(r.error)throw r.error;return r;};
test('independent CLI demo, exact replay, read-only status and overwrite/tamper denial work end to end',()=>{
 const d=mkdtempSync(join(tmpdir(),'wv3-cli-e2e-'));try{
  const out=join(d,'demo.json'),journal=join(d,'journal.json'),replay=join(d,'replayed.json');
  const demo=invoke('demo',out);assert.equal(demo.status,0,demo.stderr);const report=JSON.parse(readFileSync(out,'utf8'));
  assert.equal(report.dataKind,'SYNTHETIC_TEST');assert.equal(report.ordersSubmitted,0);assert.equal(report.financialWrites,0);assert.equal(report.status.liveActivationReady,false);
  assert.equal(report.lifecycle.state.phase,'FLAT');assert.equal(report.lifecycle.previewSubmissions,1);assert.equal(report.lifecycle.previewCancellations,1);
  assert.equal(report.decision.action,'PASS');assert.equal(report.profitabilityEstablished,false);assert.match(report.provenance.sourceCommit,/^[a-f0-9]{40}$/);
  const before=readFileSync(out);const second=invoke('demo',out);assert.notEqual(second.status,0);assert.deepEqual(readFileSync(out),before,'old evidence cannot be overwritten');
  writeFileSync(journal,JSON.stringify(report.journal));const replayRun=invoke('replay',journal,replay);assert.equal(replayRun.status,0,replayRun.stderr);
  const replayed=JSON.parse(readFileSync(replay,'utf8'));assert.equal(replayed.stateDigest,report.lifecycle.stateDigest);assert.equal(replayed.providerAuthenticityVerified,false);
  const changed=structuredClone(report.journal);changed.entries[1].event.clientOrderId='wv3-22222222-2222-4222-8222-222222222222';
  writeFileSync(journal,JSON.stringify(changed));const bad=invoke('replay',journal,join(d,'bad.json'));assert.notEqual(bad.status,0);assert.match(bad.stderr,/wv3_journal_hash_sequence_invalid/);
  const statusRun=invoke('inspect');assert.equal(statusRun.status,0,statusRun.stderr);const status=JSON.parse(statusRun.stdout);assert.equal(status.executionAuthority,'NONE');assert.equal(status.selectedForLiveTrading,false);
 }finally{rmSync(d,{recursive:true,force:true});}
});
