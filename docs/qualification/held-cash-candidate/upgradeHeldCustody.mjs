// Offline operator plan for the already-installed e69aa026 profile.
// Arguments after the mode are exactly direct-review-plan.mjs rebind's.
// No URL, login, account selector or credentials are accepted here.
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const root=new URL('../../../',import.meta.url);
const at=file=>fileURLToPath(new URL(file,root));
const hash=s=>createHash('sha256').update(s).digest('hex');
const prior='58077280fa6bf2f1cbaa639f0ce37ae026b5bb9ecda94873b2e30bef63025377';
const next='0b0bc1a74e4f9fbcb6ae2e0b5667789e35b6c510b0ac49b0dd9ea9e1588395c8';
const previousBuild='e69aa026770fca6f8bf401ddd2351e61360e87e5';
const planner='artifacts/api-server/scripts/direct-review-plan.mjs';
const dir='docs/qualification/';
const stake=dir+'held-cash-candidate/heldStakeIssue.fragment.sql';
const pins={
 [planner]:'00110b222313255e341900ad2bd08af3a904168f488b5b5d8aab450d5c17062c',
 [dir+'direct-review-rebind.sql']:'4e22e54a4703a17d268a5cde74f2290be518c7cfc465bfa3d7a80ad4a7c6e4c9',
 [dir+'direct-review-bind.sql']:'72e294d150e0f6f6d3f4c12c55be2ce9b8e052395faff1c2e4954e019d28c09a',
 [dir+'direct-review-install.sql']:'ec0195ebbb1911fd4b67482430c553cc1c6ab0fe969568e553a55895dd09588f',
 [dir+'direct-rounding-custody.sql']:'ba264a5cfcca6e18347d033d851350c3f305eee2d9476486f5b9ffeb26a1e078',
 [dir+'direct-rounding-review-audit.sql']:'4bd25a82e0ef683e02356d65c117082206726e10e22a539813b8939a7c48529d',
 [stake]:next
};
const [mode,...args]=process.argv.slice(2);
const [revision,source,id,until,old,oldDigest,deadline]=args;
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
if(!['--rollback','--commit'].includes(mode)||args.length!==7||until!==deadline||id===old||
 !uuid.test(old)||!uuid.test(id)||!/^[a-f0-9]{40}$/.test(revision)||revision===previousBuild||
 ![source,oldDigest].every(x=>/^[a-f0-9]{64}$/.test(x))||
 !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(until)||!Number.isFinite(Date.parse(until))||
 new Date(until).toISOString()!==until)throw Error('expected --rollback or --commit and seven exact rebind parameters');
const checked=path=>{
 const s=readFileSync(at(path),'utf8');
 if(hash(s)!==pins[path])throw Error('unreviewed_upgrade_input: '+path);
 return s;
};
const body=checked(stake);
for(const path of Object.keys(pins))checked(path);
const plan=execFileSync(process.execPath,[at(planner),'rebind',...args],
 {encoding:'utf8',env:{},stdio:['ignore','pipe','ignore'],timeout:5000});
if(plan.match(/^BEGIN;$/gm)?.length!==1||plan.match(/^COMMIT;$/gm)?.length!==1||
 plan.split('DO $bind$').length!==2||plan.includes('@@')||!plan.includes(next)||
 !plan.includes('custody_rebind_unverified_class_history')||!plan.includes('custody_replacement_unverified')||
 body.includes('$pinned_body$'))throw Error('unexpected_rebind_plan');

// Verify the precise managed role graph, routine definitions, caller ACLs
// and unprivileged installer state before and after the transactional change.
function profile(expected){return `WITH principals AS (
 SELECT * FROM pg_roles WHERE rolname IN
   ('strata_direct_review_service','strata_direct_review_writer','strata_champion_policy_writer')
), target(sig,writer,digest,caller,last_arg) AS (VALUES
 ('private.strata_held_stake_gate_v1(uuid,jsonb,uuid,text,jsonb)','strata_champion_policy_writer',
   '${expected}',true,'p_input'),
 ('private.strata_held_cash_queue_v1(uuid,jsonb,uuid,text,jsonb)','strata_direct_review_writer',
   '7147cc7aad17402eb5c772a1457f60c69d95a5e085098188ef5a1cbd8dd1c059',true,'p_input'),
 ('private.strata_direct_run_gate_v2(uuid,jsonb,uuid,text,text)','strata_direct_review_writer',
   '481a74359c4a67ee9dc27106c8cf75dbc32bf13b5ded860bcc47a774d231236f',true,'p_decision'),
 ('private.strata_champion_policy_gate_v2(uuid,jsonb,uuid,text,jsonb)','strata_champion_policy_writer',
   'ddf87e5c00dece1eb8d3935c318f6ed64000bfb300418b8a5cd99108405c8ac3',true,'p_input'),
 ('private.strata_direct_review_gate_v1(uuid,jsonb,uuid,text,text)','strata_direct_review_writer',
   '4a4eb5808e9e9e1997181b0d92852b935db5f7acbce990b29a39ea550028427a',false,'p_decision')
), gates AS (
 SELECT p.oid FROM target t JOIN pg_proc p ON p.oid=to_regprocedure(t.sig)
 JOIN principals w ON w.oid=p.proowner AND w.rolname=t.writer
 JOIN principals s ON s.rolname='strata_direct_review_service'
 WHERE p.prokind='f' AND p.prosecdef AND NOT p.proretset AND NOT p.proleakproof AND NOT p.proisstrict
  AND p.prolang=(SELECT oid FROM pg_language WHERE lanname='plpgsql')
  AND p.provolatile='v' AND p.proparallel='u' AND p.prorettype='jsonb'::regtype
  AND p.proargnames=ARRAY['p_custody','p_binding','p_subject','p_account',t.last_arg]
  AND p.proargmodes IS NULL AND p.pronargdefaults=0 AND p.provariadic=0
  AND cardinality(p.proconfig)=2 AND p.proconfig @> ARRAY['search_path=pg_catalog','row_security=on']
  AND encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')=t.digest
  AND NOT EXISTS(SELECT FROM pg_proc q WHERE q.proname=p.proname AND q.pronamespace=p.pronamespace AND q.oid<>p.oid)
  AND cardinality(p.proacl)=CASE WHEN t.caller THEN 2 ELSE 1 END
  AND (SELECT count(*) FROM aclexplode(p.proacl) a WHERE a.grantor=w.oid
      AND a.grantee IN (s.oid,w.oid) AND NOT a.is_grantable AND a.privilege_type='EXECUTE')=cardinality(p.proacl)
  AND has_function_privilege(s.oid,p.oid,'EXECUTE')=t.caller
  AND NOT EXISTS(SELECT FROM pg_roles bad WHERE NOT bad.rolsuper AND bad.oid NOT IN (w.oid,s.oid)
       AND has_function_privilege(bad.oid,p.oid,'EXECUTE'))
)
SELECT (SELECT count(*) FROM gates)=5 AND (SELECT count(*) FROM principals)=3
 AND NOT EXISTS(SELECT FROM principals r WHERE r.rolsuper OR r.rolinherit OR r.rolbypassrls OR r.rolcreaterole
    OR r.rolcreatedb OR r.rolreplication OR r.rolcanlogin<>(r.rolname='strata_direct_review_service')
    OR pg_has_role('postgres',r.oid,'SET') OR pg_has_role('postgres',r.oid,'USAGE')
    OR has_schema_privilege(r.oid,'private','CREATE') OR NOT has_schema_privilege(r.oid,'private','USAGE'))
 AND NOT EXISTS(SELECT FROM pg_auth_members m JOIN principals r ON r.oid IN (m.member,m.roleid)
   WHERE m.member<>'postgres'::regrole OR m.grantor<>10 OR NOT m.admin_option OR m.inherit_option OR m.set_option)
 AND EXISTS(SELECT FROM pg_auth_members WHERE roleid='strata_champion_policy_writer'::regrole
   AND member='postgres'::regrole AND grantor=10 AND admin_option AND NOT inherit_option AND NOT set_option)
 AND (SELECT count(*) FROM (VALUES
   ('private.strata_review_policy_guard()','27b621e70399b2881630961edc0a397441c1e8bd9bceb59742b6849224beb39a'),
   ('private.protect_direct_review_provenance_v1()','3398ebec02e04eb50091f195fcb7be27ede047c1b7afb0954aafa32249ce2fc9'),
   ('private.stopped_signer_guard_v1()','07cdc3015b2128a55d757d80517ce0ec57da45acf2bb1270c72aa5d59b9f39f6')
  ) pin(sig,digest) JOIN pg_proc p ON p.oid=to_regprocedure(pin.sig)
   WHERE p.proowner='postgres'::regrole AND NOT p.prosecdef AND p.proconfig=ARRAY['search_path=pg_catalog']
     AND encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')=pin.digest)=3 AS verified`;}

function verify(expected){return `DO $authority$
BEGIN
 IF (session_user='postgres' AND current_user=session_user AND current_setting('role')='none'
    AND current_database()='postgres' AND current_setting('search_path')='pg_catalog'
    AND current_setting('transaction_isolation')='read committed' AND current_setting('transaction_read_only')='off'
    AND current_setting('row_security')='on' AND current_setting('session_replication_role')='origin'
    AND current_setting('server_version_num')::int/10000=17 AND NOT pg_is_in_recovery()
    AND EXISTS(SELECT FROM pg_roles WHERE rolname=session_user AND rolcreaterole AND NOT rolsuper)
    AND EXISTS(SELECT FROM pg_roles WHERE oid=10 AND rolname='supabase_admin' AND rolsuper)
    AND (${profile(expected)})) IS NOT TRUE THEN RAISE EXCEPTION 'held_upgrade_profile_refused'; END IF;
END $authority$;`;}

// No slot or application rights survive a failed plan. Derive the local
// selector from the exact old slot rather than accepting an account ID.
const upgrade=`${verify(prior)}
DO $stopped$
DECLARE scoped_account text;
BEGIN
 IF NOT pg_try_advisory_xact_lock(72521347) OR NOT pg_try_advisory_xact_lock(1958371201,1)
 THEN RAISE EXCEPTION 'held_upgrade_busy'; END IF;
 SELECT a.id INTO STRICT scoped_account FROM private.strata_direct_review_custody_v1 c
 JOIN public.v13_production_account a ON a.id=c.account_id AND a.owner_user_id=c.owner_user_id
 JOIN private.kalshi_account_worker_lease w ON w.execution_account_id=a.id AND w.owner_user_id=a.owner_user_id
 JOIN public.v13_live_money_policy p ON p.execution_account_id=a.id AND p.id=a.policy_id
 JOIN private.strata_class_review_v2 r ON r.policy_id=p.id AND r.account_id=a.id AND r.owner_id=a.owner_user_id
 JOIN public.strata_configured_stake st ON st.execution_account_id=a.id
 WHERE c.id='${old}'::uuid AND c.revoked_at IS NULL AND c.configured_at<clock_timestamp()
   AND c.valid_until='${deadline}'::timestamptz AND c.valid_until>clock_timestamp()
   AND c.service_binding->>'issuerRevision'='${previousBuild}'
   AND encode(sha256(convert_to(c.service_binding::text,'UTF8')),'hex')='${oldDigest}'
   AND c.service_binding->>'mode'='OWNER_ONLY' AND NOT a.execution_enabled AND a.kill_switch
   AND a.reserved_micros=0 AND a.blocked_reason IS NULL AND a.owner_held_policy->>'name'='HOLD_TO_SETTLEMENT_V1'
   AND p.entry_limit_source='DIRECT_CHAMPION_IOC_V2:SCOUT=520000:CONFIRM=530000:NATIVE_ZERO=1'
   AND p.state='APPROVED' AND r.policy_hash=p.policy_hash AND NOT r.evidence?'stakeConsent'
   AND w.state='released' AND NOT w.arm_requested AND NOT w.account_kill
   AND NOT EXISTS(SELECT FROM private.strata_direct_review_custody_v1 WHERE id='${id}'::uuid)
   AND EXISTS(SELECT FROM private.strata_champion_clear_v2 f WHERE f.account_id=a.id)
 FOR UPDATE OF a,w,c NOWAIT FOR SHARE OF p,st NOWAIT;
 PERFORM set_config('strata.direct_review_account',scoped_account,true);
END $stopped$;
GRANT strata_champion_policy_writer TO postgres WITH SET TRUE, INHERIT FALSE;
GRANT CREATE ON SCHEMA private TO strata_champion_policy_writer;
SET LOCAL ROLE strata_champion_policy_writer;
CREATE OR REPLACE FUNCTION private.strata_held_stake_gate_v1(
 p_custody uuid,p_binding jsonb,p_subject uuid,p_account text,p_input jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET row_security=on
 AS $pinned_body$${body}$pinned_body$;
RESET ROLE;
REVOKE CREATE ON SCHEMA private FROM strata_champion_policy_writer;
REVOKE strata_champion_policy_writer FROM postgres;
${verify(next)}`;
const sql=plan.replace(/^BEGIN;$/m,'BEGIN ISOLATION LEVEL READ COMMITTED READ WRITE;')
 .replace('DO $bind$',()=>upgrade+'\nDO $bind$')
 .replace(/^COMMIT;$/m,()=>`SET LOCAL row_security=on;
${verify(next)}
SET CONSTRAINTS ALL IMMEDIATE;
DO $deadline$
BEGIN
 IF NOT EXISTS(SELECT FROM private.strata_direct_review_custody_v1 c
  WHERE c.id='${id}'::uuid AND c.account_id=current_setting('strata.direct_review_account')
   AND c.service_binding->>'issuerRevision'='${revision}' AND c.service_binding->>'issuerSourceDigest'='${source}'
   AND c.valid_until='${deadline}'::timestamptz AND c.valid_until>clock_timestamp() AND c.revoked_at IS NULL)
 THEN RAISE EXCEPTION 'held_upgrade_deadline_changed'; END IF;
END $deadline$;
${mode==='--commit'?'COMMIT;':'ROLLBACK;'}`);
process.stdout.write(sql);
