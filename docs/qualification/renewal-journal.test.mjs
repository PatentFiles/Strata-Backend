// Disposable local references only. No real account, operator or network.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync,realpathSync,chmodSync,writeFileSync,symlinkSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {openRenewalJournal} from './renewal-journal.review.ts';

function fixture(t){
 const dir=realpathSync(mkdtempSync(tmpdir()+'/renewal-test-'));
 t.after(()=>rmSync(dir,{force:true,recursive:true}));
 const a={digest:'1'.repeat(64),operatorPid:174};
 return {dir,a,r:{...a,nonce:randomUUID()}};
}
test('create once, persist before consume and recover for independent readback',async t=>{
 const {dir,a,r}=fixture(t),j=openRenewalJournal(dir);
 assert.equal(await j.record(r),false);
 assert.equal(await j.reserve(a),true);
 assert.equal(await j.reserve(a),false);
 assert.equal(await j.record({...r,operatorPid:176}),false);
 assert.equal(await j.record(r),true);
 assert.equal(await j.record({...r,nonce:randomUUID()}),false);
 assert.deepEqual(openRenewalJournal(dir).recover(a.digest),r);
 assert.throws(()=>j.recover('../'+a.digest));
 writeFileSync(dir+'/'+a.digest+'.challenge','{');
 assert.throws(()=>j.recover(a.digest));
 assert.equal(await j.record(r),false);
});
test('refuse public directories, symlink targets and directory mode changes',async t=>{
 const {dir,a,r}=fixture(t);
 chmodSync(dir,0o755);assert.throws(()=>openRenewalJournal(dir));
 chmodSync(dir,0o700);const j=openRenewalJournal(dir);
 assert.equal(await j.reserve(a),true);
 writeFileSync(dir+'/target','preserve');symlinkSync(dir+'/target',dir+'/'+a.digest+'.challenge');
 assert.equal(await j.record(r),false);assert.throws(()=>j.recover(a.digest));
 assert.equal(readFileSync(dir+'/target','utf8'),'preserve');
 chmodSync(dir,0o750);assert.equal(await j.reserve({...a,digest:'3'.repeat(64)}),false);
});
