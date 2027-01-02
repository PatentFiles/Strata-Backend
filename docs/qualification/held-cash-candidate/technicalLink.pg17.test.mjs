// Emits a disposable PG17 psql test, never connects to any server. Supply
// only the synthetic rollback plan, never production arguments or secrets.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {read,successor,hash} from './technicalLink.mjs';

const until='2030-01-01T00:00:00.000Z';
const args=['7'.repeat(40),'7'.repeat(64),'00000000-0000-4000-8000-000000000077',until,
 '00000000-0000-4000-8000-000000000003','0'.repeat(64),until,
 'ed34f218a4193c1bb810b201f9abfb97125bc6d54da84a7aff499fe502fb7718'];
const command=fileURLToPath(new URL('technicalLinkPlan.mjs',import.meta.url));
const plan=execFileSync(process.execPath,[command,'--rollback',...args],{encoding:'utf8',env:{}});
const take=(text,a,b)=>{
 const i=text.indexOf(a),j=text.indexOf(b,i+1);
 assert.ok(i>=0&&j>i);
 return text.slice(i,j);
};
assert.ok(plan.trimEnd().endsWith('ROLLBACK;'));
assert.equal(plan.match(/^BEGIN;? /gm).length,1);
assert.equal(plan.match(/^COMMIT;/gm),null);
assert.equal(plan.split('$pinned_body$')[1],successor());
assert.equal(plan.split(args[7]).length,3);
assert.ok(plan.indexOf("hashtextextended('held-cash:'||scoped_account,0)")<plan.indexOf('CREATE POLICY'));
assert.ok(plan.includes('held_signed_provenance_changed')&&plan.includes('held_queue_busy'));
assert.throws(()=>execFileSync(process.execPath,[command,'--rollback',...args.slice(0,7)],
 {encoding:'utf8',env:{},stdio:'pipe'}));
assert.equal(hash(successor()),'40781bd2e5ce040afa8ca2c8ba29ea99e0182977b357db823264201106addeef');
const basis=take(read('technicalLink.cases.sql'),'WITH fx_basis AS',',\ninput AS MATERIALIZED (').replaceAll("t.label","'timeout_mixed'").replaceAll('statement_timestamp()','transaction_timestamp()');
const names=Array.from(new Set(read('technicalLink.precondition.sql').match(/(?:public|private)\.\w+/g)));
assert.equal(names.length,28);
const material=names.map(name=>'CREATE TABLE '+name+' AS '+basis+' SELECT * FROM fx_'+name.split('.')[1]+';').join('\n');
const guarded=take(plan,'    IF first_install OR previous.revoked_at IS NOT NULL','    -- An ambiguous commit');
const link=take(plan,'    INSERT INTO private.strata_held_renewal_link_v1(digest)',"RAISE EXCEPTION 'technical_link_unverified'")+"RAISE EXCEPTION 'technical_link_unverified'; END IF;";
const acl=read('technicalLink.check.sql');
const check=(gate,name)=>`
CREATE FUNCTION private.${name}() RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER
 SET search_path=pg_catalog AS $f$
DECLARE
 c private.strata_direct_review_custody_v1%ROWTYPE;
 prev private.strata_class_review_v2%ROWTYPE;
 sha text; p_subject uuid; p_account text; p_binding jsonb; p_custody uuid;
BEGIN
 SELECT * INTO STRICT c FROM private.strata_direct_review_custody_v1 WHERE revoked_at IS NULL;
 SELECT * INTO STRICT prev FROM private.strata_class_review_v2 WHERE n=2;
 p_account:=c.account_id; p_subject:=c.owner_user_id; p_binding:=c.service_binding;
 sha:=c.service_binding->>'issuerRevision'; p_custody:=c.id;
 RETURN EXISTS(SELECT FROM private.strata_direct_review_custody_v1 origin
 ${take(gate,'WHERE origin.id::text=prev.evidence','  AND prev.evidence @> routing')});
END $f$;`;

const fail=[
 ["UPDATE public.strata_configured_stake SET revision=revision+1",'revision'],
 ["UPDATE public.strata_configured_stake SET configured_stake_cents=500",'term'],
 ["UPDATE public.v13_production_account SET owner_control_epoch=owner_control_epoch+1",'epoch'],
 ["UPDATE public.v13_production_account SET execution_enabled=true",'enabled'],
 ["UPDATE private.kalshi_account_worker_lease SET fencing_token=fencing_token+1",'stale lease'],
 ["UPDATE private.kalshi_account_worker_lease SET arm_requested=true",'active request'],
 ["INSERT INTO private.strata_class_revocation_v2 SELECT policy_id FROM private.strata_class_review_v2 WHERE n=1",'withdrawal'],
 ["UPDATE private.strata_direct_review_custody_v1 SET valid_until=valid_until-interval '1 second' WHERE i=2",'historical expiry'],
 ["UPDATE private.strata_direct_review_custody_v1 SET verification_fingerprint=repeat('2',64) WHERE i=2",'changed key'],
 ["UPDATE private.strata_direct_review_custody_v1 SET service_binding=jsonb_set(service_binding,'{issuerRevision}',to_jsonb(repeat('b',40))) WHERE i=2",'swapped build'],
 ["UPDATE private.strata_direct_review_custody_v1 SET revoked_at=revoked_at-interval '1 microsecond' WHERE i=1",'gap'],
 ["UPDATE private.strata_class_review_v2 SET evidence='{}'::jsonb WHERE n=1",'changed consent'],
 ["UPDATE private.strata_direct_review_custody_v1 SET valid_until=valid_until+interval '1 millisecond' WHERE revoked_at IS NULL",'deadline'],
 ["DELETE FROM private.strata_held_renewal_link_v1",'absent proof']
];
const program=String.raw`\set ON_ERROR_STOP on
SELECT 1/((current_setting('cluster_name')='strata_offline_708'
 AND current_setting('server_version_num')::int/10000=17 AND current_database()='test_isolated'
 AND inet_server_addr() IS NULL AND current_setting('listen_addresses')='' AND session_user='postgres'
 AND NOT EXISTS(SELECT FROM pg_namespace WHERE nspname='private'))::int);
BEGIN;
SET LOCAL search_path=pg_catalog;
CREATE ROLE strata_champion_policy_writer NOLOGIN NOINHERIT;
CREATE ROLE strata_direct_review_service NOLOGIN NOINHERIT;
CREATE ROLE strata_direct_review_writer NOLOGIN NOINHERIT;
CREATE ROLE strata_api_runtime NOLOGIN NOINHERIT;
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN;
CREATE SCHEMA private;
GRANT USAGE ON SCHEMA private TO strata_champion_policy_writer;
${material}
CREATE TEMP TABLE inputs AS ${basis} SELECT * FROM args;
ALTER TABLE private.strata_held_cash_request_v1 ALTER COLUMN deadline_ms TYPE bigint;
ALTER TABLE private.strata_held_cash_request_v1 ADD COLUMN subject uuid, ADD COLUMN issuer_sha text,
  ADD COLUMN issuer_source text, ADD COLUMN fingerprint text;
ALTER TABLE private.strata_held_cash_request_v1 ENABLE ROW LEVEL SECURITY;
GRANT USAGE ON SCHEMA private TO strata_direct_review_writer;
GRANT SELECT ON private.strata_direct_review_custody_v1 TO strata_direct_review_writer;
GRANT INSERT ON private.strata_held_cash_request_v1 TO strata_direct_review_writer;
CREATE POLICY fixture_writer ON private.strata_held_cash_request_v1 FOR INSERT TO strata_direct_review_writer WITH CHECK(true);
${read('technicalLink.schema.sql')}
${take(plan,'CREATE OR REPLACE FUNCTION private.strata_held_stake_gate_v1(','RESET ROLE;')}
REVOKE ALL ON FUNCTION private.strata_held_stake_gate_v1(uuid,jsonb,uuid,text,jsonb) FROM PUBLIC;
SELECT 1/((encode(sha256(convert_to(prosrc,'UTF8')),'hex')='${hash(successor())}')::int)
 FROM pg_proc WHERE oid='private.strata_held_stake_gate_v1(uuid,jsonb,uuid,text,jsonb)'::regprocedure;
\echo PASS compiled complete pinned successor, never called
SELECT encode(sha256(convert_to(pg_get_expr(polwithcheck,polrelid,false),'UTF8')),'hex') AS policy_fingerprint
 FROM pg_policy WHERE polname='held_request_current_link';
SELECT 1/((${acl})::int);
\echo PASS exact commitment ACL
SAVEPOINT excessive;
GRANT SELECT ON private.strata_held_renewal_link_v1 TO strata_direct_review_service;
SELECT 1/((NOT ${acl})::int);
ROLLBACK TO excessive;
\echo PASS unexpected service ACL rejected
GRANT SELECT ON private.strata_direct_review_custody_v1,private.strata_direct_rounding_authority,
 private.strata_class_review_v2,private.strata_class_revocation_v2,private.kalshi_account_worker_lease,
 public.v13_production_account,public.strata_configured_stake TO strata_champion_policy_writer;
${check(read('heldStakeIssue.fragment.sql'),'before_test')}
${check(successor(),'linked_test')}
-- Exercise the exact generated predicate and projection in one synthetic
-- transaction. The surrounding managed operator profile is not simulated.
DO $demo$
DECLARE
 target text; slot uuid; deadline timestamptz; binding jsonb; row_data record;
 previous private.strata_direct_review_custody_v1%ROWTYPE;
 old_slot uuid; old_deadline timestamptz; old_digest text; first_install boolean:=false;
 renewal_started timestamptz; cutover timestamptz;
BEGIN
 SELECT i.account,i.next_slot,i.next_until,i.next_binding,i.terminal,i.expected_until,i.old_digest
 INTO STRICT target,slot,deadline,binding,old_slot,old_deadline,old_digest FROM inputs i;
 SELECT * INTO STRICT previous FROM private.strata_direct_review_custody_v1 d WHERE d.id=old_slot FOR UPDATE;
 SELECT subject AS owner,exec_fp AS execution,verify_fp AS verification INTO STRICT row_data FROM inputs;
 ${guarded}
 cutover:=clock_timestamp();
 UPDATE private.strata_direct_review_custody_v1 SET revoked_at=cutover WHERE id=old_slot AND revoked_at IS NULL;
 INSERT INTO private.strata_direct_review_custody_v1 SELECT 4,slot,target,row_data.owner,
 previous.financial_account_id,previous.provider_connection_id,row_data.execution,row_data.verification,
 binding,cutover,deadline,NULL;
 IF private.linked_test() THEN RAISE EXCEPTION 'accepted_unsealed'; END IF;
 ${link}
END $demo$;
\echo PASS guarded rebind with mixed expired attempts and unsealed refusal
SET LOCAL ROLE strata_champion_policy_writer;
SELECT 1/((NOT private.before_test() AND private.linked_test())::int);
\echo PASS reproduced original refusal and checked linked history
SELECT 1/((NOT has_any_column_privilege(current_user,'private.stopped_signer_request_v1','SELECT')
 AND NOT has_any_column_privilege(current_user,'private.stopped_signer_observation_v1','SELECT')
 AND NOT has_any_column_privilege(current_user,'private.strata_held_renewal_link_v1','INSERT,UPDATE')
 AND NOT has_table_privilege(current_user,'private.strata_held_renewal_link_v1','DELETE,TRUNCATE'))::int);
RESET ROLE;
\echo PASS no signing access and no proof writes
SAVEPOINT queue;
SET LOCAL ROLE strata_direct_review_writer;
DO $test$
DECLARE n int;
BEGIN
 FOR n IN 3..4 LOOP
   BEGIN
    INSERT INTO private.strata_held_cash_request_v1(account,custody,subject,issuer_sha,issuer_source,fingerprint,deadline_ms)
    SELECT account_id,id,owner_user_id,service_binding->>'issuerRevision',service_binding->>'issuerSourceDigest',
      execution_fingerprint,floor(extract(epoch FROM clock_timestamp())*1000)+10000
    FROM private.strata_direct_review_custody_v1 WHERE i=n;
    IF NOT FOUND OR n<>4 THEN RAISE EXCEPTION 'wrong_queue_admission'; END IF;
   EXCEPTION WHEN insufficient_privilege THEN
    IF n<>3 THEN RAISE; END IF;
   END;
 END LOOP;
END $test$;
ROLLBACK TO queue;
\echo PASS stale cash request refused and current allowed
SET LOCAL TIME ZONE 'America/Chicago';
SET LOCAL ROLE strata_champion_policy_writer;
SELECT 1/(private.linked_test()::int);
RESET ROLE;
\echo PASS independent session timezone
${fail.map(([change,label])=>String.raw`SAVEPOINT negative;
${change};
SET LOCAL ROLE strata_champion_policy_writer;
SELECT 1/((NOT private.linked_test())::int);
ROLLBACK TO negative;
\echo PASS refused ${label}`).join('\n')}
ROLLBACK;
SELECT 1/((NOT EXISTS(SELECT FROM pg_namespace WHERE nspname='private')
 AND NOT EXISTS(SELECT FROM pg_roles WHERE rolname='strata_champion_policy_writer'))::int);
\echo PASS rollback left no receipt schema or role
`;
process.stdout.write(program);
