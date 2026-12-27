// Deterministic SQL for a separately reviewed, stopped maintenance transaction.
// No connection, commit, enrollment or user data is supplied by this module.
import { createHash } from 'node:crypto';

const reviewed = {
 'heldRecross.fragment.sql':'81dc8755d7e6d30e1c99135159538f30474bb0ecad69c2321e259edde0bde0e0',
 'heldTarget.fragment.sql':'c154fccbae81177d6701f6eff308bb0dc3d0cbb7bcb5363a98bcc0694f90c21d',
 'heldPolicy.fragment.sql':'aba2f1fa643e395773f71b84dc0ed49b2c05ca15430a2df2ec12a0164b4bdfe5',
 'heldWriters.fragment.sql':'a67bdeb78d51a3676f7dd55ec9e82037952b9386b7b779204999e3824e5bc0e8',
 'heldStakeIssue.fragment.sql':'58077280fa6bf2f1cbaa639f0ce37ae026b5bb9ecda94873b2e30bef63025377',
 'run-binding.fragment.sql':'481a74359c4a67ee9dc27106c8cf75dbc32bf13b5ded860bcc47a774d231236f',
} as const;

export function heldMigration(read:(file:string)=>string):string {
 function checked(file:keyof typeof reviewed){
   const body=read(file);
   if(createHash('sha256').update(body).digest('hex')!==reviewed[file]||body.includes('$pinned_body$'))
     throw Error('unreviewed_held_migration_input: '+file);
   return body;
 }
 const save='private.strata_held_stake_gate_v1(uuid,jsonb,uuid,text,jsonb)';
 const run='private.strata_direct_run_gate_v2(uuid,jsonb,uuid,text,text)';
 const owner='strata_champion_policy_writer';
 const writer='strata_direct_review_writer';
 const service='strata_direct_review_service';
 return [
   checked('heldTarget.fragment.sql'),
   checked('heldPolicy.fragment.sql'),
   checked('heldWriters.fragment.sql'),
   `DO $owned$
    BEGIN
     IF session_user='postgres' THEN
       IF pg_has_role(current_user,'${owner}','SET') OR pg_has_role(current_user,'${owner}','USAGE')
        OR pg_has_role(current_user,'${writer}','SET') OR pg_has_role(current_user,'${writer}','USAGE')
       THEN RAISE EXCEPTION 'held_unexpected_membership'; END IF;
       GRANT ${owner},${writer} TO postgres WITH SET TRUE, INHERIT FALSE;
     END IF;
    END $owned$;
    GRANT CREATE ON SCHEMA private TO ${owner},${writer};
    CREATE FUNCTION private.strata_held_stake_gate_v1(
      p_custody uuid,p_binding jsonb,p_subject uuid,p_account text,p_input jsonb
    ) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET row_security=on
      AS $pinned_body$${checked('heldStakeIssue.fragment.sql')}$pinned_body$;
    REVOKE ALL ON FUNCTION ${save} FROM PUBLIC,anon,authenticated,service_role,strata_api_runtime,${service};
    ALTER FUNCTION ${save} OWNER TO ${owner};
    REVOKE CREATE ON SCHEMA private FROM ${owner};
    SET LOCAL ROLE ${owner};
    GRANT EXECUTE ON FUNCTION ${save} TO ${service};
    RESET ROLE;
    SET LOCAL ROLE ${writer};
    CREATE OR REPLACE FUNCTION private.strata_direct_run_gate_v2(
      p_custody uuid,p_binding jsonb,p_subject uuid,p_account text,p_decision text
    ) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET row_security=on
      AS $pinned_body$${checked('run-binding.fragment.sql')}$pinned_body$;
    RESET ROLE;
    REVOKE CREATE ON SCHEMA private FROM ${writer};
    DO $verify$
    BEGIN
     IF session_user='postgres' THEN
       REVOKE ${owner},${writer} FROM postgres;
       IF pg_has_role(current_user,'${owner}','SET') OR pg_has_role(current_user,'${owner}','USAGE')
        OR pg_has_role(current_user,'${writer}','SET') OR pg_has_role(current_user,'${writer}','USAGE')
       THEN RAISE EXCEPTION 'held_membership_cleanup_failed'; END IF;
     END IF;
     IF current_user<>session_user OR current_setting('role')<>'none' OR
       (SELECT count(*) FROM (VALUES
         ('${save}'::regprocedure,'${owner}'::regrole,'${reviewed['heldStakeIssue.fragment.sql']}'),
         ('${run}'::regprocedure,'${writer}'::regrole,'${reviewed['run-binding.fragment.sql']}')
         ) AS gate(fn,who,digest) JOIN pg_proc p ON p.oid=gate.fn AND p.proowner=gate.who
         WHERE p.prosecdef AND cardinality(p.proconfig)=2 AND p.proconfig @> ARRAY['search_path=pg_catalog','row_security=on']
           AND encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')=gate.digest
           AND NOT has_schema_privilege(p.proowner,'private','CREATE')
           AND has_function_privilege('${service}',p.oid,'EXECUTE')
           AND NOT has_function_privilege('${service}',p.oid,'EXECUTE WITH GRANT OPTION')
           AND NOT EXISTS(SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
            WHERE a.grantee NOT IN (p.proowner,'${service}'::regrole))
           AND NOT EXISTS(SELECT FROM pg_roles r WHERE r.rolname IN ('anon','authenticated','service_role','strata_api_runtime')
             AND has_function_privilege(r.oid,p.oid,'EXECUTE')))<>2
       OR NOT EXISTS(SELECT FROM pg_proc c CROSS JOIN pg_proc g
         WHERE c.oid='private.strata_champion_policy_gate_v2(uuid,jsonb,uuid,text,jsonb)'::regprocedure
           AND g.oid='private.strata_review_policy_guard()'::regprocedure AND NOT g.prosecdef
           AND (encode(sha256(convert_to(c.prosrc,'UTF8')),'hex'),encode(sha256(convert_to(g.prosrc,'UTF8')),'hex')) IN
           (('ddf87e5c00dece1eb8d3935c318f6ed64000bfb300418b8a5cd99108405c8ac3','27b621e70399b2881630961edc0a397441c1e8bd9bceb59742b6849224beb39a'),
            ('5452061ee7d6ff89670ca33f5834ea88ef4e5fd2c22a8f86e7408d9d5eec3f35','aaf959daaede5b07a2142a6c079e3ffdadf074a515de1e278d40eceea0250729')))
     THEN RAISE EXCEPTION 'held_gate_verification_failed'; END IF;
    END $verify$;`,
   checked('heldRecross.fragment.sql')
 ].join('\n');
}
