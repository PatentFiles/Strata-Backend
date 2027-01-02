// Offline SQL generator only. The PG17 transaction requires a disposable,
// socket-only test cluster. No credentials, URLs or connection are accepted.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {hash,read,successor} from './technicalLink.mjs';
import {prepareActiveInstallation as prepare} from './activeReceiptPlan.mjs';
import {synthetic,input,client} from './activeReceiptFixture.mjs';
assert.deepEqual(process.argv.slice(2),['--emit-isolated-rollback']);
const {x,prior,oldPin,anchor}=synthetic();
const c=client();
const p=prepare(input(x));
assert.equal((await p.rehearse(c)).status,'ROLLED_BACK');
const [cmp,[parameter]]=c.trace.find(([,params])=>params);
const original=read('technicalLink.precondition.sql');
assert.equal(hash(original),'cea9ce3a8d03dc0425476864b36b55145420abda62c5dad0d03005ed5c618372');
const base=read('technicalLink.cases.sql');
assert.equal(hash(base),'1b1f17950208ed2c6e9810fdd447b27f525cc0e23c70db7af90b4587d9cafc38');
function section(s,x,y,replacement) {
 const a=s.indexOf(x),b=s.indexOf(y,a+x.length);
 assert(a>=0&&b>a&&a===s.lastIndexOf(x)&&b===s.lastIndexOf(y),x);
 return s.slice(0,a)+replacement+s.slice(b);
}
// Adapt only the hash-pinned synthetic seed. Keep the existing two-decision
// history and add the consumed predecessor and third renewal.
const seed=base.slice(base.lastIndexOf('WITH fx_basis AS'),base.lastIndexOf(',\ninput AS MATERIALIZED (')).split('\n');
seed.splice(235,1,...`   ELSE encode(sha256(convert_to(next_binding::text,'UTF8')),'hex') END AS new_digest,
   CASE WHEN t.label='nonce_drift' THEN NULL ELSE '00000000-0000-4000-8000-000000000014' END::uuid AS signed_nonce,
   repeat(CASE WHEN t.label='plan_drift' THEN '8' ELSE '4' END,64) AS signed_plan,
   repeat(CASE WHEN t.label='scope_drift' THEN '8' ELSE '5' END,64) AS signed_scope,
   CASE WHEN t.label='deployment_drift' THEN NULL ELSE '00000000-0000-4000-8000-000000000024' END::uuid AS deployment_pin,
   '302a300506032b6570032100'||repeat(CASE WHEN t.label='spki_drift' THEN '8' ELSE '4' END,64) AS key_pin,
   repeat(CASE WHEN t.label='signature_drift' THEN '8' ELSE 'a' END,128) AS signature_pin,
   repeat(CASE WHEN t.label='claimant_drift' THEN '8' ELSE '4' END,64) AS claim_pin,
   CASE WHEN t.label='missing_parent_id' THEN NULL ELSE '00000000-0000-4000-8000-000000000003' END::uuid AS parent_slot,
   CASE WHEN t.label='wrong_parent_hash' THEN repeat('9',64) ELSE
    (SELECT encode(sha256(convert_to(service_binding::text,'UTF8')),'hex') FROM fx_strata_direct_review_custody_v1 WHERE i=3) END AS parent_digest
  FROM projected p`.split('\n'));
seed.splice(224,1,...`   CASE WHEN t.label='wrong_anchor' THEN '00000000-0000-4000-8000-000000000002' ELSE '00000000-0000-4000-8000-000000000004' END::uuid AS renewal_slot`.split('\n'));
seed.splice(216,2,...`   repeat(CASE WHEN t.label='target_replay' THEN '2' ELSE '4' END,40) AS next_sha,
   repeat(CASE WHEN t.label='source_replay' THEN '3' ELSE '4' END,64) AS next_source,`.split('\n'));
seed.splice(214,1,...`        ELSE c.id END AS next_slot,`.split('\n'));
seed.splice(210,1,...`   13::bigint AS epoch,CASE WHEN t.label='wrong_decision' THEN repeat('f',64) ELSE f.decision END AS expected_decision,`.split('\n'));
seed.splice(208,1,...`expected_projections AS MATERIALIZED (
 SELECT encode(sha256(convert_to((to_jsonb(a))::text,'UTF8')),'hex') AS projection,encode(sha256(convert_to((jsonb_build_array(to_jsonb(w),to_jsonb(p),to_jsonb(st),to_jsonb(cr),
 (SELECT jsonb_agg(to_jsonb(d) ORDER BY to_jsonb(d)) FROM fx_strata_direct_rounding_authority d WHERE d.account_id=a.id),
 (SELECT jsonb_agg(to_jsonb(r) ORDER BY r.request_id) FROM fx_strata_owner_arm_attempt r WHERE r.execution_account_id=a.id)))::text,'UTF8')),'hex') AS kept
 FROM fx_v13_production_account a
 JOIN fx_kalshi_account_worker_lease w ON w.execution_account_id=a.id AND w.owner_user_id=a.owner_user_id
 JOIN fx_v13_live_money_policy p ON p.id=a.policy_id AND p.execution_account_id=a.id
 JOIN fx_strata_configured_stake st ON st.execution_account_id=a.id
 JOIN fx_strata_class_review_v2 cr ON cr.account_id=a.id AND cr.owner_id=a.owner_user_id
    AND cr.policy_id=p.id AND cr.policy_hash=p.policy_hash
), fx_stopped_signer_consumed_v1 AS MATERIALIZED (
 SELECT i,nonce,created_ms+CASE WHEN i=2 AND t.label='late' OR i=4 AND t.label='late_terminal' THEN 5001 ELSE 850 END AS decided_ms,
  CASE WHEN i=4 AND t.label<>'projection_drift' THEN (SELECT projection FROM expected_projections) ELSE repeat('1',64) END AS account_projection,
  CASE WHEN i=4 AND t.label<>'protected_drift' THEN (SELECT kept FROM expected_projections) ELSE repeat('2',64) END AS preserved
 FROM fx_stopped_signer_request_v1 WHERE NOT (i=2 AND t.label='missing_consumption')
 AND NOT (i=4 AND t.label='terminal_missing') AND (i<>6 OR t.label='complete_fork') AND i<7
), expected AS MATERIALIZED (`.split('\n'));
seed.splice(173,1,...`fx_strata_owner_arm_attempt AS MATERIALIZED (SELECT 1 AS request_id, account AS execution_account_id, CASE WHEN t.label='later_arm' THEN statement_timestamp() ELSE anchor END AS created_at,`.split('\n'));
seed.splice(159,1,...` 1::bigint AS revision,0::bigint AS reserved_micros,1 AS subaccount,2 AS exchange_index,fee AS fee_artifact_digest,13 AS owner_control_epoch,r.policy_id,`.split('\n'));
seed.splice(70,4);
seed.splice(30,1,...` FROM fx_strata_direct_review_custody_v1 d JOIN fx_strata_direct_review_custody_v1 s ON d.i=s.i+1 WHERE d.i<=3 OR (d.i=4 AND t.label<>'unsigned_rebuild')`.split('\n'));
seed.splice(28,1,...` (extract(epoch FROM d.configured_at)*1000)::bigint-1500 AS created_ms,(CASE WHEN t.label='terminal_wrong_epoch' AND d.i=4 THEN 13 ELSE 8+d.i END)::bigint AS epoch,`.split('\n'));
seed.splice(25,1,...` '302a300506032b6570032100'||repeat(CASE WHEN d.i=4 AND t.label='replay_boot' THEN '3' ELSE d.i::text END,64) AS spki,repeat(d.i::text,64) AS plan,`.split('\n'));
seed.splice(19,2,...`      WHEN i=3 THEN anchor+interval '3300 seconds' END AS revoked_at
 FROM fx_basis CROSS JOIN generate_series(1,4) AS n(i)`.split('\n'));
seed.splice(17,1,...` anchor+(CASE WHEN i=4 AND t.label='expired' THEN 3520 WHEN i=4 THEN 4500 WHEN i=3 AND t.label='unsigned_rebuild' THEN 4500 WHEN i=3 THEN 3200 ELSE i*1000+500 END)*interval '1 second' AS valid_until,`.split('\n'));
seed.splice(14,1,...` jsonb_build_object('mode','OWNER_ONLY','issuerRevision',repeat(CASE WHEN i=4 AND t.label='duplicate_sha' THEN '3' ELSE i::text END,40),'issuerSourceDigest',repeat(CASE WHEN i=4 AND t.label='duplicate_source' THEN '3' ELSE i::text END,64),`.split('\n'));
let s=seed.join('\n');
const q=s=>{assert(!s.includes("'"));return "'"+s+"'"};
function swap(a,b){assert.equal(s.split(a).length,2,a);s=s.replace(a,()=>b)}
swap("date_trunc('seconds',statement_timestamp())-interval '1 hour' AS anchor","to_timestamp("+anchor+"/1000.0) AS anchor");
const cases=(name,val,other)=>'CASE '+name+' '+[1,2,3,4].map(i=>' WHEN '+i+' THEN '+q(val(i-2))).join(' ')+' ELSE '+other+' END';
const key=i=>i<0?oldPin.spki:x.decisions[i].pin.spki, signature=i=>i<0?prior.signature:x.records[i].signature;
swap("'302a300506032b6570032100'||repeat(CASE WHEN d.i=4 AND t.label='replay_boot' THEN '3' ELSE d.i::text END,64) AS spki",cases('d.i',key,"NULL::text")+' AS spki');
swap("'302a300506032b6570032100'||repeat(CASE WHEN t.label='spki_drift' THEN '8' ELSE '4' END,64) AS key_pin",q(key(2))+' AS key_pin');
swap("repeat(CASE WHEN t.label='signature_drift' THEN '8' ELSE 'a' END,128) AS signature_pin",q(signature(2))+' AS signature_pin');
swap("repeat('a',CASE WHEN i=3 AND t.label='short_signature' THEN 127 ELSE 128 END) AS signature",
 "CASE WHEN i=2 AND t.label='signature_first' THEN repeat('f',128) ELSE "+cases('i',signature,"NULL::text")+" END AS signature");
swap("repeat('b',64) AS snapshot,repeat('c',64) AS history","repeat(CASE WHEN i=3 AND t.label='snapshot_middle' THEN '8' ELSE 'b' END,64) AS snapshot,repeat(CASE WHEN (i=2 AND t.label='history_first') OR (i=4 AND t.label='history_last') THEN '8' ELSE 'c' END,64) AS history");
swap("ELSE 400 END AS observed_ms","WHEN i=4 AND t.label='observed_last' THEN 401 ELSE 400 END AS observed_ms");
swap('created_ms+600 AS claimed_ms','created_ms+CASE WHEN i=3 AND t.label=\'claimed_middle\' THEN 601 ELSE 600 END AS claimed_ms');
swap("repeat(i::text,64) AS claimant","repeat(CASE WHEN i=2 AND t.label='claimant_first' THEN '9' ELSE i::text END,64) AS claimant");
swap("ELSE 850 END AS decided_ms","WHEN i=2 AND t.label='decided_first' THEN 851 ELSE 850 END AS decided_ms");

// Add the technically consumed, preceding interval before the class decision.
// Its different terms are synthetic. It can never fill a missing proof.
swap("generate_series(1,4) AS n(i)","generate_series(0,4) AS n(i)");
swap("repeat('a',64) AS policy,4::bigint AS stake_revision,(CASE WHEN d.i=2",
  "repeat(CASE WHEN d.i=1 THEN 'b' ELSE 'a' END,64) AS policy, (CASE WHEN d.i=1 THEN 3 ELSE 4 END)::bigint AS stake_revision,(CASE WHEN d.i=1 THEN 1500 WHEN d.i=2");
const basis=s.replaceAll("t.label","'baseline'").replaceAll('statement_timestamp()','transaction_timestamp()');
assert(basis.endsWith('\n)')&&!basis.includes(';')&&basis.includes('generate_series(0,4) AS n(i)'));
const root='docs/qualification/held-cash-candidate/';
const test='technicalLink.pg17.test.mjs';
assert.equal(hash(read(test)),'daed0e524404ffd56f68de162c80f37651e8682603b27939e0e040de79578173');
assert.equal(hash(read('technicalLinkPlan.mjs')),'adafc5ccf27d5c933cb06bd3ebb86548904605899e13d4e7085b533fea849b0a');
assert.equal(hash(successor()),'40781bd2e5ce040afa8ca2c8ba29ea99e0182977b357db823264201106addeef');
const source=execFileSync(process.execPath,[root+test],{encoding:'utf8',env:{},maxBuffer:2500000});
const names=[...new Set(original.match(/(?:private|public)\.\w+/g))];
const material=names.map(n=>'CREATE TABLE '+n+' AS '+basis+' SELECT * FROM fx_'+n.split('.')[1]+';').join('\n');
const pick=prefix=>c.trace.find(([s])=>s.startsWith(prefix))[0];
const locks=pick('DO $stopped$'),before=pick('DO $authority$');
const sealOps=c.trace.filter(([s])=>s.startsWith('DO $seal$')).map(v=>v[0]);
assert.equal(sealOps.length,2);
const predicate=cmp.replaceAll('$1','(SELECT payload FROM pg_temp.proofs)').replaceAll('$2','(SELECT snapshot FROM pg_temp.expected)');
const fields=Object.keys(input(x).snapshot);
assert.equal(fields.length,12);
const unchanged=`SELECT jsonb_build_array(
(SELECT jsonb_agg(to_jsonb(v) ORDER BY v.id) FROM private.strata_direct_review_custody_v1 v),
(SELECT jsonb_agg(to_jsonb(s) ORDER BY s.execution_account_id) FROM public.strata_configured_stake s),
(SELECT jsonb_agg(to_jsonb(a) ORDER BY a.id) FROM public.v13_production_account a),
(SELECT jsonb_agg(to_jsonb(w) ORDER BY w.execution_account_id) FROM private.kalshi_account_worker_lease w),
(SELECT jsonb_agg(to_jsonb(u) ORDER BY u.nonce) FROM private.stopped_signer_consumed_v1 u)) AS state`;
const eq=`SELECT 1/((SELECT state FROM pg_temp.saved)=(${unchanged}))::int;`;
const check=`SELECT 1/((SELECT matched AND authority='NONE' FROM (${predicate}) z)::int);`;
const deny=`SELECT 1/((SELECT NOT matched AND authority='NONE' FROM (${predicate}) z)::int);`;
const testBody=`
DO $expected$
BEGIN
 BEGIN
 ${before.split('DO $authority$')[1].split('END $authority$;')[0].split('BEGIN')[1]}
 END;
 RAISE EXCEPTION 'accepted_unmanaged_role';
EXCEPTION WHEN raise_exception THEN
 IF SQLERRM<>'held_upgrade_profile_refused' THEN RAISE; END IF;
END $expected$;
\\echo PASS disposable postgres rejected by exact managed role and function profile
CREATE TEMP TABLE proofs AS SELECT '${parameter}'::jsonb AS payload;
CREATE TEMP TABLE expected AS SELECT jsonb_build_object(${fields.map(f=>"'"+f+"',i."+f+'::text').join(',')}) AS snapshot FROM pg_temp.inputs i;
CREATE TEMP TABLE saved AS ${unchanged};
${locks}
${check}
SELECT 1/((NOT private.linked_test() AND NOT private.before_test())::int);
\\echo PASS locked history includes three signed synthetic receipts and one earlier different-policy record
SAVEPOINT old;
UPDATE pg_temp.proofs SET payload=jsonb_set(payload,'{0,18}',to_jsonb((SELECT signature FROM private.stopped_signer_observation_v1 WHERE i=1)));
${deny}
ROLLBACK TO old;
SAVEPOINT short;
UPDATE pg_temp.proofs SET payload=payload-0;
${deny}
ROLLBACK TO short;
SAVEPOINT revision;
UPDATE public.strata_configured_stake SET revision=revision+1;
${deny}
ROLLBACK TO revision;
SAVEPOINT fence;
UPDATE private.kalshi_account_worker_lease SET fencing_token=fencing_token+1;
${deny}
ROLLBACK TO fence;
SAVEPOINT holder;
UPDATE private.kalshi_account_worker_lease SET arm_requested=true;
DO $negative$
BEGIN
 ${locks.split('DO $stopped$')[1].split('END $stopped$;')[0]}
 END;
 RAISE EXCEPTION 'lease_race_accepted';
EXCEPTION WHEN no_data_found THEN NULL;
END $negative$;
ROLLBACK TO holder;
\\echo PASS earlier substitution, incomplete proof, revision change, lease fence and concurrent ARM state rejected
SAVEPOINT stale;
UPDATE private.strata_direct_review_custody_v1 SET valid_until=clock_timestamp()-interval '1 second' WHERE i=4;
${deny}
DO $expired$
BEGIN
 ${pick('DO $deadline$').split('DO $deadline$')[1].split('END $deadline$;')[0]}
 END;
 RAISE EXCEPTION 'expired_slot_accepted';
EXCEPTION WHEN raise_exception THEN
 IF SQLERRM<>'held_upgrade_deadline_or_session_changed' THEN RAISE; END IF;
END $expired$;
ROLLBACK TO stale;
SAVEPOINT history;
UPDATE private.stopped_signer_observation_v1 SET history=repeat('8',64) WHERE i=3;
${deny}
ROLLBACK TO history;
\\echo PASS expired slot and altered retained history denied
SAVEPOINT provisional;
${sealOps[0]}
${sealOps[1]}
${check}
${eq}
ROLLBACK TO provisional;
SELECT 1/((NOT EXISTS (SELECT FROM private.strata_held_renewal_link_v1) AND NOT private.linked_test())::int);
${eq}
\\echo PASS provisional seal rolled back with no collateral mutation
${sealOps[0]}
${sealOps[1]}
${check}
${pick('DO $deadline$')}
${eq}
DO $duplicate$
BEGIN
 ${sealOps[0].split('DO $seal$')[1].split('END $seal$;')[0]}
 END;
 RAISE EXCEPTION 'duplicate_accepted';
EXCEPTION WHEN unique_violation THEN NULL;
END $duplicate$;
\\echo PASS exact one seal duplicate refused, expiry preserved, evidence/stake/controls unchanged
`;

let sql=section(source,'CREATE TABLE private.kalshi_account_worker_lease AS WITH fx_basis AS','ALTER TABLE private.strata_held_cash_request_v1 ALTER COLUMN',material+'\nCREATE TEMP TABLE inputs AS '+basis+' SELECT * FROM args;\n');
sql=section(sql,'-- Exercise the exact generated predicate and projection in one synthetic','SET LOCAL ROLE strata_champion_policy_writer;\nSELECT 1/((NOT private.before_test()',testBody);
// Reuse covered mutation tests. Only run the new mixed-history integration in the isolated cluster.
sql=section(sql,'SAVEPOINT queue;', 'ROLLBACK;\nSELECT 1/((NOT EXISTS(SELECT FROM pg_namespace', '');
assert(sql.includes('private.linked_test()') && sql.includes('pg_temp.proofs'));
assert(sql.includes('accepted_unmanaged_role'));
assert(sql.includes('strata_offline_708')&&sql.includes('test_isolated'));
assert.equal(sql.match(/^CREATE TABLE .* AS WITH fx_basis/gm).length,names.length);
assert.equal(sql.match(/^COMMIT;/gm),null);
assert(!sql.includes('INSERT INTO private.strata_direct_review_custody_v1'));
assert.equal(sql.match(/^ROLLBACK;/gm).length,1);
process.stdout.write(sql);
