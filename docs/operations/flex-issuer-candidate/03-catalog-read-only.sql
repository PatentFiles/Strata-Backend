-- Run bounded SELECT only; never issue an approval. Report true/false per gate.
WITH names(n) AS (VALUES ('private.strata_champion_flex_staged_receipt_v3'),
 ('private.strata_champion_flex_transition_v3'),('private.strata_champion_flex_ready_v3'),
 ('private.strata_champion_flex_active_run_v3')),
 t AS (SELECT c.* FROM names JOIN pg_catalog.pg_class c ON c.oid=pg_catalog.to_regclass(n)),
 role_shell AS (SELECT * FROM pg_catalog.pg_roles WHERE rolname IN ('strata_direct_flex_run_service','strata_champion_flex_run_issuer'))
SELECT (SELECT count(*) FROM t)=4 AS all_tables_installed,
 COALESCE((SELECT bool_and(relrowsecurity AND relforcerowsecurity) FROM t),false) AS forced_rls,
 (SELECT count(*) FROM t)=4 AND NOT EXISTS(SELECT FROM t JOIN pg_catalog.pg_policy p ON p.polrelid=t.oid) AS no_row_policies,
 (SELECT count(*) FROM t)=4 AND NOT EXISTS(SELECT FROM t CROSS JOIN LATERAL pg_catalog.aclexplode(t.relacl) a WHERE a.grantee<>t.relowner)
   AND NOT EXISTS(SELECT FROM t JOIN pg_catalog.pg_attribute v ON v.attrelid=t.oid CROSS JOIN LATERAL pg_catalog.aclexplode(v.attacl) a
     WHERE a.grantee<>t.relowner) AS no_effective_non_owner_acl,
 EXISTS(SELECT FROM pg_constraint c WHERE c.conrelid=to_regclass('private.strata_champion_flex_active_run_v3') AND c.convalidated
   AND c.conname='flex_active_installed_inert' AND pg_get_expr(c.conbin,c.conrelid)='(execution_authority IS FALSE)') AS hard_inert,
 to_regprocedure('private.strata_flex_owner_run_issue_v3(uuid,uuid,text,bigint,text,jsonb)') IS NULL AS no_issuance_function,
 NOT EXISTS(SELECT FROM role_shell) AS no_flex_roles_created,
 EXISTS(SELECT FROM pg_catalog.pg_constraint c WHERE c.conrelid='public.v13_live_money_policy'::regclass
   AND c.conname='v13_live_money_policy_entry_mode_check' AND c.convalidated AND pg_get_expr(c.conbin,c.conrelid) LIKE '%DIRECT_CHAMPION_IOC_V2:%'
   AND pg_get_expr(c.conbin,c.conrelid) NOT LIKE '%DIRECT_CHAMPION_FLEX_ALL_IN_V1%') AS v2_policy_guard_unexpanded;
