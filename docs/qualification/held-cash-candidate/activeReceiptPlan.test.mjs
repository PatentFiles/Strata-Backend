import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareActiveInstallation as prepare} from './activeReceiptPlan.mjs';
import {fixture,client,d} from './activeReceiptFixture.mjs';
for(const [key,value] of Object.entries({STRATA_OFFLINE_ORDERS_DISABLED:'true',LIVE_EXECUTION_ENABLED:'false',
 V13_PRODUCTION_EXECUTION_ENABLED:'false',FORWARD_TEST_PRODUCTION_WORKER_ENABLED:'false'}))process.env[key]=value;
const verbs=c=>c.trace.map(([q])=>q);
test('same binding requires rehearsal, matching plan and fresh inspection',async()=>{
 const data=fixture(),p=prepare(data),a=client();
 await assert.rejects(p.install(a,'arbitrary'));
 const r=await p.rehearse(a);
 assert.equal(r.status,'ROLLED_BACK');
 assert.equal(verbs(a).at(-1),'ROLLBACK');
 assert.equal(a.trace.filter(([,args])=>args).length,3);
 assert.equal(verbs(a).filter(q=>q.includes('INSERT INTO private.strata_held_renewal_link_v1')).length,1);
 assert.equal(verbs(a).filter(q=>q.includes('INSERT INTO private.strata_direct_review_custody_v1')).length,0);
 // The approved writer is defined but must never be called by installation.
 const program=verbs(a).join('\n').split('$pinned_body$');
 assert.equal(program.length,3);
 assert.equal(d(program[1]),'40781bd2e5ce040afa8ca2c8ba29ea99e0182977b357db823264201106addeef');
 assert.doesNotMatch(program[0]+program[2],/UPDATE\s+public\.strata_configured_stake\b|(?:SELECT|PERFORM|CALL)\s+private\.strata_held_stake_gate_v1\s*\(/i);
 await assert.rejects(p.install(a,r.plan));
 const b=client();
 await assert.rejects(p.install(b,r.plan+'0'));
 assert.equal(b.trace.length,0);
 assert.equal((await p.install(b,r.plan)).status,'COMMITTED_VERIFY_INDEPENDENTLY');
 assert.deepEqual(b.trace.slice(0,-1),a.trace.slice(0,-1));
 await assert.rejects(p.install(client(),r.plan));
 const c=client();
 assert.equal((await p.inspect(c)).status,'VERIFIED_STOPPED');
 assert.equal(verbs(c).at(-1),'ROLLBACK');
 assert(!verbs(c).some(q=>q.includes('INSERT INTO private.strata_held_renewal_link_v1')));
});
for(const [reason,alter] of Object.entries({
 missing:x=>x.receipts.records.shift(),
 forged:x=>x.receipts.records[1].signature=x.receipts.decisions[1].observed.signature='0'.repeat(128),
 'false current status':x=>x.receipts.records[0].kind='CONFIRMED_STOPPED',
 'no current readback':x=>delete x.receipts.records[2].kind,
 substituted:x=>x.receipts.decisions[1].pin.spki=x.receipts.decisions[0].pin.spki,
 reused:x=>x.receipts.releases[1].issuerDeployment=x.receipts.releases[0].issuerDeployment,
 active:x=>x.receipts.activeReadback.execution='ENABLED',
 expired:x=>{const r=x.receipts;r.records[2].until=r.decisions[2].pin.until=new Date(Date.now()-10000).toISOString()},
 'different account':x=>x.snapshot.account='strata-account-'+'c'.repeat(24),
 'wrong tree':x=>x.releases.issuer.tree='b'.repeat(40),
 'dirty build':x=>x.releases.issuer.dirty=true,
 'different issuer':x=>x.releases.issuer.source='d'.repeat(64),
 'unknown orders':x=>delete x.releases.backend.ordersDisabled,
 'missing snapshot':x=>delete x.snapshot.lease_fence
}))test('reject '+reason,()=>{const x=fixture();alter(x);assert.throws(()=>prepare(x))});
test('no unverified session',async()=>{
 const p=prepare(fixture());
 for(const mutate of [c=>c.host='localhost',c=>c.ssl.rejectUnauthorized=false,
  c=>c.connection.stream.authorized=false,c=>c.connection.stream.servername='different',
  c=>c.user='runtime',c=>c.port=6543,c=>c.getTransactionStatus=()=>'T']){
  const a=client();mutate(a);await assert.rejects(p.rehearse(a));assert.equal(a.trace.length,0);
 }
});
for(const failure of [1,2,3,'authority','tls','pid','wrong plan','no status','none','unfinished'])test('rollback on '+failure,async()=>{
 const p=prepare(fixture()),a=client(failure);
 await assert.rejects(p.rehearse(a));
 assert.equal(verbs(a).at(-1),'ROLLBACK');
 assert(!verbs(a).includes('COMMIT'));
});
test('explicit orders-off environment required',async()=>{
 const p=prepare(fixture()),a=client();
 delete process.env.STRATA_OFFLINE_ORDERS_DISABLED;
 try{await assert.rejects(p.rehearse(a));assert.equal(a.trace.length,0)}
 finally{process.env.STRATA_OFFLINE_ORDERS_DISABLED='true'}
});
test('uncertain commit is inspection-only',async()=>{
 const p=prepare(fixture()),{plan}=await p.rehearse(client()),a=client('disconnect');
 await assert.rejects(p.install(a,plan),/inspect_only_do_not_repeat/);
 assert.equal(verbs(a).at(-1),'COMMIT');
 await assert.rejects(p.install(client(),plan));
 await assert.rejects(p.rehearse(client()));
 assert.equal((await p.inspect(client())).execution,'NONE');
});
