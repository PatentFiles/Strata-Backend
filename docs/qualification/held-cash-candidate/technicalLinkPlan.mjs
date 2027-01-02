// Offline operator plan for the already-installed active signed renewal profile.
// Arguments after the mode are direct-review-plan.mjs rebind's plus the
// separately reviewed expected PostgreSQL digest of the replacement binding.
// No URL, login, account selector or credentials are accepted here.
import {hash,read,prior,once,seal,successor} from './technicalLink.mjs';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const root=new URL('../../../',import.meta.url);
const at=file=>fileURLToPath(new URL(file,root));
const next='40781bd2e5ce040afa8ca2c8ba29ea99e0182977b357db823264201106addeef';
const previousBuild='d11830dda52cfde4f7b8a43e93f206ad71694ae9';
const packageDir='docs/qualification/held-cash-candidate/';
const planner='artifacts/api-server/scripts/direct-review-plan.mjs';
const dir='docs/qualification/';
const stake=dir+'held-cash-candidate/heldStakeIssue.fragment.sql';
const pins={
 [planner]:'00110b222313255e341900ad2bd08af3a904168f488b5b5d8aab450d5c17062c',
 [dir+'direct-review-rebind.sql']:'60c28bcddfd07db5cd1ada58c1e71fe2b549c0f9e75105136049587ff0151754',
 [dir+'direct-review-bind.sql']:'72e294d150e0f6f6d3f4c12c55be2ce9b8e052395faff1c2e4954e019d28c09a',
 [dir+'direct-review-install.sql']:'ec0195ebbb1911fd4b67482430c553cc1c6ab0fe969568e553a55895dd09588f',
 [dir+'direct-rounding-custody.sql']:'ba264a5cfcca6e18347d033d851350c3f305eee2d9476486f5b9ffeb26a1e078',
 [dir+'direct-rounding-review-audit.sql']:'4bd25a82e0ef683e02356d65c117082206726e10e22a539813b8939a7c48529d',
 [stake]:prior,
 [packageDir+'technicalLink.mjs']:'82d5245915311eed38421a3d90883e68ceb3fa4efe1bfbc1c94f29ecdfe57054',
 [packageDir+'technicalLink.fragment.sql']:'046e5668c00464ae9a2049609373488e5efdc64c6ea6168253a4c1f90015c60c',
 [packageDir+'technicalLink.check.sql']:'4eab50fc1f71ef295d76196300b809d1cb0e3081f165ae8da6bf538aa65253fa',
 [packageDir+'technicalLink.precondition.sql']:'cea9ce3a8d03dc0425476864b36b55145420abda62c5dad0d03005ed5c618372',
 [packageDir+'technicalLink.guards.sql']:'ae9bc67155e8af9419e7a43ecbabab180a332eb2e1aad113f9eb7414ee0e0961',
 [packageDir+'technicalLink.schema.sql']:'aa4d507e9c6ed36629204d507c6dca3c0712824f4237c98ac766246933ace202'
};
const [mode,...args]=process.argv.slice(2);
const [revision,source,id,until,old,oldDigest,deadline,targetDigest]=args;
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
if(!['--rollback','--commit'].includes(mode)||args.length!==8||until!==deadline||id===old||
 !uuid.test(old)||!uuid.test(id)||!/^[a-f0-9]{40}$/.test(revision)||revision===previousBuild||
 targetDigest===oldDigest||![source,oldDigest,targetDigest].every(x=>/^[a-f0-9]{64}$/.test(x))||
 !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(until)||!Number.isFinite(Date.parse(until))||
 new Date(until).toISOString()!==until)throw Error('expected --rollback or --commit and seven exact rebind parameters + independent target digest');
const checked=path=>{
 const s=readFileSync(at(path),'utf8');
 if(hash(s)!==pins[path])throw Error('unreviewed_upgrade_input: '+path);
 return s;
};
const body=successor();
if(hash(body)!==next)throw Error('unexpected_successor');
for(const path of Object.keys(pins))checked(path);
let plan=execFileSync(process.execPath,[at(planner),'rebind',...args.slice(0,7)],
 {encoding:'utf8',env:{},stdio:['ignore','pipe','ignore'],timeout:5000});
if(plan.match(/^BEGIN;$/gm)?.length!==1||plan.match(/^COMMIT;$/gm)?.length!==1||
 plan.split('DO $bind$').length!==2||plan.includes('@@')||!plan.includes(prior)||
 !plan.includes('custody_rebind_unverified_class_history')||!plan.includes('custody_replacement_unverified')||
 body.includes('$pinned_body$'))throw Error('unexpected_rebind_plan');

// Take all unprivileged inputs from the locked account, never the client.
// This operation is deliberately limited to an unused, still-live signed
// terminal. Lost acknowledgements require inspection, never a second write.
const fields=[
   'row_data.owner',
   'target',
   'old_slot',
   'previous.service_binding',
   'terms.policy_hash',
   'terms.configured_stake_cents',
   'terms.revision',
   'terms.owner_control_epoch',
   'terms.decision',
   'old_deadline',
   'slot',
   'deadline',
   '(binding->>\'issuerRevision\')',
   '(binding->>\'issuerSourceDigest\')',
   'old_digest',
   'binding',
   'terms.original_decision',
   'terms.account_revision',
   'terms.fencing_token',
   'row_data.execution',
   'row_data.verification',
   'old_slot',
   `'${targetDigest}'`
];
const check=read('technicalLink.precondition.sql').split('WITH input AS MATERIALIZED (')[1];
const predicate=('WITH input AS MATERIALIZED ('+check.trimEnd().slice(0,-1))
 .replace(/\$(\d+)/g,(_,k)=>{ if(!fields[k-1])throw Error('bad_parameter');return fields[k-1] });
const guarded=`
    IF first_install OR previous.revoked_at IS NOT NULL OR previous.valid_until<=clock_timestamp()
      THEN RAISE EXCEPTION 'signed_old_slot_required'; END IF;
    DECLARE terms record;
    BEGIN
      SELECT p.policy_hash,s.configured_stake_cents,s.revision,a.owner_control_epoch,r.decision,
        orig.decision AS original_decision,a.revision AS account_revision,w.fencing_token
      INTO STRICT terms FROM public.v13_production_account a
      JOIN private.kalshi_account_worker_lease w ON w.execution_account_id=a.id
      JOIN public.strata_configured_stake s ON s.execution_account_id=a.id
      JOIN public.v13_live_money_policy p ON p.id=a.policy_id AND p.execution_account_id=a.id
      JOIN private.strata_class_review_v2 r ON r.account_id=a.id AND r.policy_id=p.id
      JOIN private.strata_class_review_v2 orig ON orig.account_id=a.id AND orig.policy_id=r.predecessor
      WHERE a.id=target AND a.owner_user_id=row_data.owner;
      IF (SELECT historical_match AND authority='NONE' FROM (
${predicate}
      ) verified) IS NOT TRUE THEN RAISE EXCEPTION 'custody_rebind_unverified_class_history'; END IF;
    END;
    renewal_started:=previous.configured_at;
    IF NOT first_install THEN
`;
const start=plan.indexOf('    renewal_started:=previous.configured_at;');
const end=plan.indexOf('      IF EXISTS(SELECT FROM private.strata_owner_sha_approvals',start);
if(start<0||end<=start)throw Error('unknown_custody_template');
plan=once(plan,plan.slice(start,end),guarded);
const stamp=seal('slot','target','row_data.owner','binding');
const complete="THEN RAISE EXCEPTION 'custody_replacement_unverified'; END IF;";
plan=once(plan,complete,complete+`
    INSERT INTO private.strata_held_renewal_link_v1(digest)
${stamp};
    IF NOT FOUND OR (SELECT count(*) FROM private.strata_held_renewal_link_v1)<>1
       OR NOT EXISTS(SELECT FROM private.strata_held_renewal_link_v1 l WHERE l.digest=(
${stamp}
       )) THEN RAISE EXCEPTION 'technical_link_unverified'; END IF;`);
const acl=read('technicalLink.check.sql');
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
    AND (${profile(expected)})
    AND (${expected===next?acl:"to_regclass('private.strata_held_renewal_link_v1') IS NULL"})) IS NOT TRUE THEN RAISE EXCEPTION 'held_upgrade_profile_refused'; END IF;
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
   AND p.state='APPROVED' AND r.policy_hash=p.policy_hash AND r.evidence?'stakeConsent'
   AND w.state='released' AND NOT w.arm_requested AND NOT w.account_kill
   AND NOT EXISTS(SELECT FROM private.strata_direct_review_custody_v1 WHERE id='${id}'::uuid)
   AND EXISTS(SELECT FROM private.strata_champion_clear_v2 f WHERE f.account_id=a.id)
 FOR UPDATE OF a,w,c NOWAIT FOR SHARE OF p,st NOWAIT;
 IF NOT pg_try_advisory_xact_lock(hashtextextended('held-cash:'||scoped_account,0))
 THEN RAISE EXCEPTION 'held_queue_busy'; END IF;
 -- The old private issuer must be drained before changing the release.
 PERFORM pg_stat_clear_snapshot();
 IF EXISTS(SELECT FROM pg_stat_activity WHERE usename='strata_direct_review_service')
 THEN RAISE EXCEPTION 'held_issuer_not_drained'; END IF;
 LOCK TABLE private.strata_held_cash_request_v1 IN ACCESS EXCLUSIVE MODE NOWAIT;
 LOCK TABLE private.stopped_prepare_ready_v1,private.stopped_prepare_v1,
   private.stopped_signer_boot_v1,private.stopped_signer_request_v1,
   private.stopped_signer_observation_v1,private.stopped_signer_claim_v1,
   private.stopped_signer_consumed_v1 IN SHARE MODE NOWAIT;
 IF (${read('technicalLink.guards.sql').trimEnd().slice(0,-1)}) IS NOT TRUE
 THEN RAISE EXCEPTION 'held_signed_provenance_changed'; END IF;
 PERFORM set_config('strata.direct_review_account',scoped_account,true);
END $stopped$;
${read('technicalLink.schema.sql')}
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
 PERFORM pg_stat_clear_snapshot();
 IF EXISTS(SELECT FROM pg_stat_activity WHERE usename='strata_direct_review_service')
 THEN RAISE EXCEPTION 'held_issuer_not_drained'; END IF;
 IF NOT EXISTS(SELECT FROM private.strata_direct_review_custody_v1 c
  WHERE c.id='${id}'::uuid AND c.account_id=current_setting('strata.direct_review_account')
   AND c.service_binding->>'issuerRevision'='${revision}' AND c.service_binding->>'issuerSourceDigest'='${source}'
   AND encode(sha256(convert_to(c.service_binding::text,'UTF8')),'hex')='${targetDigest}'
   AND c.valid_until='${deadline}'::timestamptz AND c.valid_until>clock_timestamp() AND c.revoked_at IS NULL)
 THEN RAISE EXCEPTION 'held_upgrade_deadline_changed'; END IF;
END $deadline$;
${mode==='--commit'?'COMMIT;':'ROLLBACK;'}`);
process.stdout.write(sql);
