import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';

const path=name=>fileURLToPath(new URL(name,import.meta.url));
const read=name=>readFileSync(path(name),'utf8');
const hash=text=>createHash('sha256').update(text).digest('hex');
const oldPin='0b0bc1a74e4f9fbcb6ae2e0b5667789e35b6c510b0ac49b0dd9ea9e1588395c8';
const newPin=hash(read('heldStakeIssue.fragment.sql'));
const until='2030-01-01T00:00:00.000Z';
const args=['b'.repeat(40),'c'.repeat(64),'00000000-1111-2222-3333-444444444444',
 until,'00000000-1111-2222-3333-555555555555','a'.repeat(64),until];
const run=(cmd,params)=>execFileSync(process.execPath,[path(cmd),...params],
 {env:{},encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:10000});
const emit=(mode,values=args)=>run('upgradeHeldCustody.mjs',[mode,...values]);

test('one atomic stopped plan preserves the owner binder and changes only the approved save gate',()=>{
 const sql=emit('--rollback');
 assert.equal(sql,emit('--commit').replace(/COMMIT;\s*$/,'ROLLBACK;\n'));
 assert.match(sql,/^BEGIN ISOLATION LEVEL READ COMMITTED READ WRITE;$/m);
 assert.equal(sql.match(/^BEGIN(?: |;)/gm)?.length,1);assert.equal(sql.match(/^ROLLBACK;$/gm)?.length,1);
 assert.equal(sql.trimEnd().endsWith('ROLLBACK;'),true);
 assert.doesNotMatch(sql,/^COMMIT;|@@|LOCK TABLE|ALTER ROLE|CREATE ROLE|GRANT EXECUTE|GRANT (SELECT|UPDATE|INSERT)\b/im);
 assert.equal(sql.match(/^CREATE OR REPLACE FUNCTION /gm)?.length,1);
 assert.equal(sql.split('$pinned_body$').length,3);
 assert.equal(hash(sql.split('$pinned_body$')[1]),newPin);
 assert.notEqual(newPin,oldPin);
 const binder=run('../../../artifacts/api-server/scripts/direct-review-plan.mjs',['rebind',...args]);
 const block=binder.slice(binder.indexOf('DO $bind$'),binder.lastIndexOf('COMMIT;'));
 assert.ok(sql.includes(block));
 assert.doesNotMatch(block,/UPDATE public\.|INSERT INTO public\.|UPDATE private\.(?!strata_direct_review_custody_v1)/);
 assert.ok(block.includes('hop.configured_at=hop.previous_end'));
 assert.ok(block.includes('lag(bridge.revoked_at,1,prior.revoked_at)'));
 assert.ok(block.includes('max(hop.configured_at)=previous.configured_at'));
 assert.ok(block.includes('other_request.next_id=hop.id AND other_request.nonce<>q.nonce'));
 assert.ok(block.includes("used.run_binding->>'releaseSha'=hop.service_binding->>'issuerRevision'"));
 assert.doesNotMatch(sql,/count\(\*\) BETWEEN 1 AND 2/);
 assert.ok(block.includes('renewed.valid_until=previous.valid_until'));
 assert.ok(block.includes('q.next_id=renewed.id'));
 assert.ok(block.includes('o.observed_ms BETWEEN q.created_ms AND claim.claimed_ms'));
 assert.ok(block.includes('z.decided_ms BETWEEN claim.claimed_ms AND q.created_ms+5000'));
 assert.ok(block.includes('WHERE r.account_id=target'));
 assert.ok(block.includes('custody_rebind_decision_exists'));
 assert.ok(block.includes('custody_rebind_inflight_request'));
 assert.ok(block.includes('issued_at>=date_trunc(\'milliseconds\',renewal_started)'));
 // A first-install rebind must still reject a review of the old slot.
 assert.match(block,/previous\.configured_at<clock_timestamp\(\)[\s\S]+?IS NOT TRUE[\s\S]+?custody_predecessor_drift/);
 assert.match(block,/renewal_started:=previous\.configured_at;\s*IF NOT first_install THEN/);
 assert.ok(block.includes('WHERE account_id=target AND configured_at>=renewal_started'));
 assert.ok(block.includes('UNION ALL SELECT slot::text'));
 assert.doesNotMatch(block,/WHERE request.account=target AND request.custody IN/);
});

test('installer has no persistent writer role, duplicate entry point, or rebind on an unverified source',()=>{
 const sql=emit('--rollback');
 let cursor=0;
 const sequence=[oldPin,'held_upgrade_profile_refused','held_upgrade_busy',
  "c.valid_until='2030-01-01T00:00:00.000Z'",'FOR UPDATE OF a,w,c NOWAIT',
  'GRANT strata_champion_policy_writer TO postgres WITH SET TRUE, INHERIT FALSE;',
  'SET LOCAL ROLE strata_champion_policy_writer;',
  'CREATE OR REPLACE FUNCTION private.strata_held_stake_gate_v1(','RESET ROLE;',
  'REVOKE CREATE ON SCHEMA private FROM strata_champion_policy_writer;',
  'REVOKE strata_champion_policy_writer FROM postgres;',newPin,'DO $bind$','custody_replacement_unverified',
  'SET LOCAL row_security=on;',newPin,'held_upgrade_profile_refused','held_upgrade_deadline_changed','ROLLBACK;'];
 for(const step of sequence){
  cursor=sql.indexOf(step,cursor);assert.notEqual(cursor,-1,step);cursor+=step.length;
 }
 for(const fragment of ['FROM pg_auth_members','has_function_privilege(bad.oid','aclexplode(p.proacl)','NOT a.is_grantable',
   "pg_has_role('postgres',r.oid,'SET')","has_schema_privilege(r.oid,'private','CREATE')","p.proowner='postgres'::regrole"])
  assert.ok(sql.includes(fragment),fragment);
 for(const name of ['heldWorkerPreflight.sql','heldRecross.fragment.sql','heldCashQueue.review.sql','heldOwnerGate.ts',
     '../../../artifacts/api-server/src/direct-review/heldGatePreflight.ts','../../../artifacts/api-server/src/lib/strata/heldMigration.ts',
     '../direct-review-rebind.sql']){
  const s=read(name);assert.ok(s.includes(newPin)&&!s.includes(oldPin),name);
 }
 const clean=run('installHeldCash.mjs',['--rollback']);
 assert.equal(hash(clean.split('$pinned_body$')[1]),newPin);
 assert.ok(clean.includes(read('heldCashQueue.review.sql')));
});

test('invalid plan, substitution, deadline change and input injection fail before any SQL is emitted',()=>{
 const bad=(mode,a)=>assert.throws(()=>emit(mode,a),error=>error.status!==0&&error.stdout==='');
 bad('commit',args);bad('--commit',args.slice(0,-1));bad('--rollback',[...args,'x']);
 for(const [i,v] of [[0,'6dd533f7fffec973d24716d1a709f54f54d31bc8'],[0,'B'.repeat(40)],[1,'x'.repeat(64)],
  [2,args[4]],[3,'2030-01-01T00:00:00.001Z'],[4,"x'"],[5,'a'.repeat(63)],[6,'2030-01-01T00:00:00.001Z']]){
  bad('--commit',args.map((x,j)=>i===j?v:x));
 }
});
