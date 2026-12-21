import {execFileSync as run} from 'node:child_process';
import {readFileSync as read} from 'node:fs';
import {strict as assert} from 'node:assert';
const git=(...args)=>run('git',['-C','source',...args],{encoding:'utf8'}).trim();
const file=(path)=>read(new URL(path,import.meta.url));
const pins=JSON.parse(file('pins.json'));
const p=pins.identity;
const mode=process.argv[2];
assert.ok(['parents','tree','built'].includes(mode));
assert.equal(pins.executionAuthority,'NONE');
assert.equal(pins.componentTestsOnly,true);
assert.equal(pins.reviewRef,'refs/pull/586/head');
assert.equal(pins.repository,'https://github.com/PatentFiles/Strata-Backend.git');
assert.equal(p.candidate.head,'2c7929fc256515415dd68e06ffc694a7b1e2a764');
assert.equal(p.candidate.tree,'f46e336e09aca5835bd961e2cb3dfe82ac34e2d8');
assert.equal(git('rev-parse',p.published.head+'^1^2'),p.reader.head);
for (const [name,ref] of [['upstream','tested-main'],['retries','585'],['candidate','candidate']])
  assert.equal(git('rev-parse','refs/remotes/check/'+ref),p[name].head);
for(const [key,a] of Object.entries(p)){
  assert.match(a.head,/^[a-f0-9]{40}$/);
  assert.equal(git('show','-s','--format=%H %T %P',a.head),[a.head,a.tree,...a.parents].join(' '));
}
assert.deepEqual(p.predeploy.parents,[p.base.head,p.retries.head]);
assert.deepEqual(p.budget.parents,[p.predeploy.head]);
assert.deepEqual(p.join.parents,[p.budget.head,p.reader.head]);
assert.deepEqual(p.published.parents,[p.join.head]);
assert.deepEqual(p.prior.parents,[p.published.head]);
assert.equal(git('diff','--name-only',p.published.head,p.prior.head),'artifacts/api-server/scripts/runtime-role-matrix.test.mjs');
assert.equal(p.upstream.head,'d19655a467b23713392d30fef3670eaa1cc70a8f');
assert.equal(p.upstream.parents[0],p.base.head);
assert.deepEqual(p.refresh.parents,[p.prior.head,p.upstream.head]);
assert.deepEqual(p.candidate.parents,[p.refresh.head]);
assert.equal(git('diff','--name-only',p.prior.head,p.refresh.head),git('diff','--name-only',p.base.head,p.upstream.head));
assert.equal(git('diff','--name-only',p.refresh.head,p.candidate.head),[
 'contracts.ts','hardening.test-support.ts','manifest.json','native.test-support.ts','native.ts','signedTransport.ts'
].map(n=>'artifacts/api-server/src/lib/warren-execution/v3/'+n).join('\n'));
assert.equal(git('status','--porcelain','--untracked-files=all'),'');
if(mode!=='parents')assert.equal(git('rev-parse','HEAD'),p.candidate.head);
if(mode==='built')for(const [component,digest] of Object.entries(pins.digests)){
  const manifest=JSON.parse(read('source/artifacts/api-server/dist/'+component+'-manifest.json'));
  const m=manifest.build??manifest;
  assert.equal(m.dirty,false);
  assert.equal(m.provenance,'git-at-build');
  assert.equal(m.revision,p.candidate.head);
  assert.equal(m.tree,p.candidate.tree);
  assert.equal(m.sourceSha256,digest);
  assert.equal(m.executionAuthority,'NONE');
}
console.log(JSON.stringify({mode,checked:Object.keys(p).length,expected:p.candidate.head,tree:p.candidate.tree}));
