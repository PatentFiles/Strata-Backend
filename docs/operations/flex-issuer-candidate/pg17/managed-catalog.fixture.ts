import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import type {Client} from "pg";

import {matchesPrivateEvidenceBuild,privateEvidenceContract} from '../../../../artifacts/api-server/src/direct-review/savedTermsPrivateBuild';
import {retainedDiagnostic,policyDigest} from '../../../../artifacts/api-server/src/lib/strata/directRoundingReviewEvidence';
import {stagedService} from '../../../../artifacts/api-server/src/direct-review/stagedService';

export async function privateBuildDenials(setup:Client){
 const sha='a'.repeat(40), tree='b'.repeat(40), issuer='d'.repeat(64);
 const custodyId='22222222-2222-4222-8222-222222222222';
 const b={version:'STRATA_BUILD_V1',revision:sha,tree,dirty:false,provenance:'git-at-build',
    sourceSha256:issuer,sourceFiles:1,digestPolicy:'sha256-path-length-lf-v1',executionAuthority:'NONE'} as const;
 const scope={tree,custodyId,backendDigest:'c'.repeat(64),binding:{...stagedService,mode:'OWNER_ONLY',
    issuerRevision:sha,issuerSourceDigest:issuer,diagnostic:retainedDiagnostic,documentationPolicyDigest:policyDigest}};
 const env={NODE_ENV:'production',RAILWAY_GIT_REPO_OWNER:'PatentFiles',RAILWAY_GIT_REPO_NAME:'Strata-Backend',
    RAILWAY_GIT_COMMIT_SHA:sha,RAILWAY_GIT_BRANCH:'main',RAILWAY_DEPLOYMENT_ID:'33333333-3333-4333-8333-333333333333',
    RAILWAY_SERVICE_ID:stagedService.serviceId,RAILWAY_PROJECT_ID:stagedService.projectId,
    RAILWAY_ENVIRONMENT_ID:stagedService.environmentId,STRATA_DIRECT_REVIEW_CUSTODY_ID:custodyId,
    STRATA_DIRECT_OWNER_REVIEW_ENABLED:'true',LIVE_EXECUTION_ENABLED:'false',
    V13_PRODUCTION_EXECUTION_ENABLED:'false',FORWARD_TEST_PRODUCTION_WORKER_ENABLED:'false'};
 // Standalone shape test only. No real service or proof of provider identity.
 assert.equal(matchesPrivateEvidenceBuild(scope,b,env),true);
 assert.equal(privateEvidenceContract(scope),null);
 const binding = (await setup.query('SELECT $1::jsonb AS binding',[scope.binding])).rows[0].binding;
 assert.notEqual(JSON.stringify(binding.diagnostic),JSON.stringify(scope.binding.diagnostic));
 assert.equal(matchesPrivateEvidenceBuild({...scope,binding},b,env),true);
 const missing={...binding.diagnostic};
 delete missing.receiptDigest;
 for (const diagnostic of [missing,{...binding.diagnostic,extra:true},
     {...binding.diagnostic,observedAtMs:String(binding.diagnostic.observedAtMs)},
     {...binding.diagnostic,receiptDigest:'e'.repeat(64)}]) {
   assert.equal(matchesPrivateEvidenceBuild({...scope,binding:{...binding,diagnostic}},b,env),false);
 }
 for (const k of Object.keys(env))assert.equal(matchesPrivateEvidenceBuild(scope,b,{...env,[k]:'wrong'}),false);
 for(const k of ['DATABASE_URL','PGHOST','KALSHI_API_KEY_ID','NODE_OPTIONS'])
   assert.equal(matchesPrivateEvidenceBuild(scope,b,{...env,[k]:''}),false);
 for(const k of Object.keys(scope.binding))
   assert.equal(matchesPrivateEvidenceBuild({...scope,binding:{...scope.binding,[k]:'wrong'}},b,env),false);
 assert.equal(matchesPrivateEvidenceBuild({...scope,backendDigest:issuer},b,env),false);
 assert.equal(matchesPrivateEvidenceBuild(scope,{...b,dirty:null},env),false);
 assert.equal(matchesPrivateEvidenceBuild(scope,{...b,tree:sha},env),false);
}

type Connect = (role: string) => Promise<Client>;

// This initializer runs only inside saved-port.sh's fresh TCP-disabled cluster.
// Use separate real logins. No SET ROLE, production connection or copied grants.
export async function managedBootstrap(isolated: Connect, host: string) {
 const admin = await isolated('supabase_admin');
 assert.match(host,/^\/private\/tmp\/flex611\.[A-Za-z0-9]{8}$/);
 assert.deepEqual((await admin.query(`SELECT current_setting('listen_addresses')=''
  AND current_setting('unix_socket_directories')=$1 AND current_user='supabase_admin'
  AND current_user::regrole::oid=10 AND inet_client_addr() IS NULL AND inet_server_addr() IS NULL
  AND NOT EXISTS(SELECT FROM pg_roles WHERE rolname IN ('postgres','fixture_setup')) AS ok`,[host])).rows,[{ok:true}]);
 await admin.query('CREATE ROLE fixture_setup LOGIN SUPERUSER; CREATE ROLE postgres LOGIN CREATEROLE NOSUPERUSER NOINHERIT;');
 return isolated('postgres');
}

export async function installAsManagedCreator(creator:Client, sql:string) {
 const defs=sql.match(/^CREATE ROLE strata_saved_terms_(reader|sealer|submit|writer)_v1 (?:NO)?LOGIN NOINHERIT;$/gm);
 assert.equal(defs?.length,2);
 for(const ddl of defs!){
  await creator.query(ddl);
  sql=sql.replace(ddl,'');
 }
 return sql;
}

export async function exposeOriginalTriggers(setup:Client,creator:Client) {
 const source=readFileSync('lib/db/drizzle/0046_strata_direct_entry_source.sql','utf8');
 const triggers=[...source.matchAll(/CREATE FUNCTION public\.strata_(?:direct_source|intent_source)_immutable\(\) RETURNS trigger\n[^]*?END \$\$;/g)].map(x=>x[0]);
 assert.equal(triggers.length,2);
 const edges=(await setup.query(`SELECT count(*)::int n,bool_and(m.grantor=10 AND m.member='postgres'::regrole
    AND m.admin_option AND NOT m.set_option AND NOT m.inherit_option) AS admin_only
   FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.roleid WHERE r.rolname LIKE 'strata_saved_terms_%'`)).rows;
 assert.deepEqual(edges,[{n:4,admin_only:true}]);
 await setup.query('GRANT USAGE ON SCHEMA public TO PUBLIC; GRANT CREATE ON SCHEMA public TO postgres;');
 await creator.query(triggers.join('\n'));
 await setup.query('REVOKE CREATE ON SCHEMA public FROM postgres');
 assert.deepEqual((await setup.query(`SELECT count(*)::int n FROM pg_proc p
  WHERE p.oid IN ('public.strata_direct_source_immutable()'::regprocedure,
   'public.strata_intent_source_immutable()'::regprocedure) AND p.proowner='postgres'::regrole
  AND has_function_privilege('strata_saved_terms_reader_v1',p.oid,'EXECUTE')
  AND has_function_privilege('strata_saved_terms_submit_v1',p.oid,'EXECUTE')`)).rows,[{n:2}]);
}

export async function checkDrift(setup:Client, refused:(label:string)=>Promise<void>, role:'submit'|'reader'){
 const user='strata_saved_terms_'+role+'_v1';
 const writer='strata_saved_terms_'+(role==='submit'?'writer':'sealer')+'_v1';
 const trig='public.strata_direct_source_immutable()';
 const other='public.strata_intent_source_immutable()';
 const ddl=(await setup.query("SELECT pg_get_functiondef($1::regprocedure) AS src",[trig])).rows[0].src;
 const changed=ddl.replace('direct_source_immutable\';','different_body\';');
 assert.notEqual(ddl,changed);
 for(const [mutate,restore,name] of [
   ["CREATE FUNCTION public.extra() RETURNS int LANGUAGE sql AS 'SELECT 1'",'DROP FUNCTION public.extra()','extra_public_routine'],
   ['REVOKE EXECUTE ON FUNCTION '+other+' FROM PUBLIC','GRANT EXECUTE ON FUNCTION '+other+' TO PUBLIC','missing_managed_trigger'],
   ['ALTER FUNCTION '+trig+' SECURITY DEFINER','ALTER FUNCTION '+trig+' SECURITY INVOKER','trigger_identity'],
   [changed,ddl,'changed_immutable_source'],
   ['ALTER FUNCTION '+other+' RESET search_path','ALTER FUNCTION '+other+' SET search_path=pg_catalog','trigger_config'],
   ['GRANT EXECUTE ON FUNCTION '+trig+' TO '+user,'REVOKE EXECUTE ON FUNCTION '+trig+' FROM '+user,'direct_instead_of_public'],
   ['GRANT '+writer+' TO '+user,'REVOKE '+writer+' FROM '+user,'member_of_writer'],
   ['GRANT '+user+' TO fixture_direct WITH INHERIT FALSE, SET FALSE','REVOKE '+user+' FROM fixture_direct','additional_member'],
   ['GRANT '+writer+' TO postgres WITH SET TRUE','GRANT '+writer+' TO postgres WITH SET FALSE','can_set_writer'],
   ['GRANT '+user+' TO postgres WITH INHERIT TRUE','GRANT '+user+' TO postgres WITH INHERIT FALSE','can_inherit_login'],
   ['GRANT TRIGGER ON public.v13_production_account TO '+user,'REVOKE TRIGGER ON public.v13_production_account FROM '+user,'trigger_right'],
 ] as const){
  await setup.query(mutate);
  try {await refused(role+'_'+name);} finally {await setup.query(restore);}
 }
}
