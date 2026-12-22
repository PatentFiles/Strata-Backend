// Pure source compatibility test. No SQL engine, user data, service, clock, or network.
// Reads the exact reviewed predicates. The tiny interpreter ONLY evaluates the
// proposed field comparisons on synthetic scalar witnesses. It is not a SQL parser.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import test from 'node:test';
const read=(file)=>readFileSync(new URL(file,import.meta.url),'utf8');
const hash=(s)=>createHash('sha256').update(s).digest('hex');
const body=read('issue-gate-body.sql'), delta=read('issue-chain.review.sql.inc');
const src='../../../artifacts/api-server/src/';
const conn=read(src+'direct-review/flexOwnerConnection.ts');
const fixture=read(src+'lib/strata/flexShadow.postgres.test.ts');
const digest='7c64f246bb37146eaa7a83e572837bc5ffaece29c9261a49d3f3c7d5067b1110';
const additional=delta.split('\n').filter(s=>s.startsWith('AND ')).map(s=>s.slice(4));
const scope=(cents=2001)=>({
  'st.owner_session_digest':'A','t.owner_session_digest':'A','b.owner_session_digest':'A',p_session:'A',
  'st.custody_id':'slot','cust.id':'slot',p_reviewed_custody:'slot',
  'st.control_epoch':7,'t.control_epoch':7,'r.control_epoch':8,
  'st.transition_xid':17,'t.transition_xid':17,
  'st.previous_policy_id':'prior','t.prior_policy_id':'prior','p.supersedes_policy_id':'prior',
  'st.previous_policy_hash':'hash','t.prior_policy_hash':'hash',
  'm.release_commit_sha':'release',p_release:'release','t.cash_evidence_digest':'funds','acct.evidence_digest':'funds',
  't.stake_cents':cents,'acct.cash_micros':cents*10000,'cust.financial_account_id':'account',
  'acct.kalshi_connection_id':'account','w.financial_account_id':'account','w.provider_connection_id':'provider',
  'cust.provider_connection_id':'provider','w.credential_fingerprint':'signer',
  'cust.execution_fingerprint':'signer','a.key_fingerprint':'signer',
  'cust.configured_at':1,'st.accepted_at':2,'t.confirmed_at':3,'r.created_at':4,
  'r.expires_at':180000,'cust.valid_until':170000,p_expiry:90000,'acct.reconciled_at':1000,
});
function compare(s,expr){
  const m=/^([a-z_.]+)(=|<=|>=)([a-z_.]+)(-1|\+1|::bigint\*10000)?$/.exec(expr);
  assert.ok(m,expr);
  const [,left,op,right,math]=m, a=s[left], b=s[right];
  if(a==null||b==null||typeof a!==typeof b)return false;
  if(typeof a==='number'&&(!Number.isSafeInteger(a)||!Number.isSafeInteger(b)))return false;
  const r=math==='-1'?b-1:math==='+1'?b+1:math?b*10000:b;
  return op==='='?a===r:op==='<='?a<=r:a>=r;
}
const matching=s=>additional.every(expr=>compare(s,expr));
// Synthetic time points are integer ms on the same timeline. A projection of
// the post-lock guard, independently matched to its SQL spelling below.
function inWindow(s,at) {
  const times=[s['r.expires_at'],s['cust.valid_until'],s.p_expiry,s['acct.reconciled_at'],s['r.created_at'],at];
  return times.every(Number.isSafeInteger)&&at>=times[3]&&at>=times[4]&&
    at<Math.min(times[0],times[1],times[2],times[3]+5000);
}
test('exact inert predecessor, gate, and owner review contract',()=>{
  assert.equal(hash(body),digest);
  assert.ok(conn.includes("GATE_BODY_SHA256='"+digest+"'"));
  assert.ok(conn.includes('private.strata_flex_owner_run_issue_v3(uuid,uuid,text,bigint,text,jsonb)'));
  assert.ok(conn.includes('ok:false,issuerReady:false'));
  assert.ok(read('01-default-off-schema.sql').includes('flex_active_installed_inert CHECK(execution_authority IS FALSE)'));
  assert.ok(fixture.includes('st.owner_session_digest=x.sid AND t.owner_session_digest=x.sid'));
  assert.ok(fixture.includes('b.owner_session_digest=x.sid'));
  assert.ok(fixture.includes('x.slot=bound_slot'));
  assert.ok(fixture.includes("least(v.valid_before,v.expires_at,v.slot_expiry,to_timestamp(expiry/1000.0),v.reconciled_at+interval '5 seconds')"));
  assert.ok(read(src+'lib/strata/ownerArmStore.ts').includes('owner_control_epoch=owner_control_epoch+1'));
  assert.ok(read(src+'lib/strata/directControlledRun.ts').includes('r.final_stake_cents=1500'));
  assert.ok(body.includes('s.revision=t.prior_stake_revision+1'));
  assert.ok(body.includes('b.stake_revision=s.revision'));
  assert.ok(body.includes('clock_timestamp(),r.expires_at,true'));
  assert.doesNotMatch(delta.replace(/--.*/g,''),/\b(insert|update|delete|grant|execute|alter|create|revoke|commit|true)\b/i);
  assert.equal(additional.length,21);
});
test('the exact two session equalities allow a splice, the additional guards reject it',()=>{
  const s={...scope(),'b.owner_session_digest':'B',p_session:'B'};
  const original=body.match(/[a-z_.]+owner_session_digest=[a-z_.]+/g);
  assert.deepEqual(original,['b.owner_session_digest=p_session','st.owner_session_digest=t.owner_session_digest']);
  assert.ok(original.every(expr=>compare(s,expr)));
  assert.equal(matching(s),false);
});
for(const cents of [1500,2001,2503,2627])test('same bound evidence at '+cents+' cents, exact cash only',()=>{
  const s=scope(cents);
  assert.equal(matching(s),true);
  s['acct.cash_micros']--;
  assert.equal(matching(s),false);
});
for(const guard of additional)test('refuse drift or absent '+guard,()=>{
  const left=guard.match(/^[a-z_.]+/)[0], s=scope();
  const changed=typeof s[left]==='string'?'different':guard.includes('>=')?s[left]-1:s[left]+100;
  assert.equal(matching({...s,[left]:changed}),false);
  assert.equal(matching({...s,[left]:null}),false);
});
test('review starts only after the last lock, never extends cash/session/slot/READY',()=>{
  assert.ok(delta.includes("checked_at:=clock_timestamp();\nstart_by:=least(r.expires_at,cust.valid_until,to_timestamp(p_expiry/1000.0),acct.reconciled_at+interval '5 seconds');"));
  assert.ok(delta.includes('checked_at<acct.reconciled_at OR checked_at<r.created_at OR checked_at>=start_by'));
  for(const field of ['r.expires_at','cust.valid_until','p_expiry','acct.reconciled_at']){
    const cutoff=field==='acct.reconciled_at'?6000:2200;
    const s=field==='acct.reconciled_at'?scope():{...scope(),[field]:cutoff};
    assert.equal(inWindow(s,cutoff-1),true);
    assert.equal(inWindow(s,cutoff),false);
    assert.equal(inWindow(s,cutoff+1),false);
    assert.equal(inWindow({...s,[field]:null},1200),false);
  }
  assert.equal(inWindow(scope(),999),false);
  assert.equal(inWindow({...scope(),'r.created_at':5000},4999),false);
});
test('do not reuse the shadow forecast as the committed stake revision',()=>{
  const shadow=read(src+'lib/strata/flexShadow.ts');
  assert.ok(shadow.includes('t.prior_stake_revision=s.revision'));
  assert.ok(shadow.includes('g.stake_revision=s.revision+1'));
  assert.ok(shadow.includes('t.prior_stake_revision=x.revision'));
  assert.ok(shadow.includes('u.revision=x.revision'));
  assert.ok(shadow.includes('s.revision=x.revision AND s.xmin=x.save_xid::xid'));
  const predicates=['st.configured_stake_revision=t.prior_stake_revision','s.revision=t.prior_stake_revision+1','b.stake_revision=s.revision'];
  for(const expr of predicates)assert.ok(body.includes(expr));
  const aligned={'st.configured_stake_revision':1,'t.prior_stake_revision':1,'s.revision':2,'b.stake_revision':2};
  const applies=s=>predicates.every(expr=>compare(s,expr));
  assert.equal(applies(aligned),true);
  assert.equal(applies({...aligned,'b.stake_revision':3}),false);
  assert.equal(applies({...aligned,'st.configured_stake_revision':2,'t.prior_stake_revision':2,'b.stake_revision':3}),false);
});
