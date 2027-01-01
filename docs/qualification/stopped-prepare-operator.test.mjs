// Offline generator comparisons only. No SQL connection, network or service.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync,randomUUID} from 'node:crypto';
import {issueSql,previewSql} from './stopped-signer-operator.mjs';
import {prepareSql,prepareReadbackSql,timedIssueSql,timedIssueReadbackSql} from './stopped-prepare-operator.mjs';

const bytes=generateKeyPairSync('ed25519').publicKey.export({type:'spki',format:'der'});
const deployment=randomUUID(),revision='a'.repeat(40),source='b'.repeat(64),plan='c'.repeat(64),scope='d'.repeat(64);
const p=Object.freeze({
 account:'strata-account-'+'1'.repeat(24),deployment,revision,source,plan,scope,
 backendDeployment:deployment,issuerDeployment:randomUUID(),issuerRevision:revision,backendRevision:revision,issuerSource:source,
 spki:bytes.toString('hex'),publicDigest:createHash('sha256').update(bytes).digest('hex'),
 old:randomUUID(),next:randomUUID(),previous:'2'.repeat(64),
 expired:'2026-01-01T00:00:00.000Z',until:'2026-01-02T00:00:00.000Z',confirmation:'RENEW STOPPED '+plan,
});
const original=issueSql(p),prepared=prepareSql(p),timed=timedIssueSql(p);
const readHeader=previewSql(p).split('\n SELECT account,')[0];
const writes=/\b(?:INSERT|DELETE|UPDATE|TRUNCATE|GRANT|REVOKE|CREATE|ALTER|DROP)\b/g;

test('all stages require the original exact confirmation, enrollment, identity and typed inputs',()=>{
 for(const generate of [prepareSql,timedIssueSql,prepareReadbackSql,timedIssueReadbackSql]){
  for(const patch of [{confirmation:undefined},{confirmation:p.confirmation+' '},{plan:'f'.repeat(64)},
   {backendDeployment:randomUUID()},{issuerDeployment:deployment},{issuerSource:'e'.repeat(64)},
   {publicDigest:'f'.repeat(64)},{backendRevision:'1'.repeat(40)},{account:p.account+"'"},{scope:scope+"'"},
   {until:p.expired},{next:p.old}])assert.throws(()=>generate({...p,...patch}));
 }
});

test('preparation copies the pinned operator header, live inventory and plan calculation byte for byte',()=>{
 const header=original.slice(0,original.indexOf('\n INSERT INTO private.stopped_signer_request_v1'));
 const inventory=original.slice(original.indexOf(' FROM (SELECT s.*'),original.indexOf('\n RETURNING nonce::text'));
 assert.ok(header.includes('pg_try_advisory_xact_lock(72521347)')&&prepared.startsWith(header));
 assert.ok(inventory.includes('private.strata_maintenance_flat_v1')&&inventory.endsWith("WHERE plan='"+plan+"'"));
 assert.ok(prepared.includes(inventory+" AND scope='"+scope+"'"));
 assert.deepEqual(prepared.match(writes),['INSERT']);
 assert.match(prepared,/INSERT INTO private\.stopped_prepare_v1\s+\(deployment,revision,spki,plan,scope,account,owner_id,epoch,policy,stake_revision,stake_cents\)/);
 // The original inventory must still inspect the historical policy's nonce.
 // Only equality joins for the three immutable, historical receipt rows may
 // also mention the key. Preparation must never issue or return a challenge.
 let remaining=prepared.replace("cr.evidence->>'nonce'",'');
 for(const [table,alias] of [['observation','o'],['claim','k'],['consumed','z']]){
  const read='LEFT JOIN private.stopped_signer_'+table+'_v1 '+alias+' ON '+alias+'.nonce=q.nonce';
  assert.equal(remaining.split(read).length,2);
  remaining=remaining.replace(read,'');
 }
 assert.doesNotMatch(remaining,/\bnonce\b|gen_random_uuid|RETURNING/);
 assert.match(prepared,/IF NOT FOUND THEN RAISE EXCEPTION 'stopped_prepare_refused'/);
 assert.match(prepared,/AND NOT EXISTS\(SELECT FROM private\.stopped_signer_request_v1/);
});

test('commit precedes the bounded read-only acknowledgement wait, with no fallback or challenge',()=>{
 const parts=prepared.split('COMMIT;');
 assert.equal(parts.length,2);
 // Only already consumed, historical deployments are inspected. The current
 // deployment is excluded at the request join, before any receipt is read.
 const prior="LEFT JOIN private.stopped_prepare_ready_v1 rd ON rd.deployment=q.deployment AND rd.plan=q.plan AND rd.scope=q.scope";
 assert.ok(parts[0].includes("ON h.step>1 AND q.next_id=h.id AND q.deployment<>'"+deployment+"'::uuid"));
 assert.equal(parts[0].split(prior).length,2);
 assert.doesNotMatch(parts[0].replace(prior,''),/pg_sleep|stopped_prepare_ready_v1/);
 const wait=parts[1];
 assert.match(wait,/^\s*BEGIN ISOLATION LEVEL READ COMMITTED READ ONLY;/);
 assert.doesNotMatch(wait,writes);
 assert.match(wait,/statement_timeout='4900ms'/);
 assert.match(wait,/NOT BETWEEN 0 AND 4800[\s\S]+prepare_unconfirmed_readback_only[\s\S]+pg_sleep\(0\.02\)/);
 assert.match(wait,/SELECT 'READY' AS kind[\s\S]*AS "createdMs"[\s\S]*AS "readyMs"[\s\S]*ROLLBACK;$/);
});

test('timed issue differs only by one correlated exact ready check, retaining the original receipt window',()=>{
 const at=original.indexOf('\n RETURNING nonce::text');
 assert.ok(at>0&&timed.startsWith(original.slice(0,at))&&timed.endsWith(original.slice(at)));
 const guard=timed.slice(at,at+timed.length-original.length);
 assert.match(guard,/^\s+AND \(SELECT count\(\*\) FROM private\.stopped_prepare_v1 b JOIN private\.stopped_prepare_ready_v1 r USING\(deployment,plan,scope\)/);
 for(const k of ['deployment','revision','spki','account','plan','scope'])assert.ok(guard.includes("b."+k+"='"+p[k]+"'"));
 for(const k of ['plan','scope','account','owner_id','epoch','policy','stake_revision','stake_cents'])
  assert.ok(guard.includes('b.'+k+'=t.'+k));
 assert.match(guard,/r\.ready_ms BETWEEN b\.created_ms AND floor\(extract\(epoch FROM clock_timestamp\(\)\)\*1000\)::bigint/);
 assert.match(guard,/clock_timestamp\(\)\)\*1000\)::bigint-b\.created_ms BETWEEN 0 AND 20000\)=1$/);
 assert.deepEqual(timed.match(writes),['INSERT']);
 assert.match(timed,/NOT BETWEEN 0 AND 4800[\s\S]*observation_unconfirmed_readback_only/);
});

test('ambiguous responses have separate managed readbacks without inserts, locks or polling',()=>{
 const status=prepareReadbackSql(p),receipt=timedIssueReadbackSql(p);
 for(const sql of [status,receipt]){
  assert.ok(sql.startsWith(readHeader)&&sql.endsWith('ROLLBACK;'));
  assert.doesNotMatch(sql,writes);
  assert.doesNotMatch(sql,/pg_(?:sleep|try_advisory)|READ WRITE|COMMIT;/);
 }
 for(const state of ['READY','ISSUED','EXPIRED','CHANGED','PENDING','INVALID'])assert.ok(status.includes("'"+state+"'"));
 assert.ok(receipt.endsWith(original.slice(original.indexOf('\n SELECT q.nonce::text'))));
});
