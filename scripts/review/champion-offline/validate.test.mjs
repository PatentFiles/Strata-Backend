// Synthetic parser tests only. No database, captured logs, app checkout or remote.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {publicRelease,context,validateManifest,checkSource} from './source.mjs';
import {args,parse,previousOff,verifyAges,order,validateSet} from './receipt.mjs';

const reference=JSON.parse(readFileSync(new URL('./reference.json',import.meta.url)));
const sample={commit:'synthetic-only-not-a-commit',tree:'synthetic-only-not-a-tree'};
const marker=JSON.stringify({fixtureRelease:sample.commit,tree:sample.tree,
  components:['build','direct-owner-private','private-reader'],executionAuthority:'NONE'});
const mock=(k,n)=>{
  const lines=[marker,'unit case '+k];
  if(k==='off') lines.push('same inert receipt reaches locked FINAL once with no adapter and no remaining reserve');
  else if(k==='recross') lines.push(
    ...[1500,2001,2503].map(c=>'same committed amount '+c+' through PREPARE and FINAL'),
    ...[2001,2503].map(c=>'same inert receipt across owner, claim and worker '+c),
    ...['2001 SCOUT','2503 SCOUT','1739 CONFIRM','503 SCOUT'].map(c=>'shared planner, native claim and worker final check '+c),
    'change between review and claim rolls back START and leaves lease released',
    'expiry during a held READY lock cannot leave a review receipt',
    'FLEX_RECROSS_SYNTHETIC_ONLY orders=0 executionAuthority=NONE');
  else{
    lines.push('RCLK initial 1','RCLK replacement 4','RCLK confirm 20',
      'one scoped receipt survives concurrency or lost COMMIT response without a manual seed',
      'the second write failing rolls the independent review back atomically');
    if(k==='expired-2001')lines.push('RCLK expired 5001',
      'elapsed five-second proof cannot be reused even if custody and the prepared request still exist');
    else if(k!=='lost-2503')lines.push('RCLK beforestart 150','RCLK afterstart 200',
      k==='limited-2001'?'original ten dollar daily loss limit still rejects a larger configured stake':
      'the same saved cents, revision and holder pin reach real simulation PREPARE and locked FINAL');
    lines.push('OWNER_CHAIN_SYNTHETIC_ONLY orders=0 executionAuthority=NONE');
  }
  lines.push('ℹ tests '+n,'ℹ pass '+n,'ℹ fail 0','ℹ cancelled 0','ℹ skipped 0','ℹ todo 0','server stopped');
  return lines.join('\n')+'\n';
};
const samples=order.map((k,i)=>mock(k,[10,107,13,13,8,7,9][i]));
const parseSample=(k,s)=>parse(k,{status:0,stdout:s},sample);
test('pinned reference is internally linked and cannot be used as public approval',()=>{
  let p=reference.base;
  for(const [commit,tree,parent,hash] of reference.stages){
    assert.equal(parent,p);
    for(const oid of [commit,tree])assert.match(oid,/^[a-f0-9]{40}$/);
    assert.match(hash,/^[a-f0-9]{64}$/);
    p=commit;
  }
  assert.equal(p,'1ea5d0693e5f70b7efbba45c88cead5dc2e3640c');
  assert.throws(()=>publicRelease(),/missing_reviewed_public_binding/);
  for(const k of ['acquired','built'])assert.throws(()=>checkSource(null,reference,k),/missing_reviewed_public_binding/);
});
for(const [label,e] of Object.entries({
  missing:{},attempt2:{GITHUB_RUN_ATTEMPT:'2'},unsigned:{GITHUB_RUN_ATTEMPT:'1',GITHUB_REF_PROTECTED:'false'},
  wrongRef:{GITHUB_RUN_ATTEMPT:'1',GITHUB_REF_PROTECTED:'true',GITHUB_REF:'refs/pull/600/head'}
}))test('reject host context '+label,()=>assert.throws(()=>context(e),/wrong_host_context/));
for(const k of ['build','direct-owner-private','private-reader'])test('reject mismatched manifest fields '+k,()=>{
  const expected=reference.manifests[k];
  const [revision,tree]=reference.stages.at(-1);
  const values={executionAuthority:'NONE',provenance:'git-at-build',dirty:false,revision,tree,sourceSha256:expected.source};
  for(const diff of [{executionAuthority:'invalid'},{dirty:true},{dirty:null},{revision:sample.commit},{tree:sample.tree},
      {sourceSha256:'0'.repeat(64)},{provenance:'invalid'}])
    assert.throws(()=>validateManifest({...values,...diff},expected,expected.artifact,revision,tree),/unbound_build/);
  assert.throws(()=>validateManifest(values,expected,'f'.repeat(64),revision,tree),/unbound_build/);
});
test('seven fixed argument vectors only',()=>{
  assert.deepEqual(order,['off','recross','2001','2503','expired-2001','lost-2503','limited-2001']);
  for(const k of order){
    const [runner,file,...extra]=args(k);
    assert.equal(runner,'scripts/run-v13-disposable-postgres.mjs');
    assert.equal(file,'src/lib/strata/'+(k==='recross'?'flexRecrossShadow':'flexShadow')+'.postgres.test.ts');
    assert.deepEqual(extra,k==='recross'||k==='off'?[]:['--owner-chain-'+k]);
  }
  assert.throws(()=>args('2002'),/unknown_scenario/);
});
test('synthetic sequence shape, order and output uniqueness',()=>{
  const rows=samples.map((s,i)=>parseSample(order[i],s));
  validateSet(rows);
  assert.throws(()=>validateSet(rows.slice(1)));
  assert.throws(()=>validateSet([...rows].reverse()));
  assert.throws(()=>validateSet(rows.map(r=>({...r,stdoutSHA256:rows[0].stdoutSHA256}))));
});
test('foreign identity and duplicated, skipped, incomplete or altered output refuse',()=>{
  const log=samples[0];
  assert.equal(previousOff(log,sample).tests,10);
  assert.throws(()=>previousOff(log,{...sample,tree:'other'}));
  for(const s of [log+log,log.replace('server stopped',''),log.replace('ℹ skipped 0','ℹ skipped 1'),
    log.replace('ℹ pass 10','ℹ pass 9'),log.replace('executionAuthority','other'),log+'extra']){
    assert.notEqual(s,log);assert.throws(()=>previousOff(s,sample));
  }
});
test('no transport, exact terminal recross cases and mode-specific evidence are mandatory',()=>{
  assert.throws(()=>parseSample('recross',samples[1].replace('503 SCOUT','503 CONFIRM')));
  assert.throws(()=>parseSample('recross',samples[1].replace('orders=0','orders=1')));
  assert.throws(()=>parseSample('2001',samples[2].replace('locked FINAL','other')));
  assert.throws(()=>parseSample('lost-2503',samples[5].replace('server stopped','RCLK beforestart 200\nserver stopped')));
  assert.throws(()=>parseSample('limited-2001',samples[6].replace('daily loss','other')));
});
test('child timeout and nonzero status refuse',()=>{
  for(const k of order)for(const r of [{status:1},{status:null,signal:'SIGKILL'},{status:0,error:Error()}])
    assert.throws(()=>parse(k,r,sample),/case_failed/);
});
test('original age limit is enforced for late proof and lost response paths',()=>{
  // Pure boundary checks only, never written as fixture receipts.
  const clk=['RCLK initial 1','RCLK replacement 3','RCLK confirm 4'];
  assert.deepEqual(verifyAges('lost-2503',clk),{initial:1,replacement:3,confirm:4});
  assert.throws(()=>verifyAges('lost-2503',[...clk,'RCLK beforestart 5']));
  assert.equal(verifyAges('expired-2001',[...clk,'RCLK expired 5000']).expired,5000);
  assert.throws(()=>verifyAges('expired-2001',[...clk,'RCLK expired 4999']));
  for(const k of ['2001','2503','limited-2001']){
    assert.equal(verifyAges(k,[...clk,'RCLK beforestart 4999','RCLK afterstart 5002']).beforestart,4999);
    for(const v of ['5000','5001','-1','50.2'])assert.throws(()=>verifyAges(k,[...clk,'RCLK beforestart '+v,'RCLK afterstart 5050']));
    assert.throws(()=>verifyAges(k,[...clk,'RCLK beforestart 50','RCLK afterstart 49']));
  }
});
