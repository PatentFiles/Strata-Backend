import {test} from 'node:test';
import {spawnSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,copyFileSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
const dir=mkdtempSync(join(tmpdir(),'pin-check-'));
for(const file of ['verify-pins.mjs'])copyFileSync(new URL(file,import.meta.url),join(dir,file));
const original=JSON.parse(readFileSync(new URL('pins.json',import.meta.url)));
const check=p=>{
  writeFileSync(join(dir,'pins.json'),JSON.stringify(p));
  return spawnSync(process.execPath,[join(dir,'verify-pins.mjs'),'built'],{stdio:'pipe'}).status;
};
test('clean manifests pass and all fifteen independent binding changes fail',()=>{
 try{
  assert.equal(check(original),0);
  for(const alter of [
   p=>p.identity.candidate.head=p.identity.reader.head,
   p=>p.identity.candidate.tree=p.identity.reader.tree,
   p=>p.identity.join.parents.reverse(),
   p=>p.identity.refresh.parents.reverse(),
   p=>p.identity.upstream.head=p.identity.base.head,
   p=>p.identity.candidate.parents=[p.identity.prior.head],
   p=>p.identity.prior.head=p.identity.published.head,
   p=>p.identity.published.head=p.identity.join.head,
   p=>p.reviewRef='refs/heads/main',
   p=>p.repository='https://example.invalid/not-an-origin',
   p=>p.identity.reader.head=p.identity.base.head,
   p=>p.executionAuthority='OTHER',
   ...Object.keys(original.digests).map(k=>p=>p.digests[k]='0'.repeat(64))
  ]){
    const changed=structuredClone(original);
    alter(changed);assert.equal(check(changed),1);
  }
 }finally{rmSync(dir,{recursive:true,force:true})}
});
