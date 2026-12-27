import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';

// The opt-in is not execution authority. The API launcher derives the pin
// only from the verified image. Reject stale or conflicting manual pins.
const prerequisites=[
 ['STRATA_DIRECT_CHAMPION_IOC_V2_SHA','STRATA_DIRECT_CHAMPION_IOC_V2_ENABLED'],
 ['STRATA_DIRECT_FIRST_READ_BATCH_SHA','STRATA_DIRECT_FIRST_READ_BATCH_ENABLED'],
 ['STRATA_NATIVE_ZERO_RECROSS_SHA','STRATA_NATIVE_ZERO_RECROSS_ENABLED'],
 ['STRATA_DIRECT_PRECISION_RELEASE_SHA','STRATA_DIRECT_PRECISION_ENABLED'],
 ['STRATA_DIRECT_OWNER_RUN_SHA','STRATA_DIRECT_OWNER_RUN_ENABLED'],
 ['STRATA_LIVE_BRTI_SHA','STRATA_LIVE_BRTI_ENABLED'],
];

export function heldWorkerSelected(env,role){
 const enabled=env.STRATA_DIRECT_HELD_CASH_ENABLED;
 assert.ok(enabled===undefined||enabled==='false'||enabled==='true');
 const pin=env.STRATA_DIRECT_HELD_CASH_SHA;
 if(enabled!=='true'){
  assert.equal(pin,undefined);
  return false;
 }
 assert.ok(role==='CHAMPION'||role==='QUALIFICATION');
 assert.equal(env.STRATA_EXECUTION_RUNTIME_ROLE,role);
 assert.equal(env.NODE_ENV,'production');
 const sha=env.RAILWAY_GIT_COMMIT_SHA;
 assert.match(sha??'',/^[a-f0-9]{40}$/);
 if(pin!==undefined)assert.equal(pin,sha);
 if(role==='CHAMPION'){
  assert.equal(env.RAILWAY_GIT_BRANCH,'main');
  for(const [key,flag] of prerequisites){
   assert.equal(env[key],sha);
   assert.equal(env[flag],'true');
  }
 }else{
  // Qualification validates the same schema without starting any workers,
  // minting runtime pins or requiring execution-only switches to be enabled.
  for(const [key] of prerequisites)if(env[key]!==undefined)assert.equal(env[key],sha);
  for(const flag of ['STRATA_CHAMPION_FRESH_AFTER_REFUSAL_ENABLED','STRATA_CHAMPION_RECROSS_READ_BATCH_ENABLED'])
   assert.ok(env[flag]===undefined||env[flag]==='false');
 }
 return true;
}

// Selecting a schema by existence alone never passes readiness. Confirm the
// exact signature and absence of overloads, then check its entire profile
// using the same restricted session and repeatable-read snapshot.
export async function heldSchemaInstalled(client){
 await client.query('SET LOCAL search_path=pg_catalog');
 const {rows}=await client.query(`SELECT count(*)::integer AS variants,
  count(*) FILTER (WHERE p.oid IN (
   pg_catalog.to_regprocedure('private.strata_held_stake_gate_v1(uuid,jsonb,uuid,text,jsonb)'),
   pg_catalog.to_regprocedure('private.strata_held_cash_queue_v1(uuid,jsonb,uuid,text,jsonb)')))::integer AS expected
  FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
  WHERE n.nspname='private' AND p.proname IN ('strata_held_stake_gate_v1','strata_held_cash_queue_v1')`);
 assert.equal(rows.length,1);
 if(rows[0]?.variants===0){assert.deepEqual(rows,[{variants:0,expected:0}]);return false;}
 assert.deepEqual(rows,[{variants:2,expected:2}]);
 return true;
}

export function verifiedWorkerManifest(revision){
 const manifest=JSON.parse(readFileSync(new URL('../artifacts/api-server/dist/build-manifest.json',import.meta.url),'utf8'));
 assert.equal(manifest.version,'STRATA_BUILD_V1');assert.equal(manifest.executionAuthority,'NONE');
 assert.equal(manifest.revision,revision);assert.equal(manifest.dirty,false);assert.equal(manifest.provenance,'git-at-build');
 assert.match(manifest.tree,/^[a-f0-9]{40}$/);assert.match(manifest.sourceSha256,/^[a-f0-9]{64}$/);
 return manifest;
}

// This exact PG17 profile includes the original native and refusal predicates
// with the paired guard pins, the run and policy checks, and the two held checks.
const profileDigest='bdc921c5d62d2c131fa9ac8ef21fc867248088c72f19d9d147f29de8a8892422';
const expected={
 worker_isolated:true,issuer_scoped:true,binding_guarded:true,worker_cannot_issue:true,
 receipt_read_only:true,policy_gate_pinned:true,held_gate_pinned:true,held_policy_guarded:true,
 restricted_login:true,registry_read_only:true,issuer_pins:true,registration_guards:true,
 class_refusal_access:true,class_refusal_guards:true,class_refusal_uniqueness:true,
};

// Use the same restricted READ ONLY transaction as the caller's role proof.
// Keep its shorter statement timeout and the Champion catalog search path.
export async function checkHeldWorker(client){
 const sql=readFileSync(new URL('../docs/qualification/held-cash-candidate/heldWorkerPreflight.sql',import.meta.url),'utf8');
 assert.equal(createHash('sha256').update(sql).digest('hex'),profileDigest);
 await client.query('SET LOCAL search_path=pg_catalog');
 await client.query("SET LOCAL lock_timeout='2s'");
 // Reading scoped observations does not confer authority to request them.
 // Check the queue separately from the original fifteen pinned worker checks.
 const queue=await client.query(`WITH reachable AS (
   SELECT oid FROM pg_roles WHERE pg_has_role(session_user,oid,'SET')
  )
  SELECT EXISTS(SELECT FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang
   WHERE p.oid='private.strata_held_cash_queue_v1(uuid,jsonb,uuid,text,jsonb)'::regprocedure
    AND l.lanname='plpgsql' AND p.prokind='f' AND p.prosecdef AND NOT p.proretset
    AND p.proowner='strata_direct_review_writer'::regrole AND p.prorettype='jsonb'::regtype
    AND p.proconfig @> ARRAY['search_path=pg_catalog','row_security=on'] AND cardinality(p.proconfig)=2
    AND encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')='7147cc7aad17402eb5c772a1457f60c69d95a5e085098188ef5a1cbd8dd1c059'
    AND has_function_privilege('strata_direct_review_service',p.oid,'EXECUTE')
    AND NOT EXISTS(SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
     WHERE a.grantee<>p.proowner AND (a.grantee<>'strata_direct_review_service'::regrole
       OR a.is_grantable OR a.grantor<>p.proowner OR a.privilege_type<>'EXECUTE'))
    AND NOT EXISTS(SELECT FROM reachable r WHERE has_function_privilege(r.oid,p.oid,'EXECUTE'))
   ) AS queue_isolated`);
 assert.deepEqual(queue.rows,[{queue_isolated:true}]);
 const result=await client.query(sql);
 assert.equal(result.command,'SELECT');
 assert.deepEqual(result.fields.map(field=>field.name),Object.keys(expected));
 assert.deepEqual(result.rows,[expected]);
 return result.rows[0];
}
