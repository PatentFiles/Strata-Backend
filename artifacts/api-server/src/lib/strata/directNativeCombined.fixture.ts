import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import type {Pool} from "@workspace/db";
import {createDirectRoundingRegistry,DIRECT_ROUNDING_AUTHORITY_SQL} from "./directRoundingRegistry";
import {policyDigest,retainedDiagnostic} from "./directRoundingReviewEvidence";

const registry="private.strata_direct_rounding_authority";
const gate="private.strata_direct_review_gate_v1(uuid,jsonb,uuid,text,text)";
const sql=(name:string)=>readFileSync("../../docs/qualification/"+name+".sql","utf8");

function disposable() {
  assert.equal(process.env.STRATA_OFFLINE_ORDERS_DISABLED,"true");
  assert.equal(process.env.DATABASE_URL,process.env.V13_DISPOSABLE_DATABASE_URL);
  assert.match(process.env.DATABASE_URL??"",/^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/);
}

// The approval tables stay empty. The issuer has no custody or writer access.
export async function checkCombinedDatabase(setup:Pool,worker:Pool,owner:string,account:string) {
  disposable();
  assert.equal(account,"full-schema-synthetic");
  await setup.query(sql("direct-rounding-review-audit"));
  await setup.query(`CREATE ROLE strata_direct_review_service LOGIN NOINHERIT;
    CREATE ROLE strata_direct_review_writer NOLOGIN NOINHERIT;
    GRANT SELECT ON private.strata_direct_rounding_authority TO strata_api_runtime;
    CREATE POLICY fixture_registry_read ON private.strata_direct_rounding_authority
      FOR SELECT TO strata_api_runtime USING(true)`);
  await setup.query(sql("direct-rounding-custody"));
  await setup.query(`GRANT USAGE ON SCHEMA private TO strata_direct_review_service;
    GRANT EXECUTE ON FUNCTION ${gate} TO strata_direct_review_service`);
  const inspect=async(pool:Pool)=>{
    const client=await pool.connect();
    try{
      await client.query("BEGIN READ ONLY");
      return (await client.query(sql("direct-native-worker-preflight"))).rows[0];
    }finally{await client.query("ROLLBACK");client.release();}
  };
  assert.equal((await inspect(setup)).restricted_login,false);
  assert.deepEqual(await inspect(worker),{
    restricted_login:true,registry_read_only:true,issuer_pins:true,registration_guards:true,
  });
  const {rows:[role]}=await worker.query(`SELECT
    pg_has_role(session_user,'strata_direct_review_writer','MEMBER') OR
      pg_has_role(session_user,'strata_direct_review_service','MEMBER') AS elevated,
    has_function_privilege(session_user,$1::regprocedure,'EXECUTE') AS issue,
    has_table_privilege(session_user,$2,'SELECT') AS read_registry,
    EXISTS(SELECT 1 FROM unnest(ARRAY[$2,'private.strata_direct_rounding_review_audit',
      'private.strata_direct_review_custody_v1']) AS t(rel)
      WHERE has_any_column_privilege(session_user,rel,'INSERT,UPDATE')
        OR has_table_privilege(session_user,rel,'DELETE,TRIGGER,TRUNCATE')
        OR (rel<>$2 AND has_any_column_privilege(session_user,rel,'SELECT'))
        OR has_any_column_privilege('strata_direct_review_service',rel,'SELECT,INSERT,UPDATE')) AS excess`,
    [gate,registry]);
  assert.deepEqual(role,{elevated:false,issue:false,read_registry:true,excess:false});
  await assert.rejects(worker.query("SELECT private.strata_direct_review_gate_v1(NULL,NULL,NULL,NULL,NULL)"),{code:"42501"});
  const {rows:[guard]}=await setup.query(`SELECT p.proowner::regrole::text AS owner,p.prosecdef,
      encode(sha256(convert_to(p.prosrc,'UTF8')),'hex') AS digest,
      (SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname='direct_review_evidence_v1'
        AND conrelid='private.strata_direct_review_custody_v1'::regclass AND convalidated) AS pins
    FROM pg_proc p WHERE p.oid=$1::regprocedure`,[gate]);
  assert.equal(guard.owner,"strata_direct_review_writer");assert.equal(guard.prosecdef,true);
  assert.ok(readFileSync("src/direct-review/preflight.ts","utf8").includes("='"+guard.digest+"'"));
  for(const value of [...Object.values(retainedDiagnostic),policyDigest])assert.ok(guard.pins.includes(String(value)));
  assert.deepEqual((await worker.query(DIRECT_ROUNDING_AUTHORITY_SQL,[account,owner])).rows,[]);
  assert.equal(await createDirectRoundingRegistry(worker,owner)(account),null);
  return async()=>{
    const result=await setup.query(`SELECT (SELECT count(*) FROM private.strata_direct_rounding_authority)+
      (SELECT count(*) FROM private.strata_direct_rounding_review_audit)+
      (SELECT count(*) FROM private.strata_direct_review_custody_v1) AS n`);
    assert.equal(result.rows[0].n,"0");
  };
}

// Only the read result is simulated for the positive pricing case. No reviewer,
// decision, issuer session, approved row or mutation. Always execute the real
// SELECT first and fence the stand-in to this throwaway database and identity.
export function observeCombinedScope(worker:Pool,owner:string,account:string,execution:string,verification:string) {
  disposable();
  assert.equal(account,"full-schema-synthetic");
  let enabled=false,reads=0;
  const now=Date.now();
  worker.on("connect",client=>{
    const run=client.query.bind(client);
    client.query=((...args:unknown[])=>{
      if(enabled&&args[0]===DIRECT_ROUNDING_AUTHORITY_SQL){
        assert.deepEqual(args[1],[account,owner]);
        reads++;
        args[0]=`WITH actual AS MATERIALIZED (${DIRECT_ROUNDING_AUTHORITY_SQL})
          SELECT $1::text AS account_id,true AS independent_review,'1'::text AS scope_generation,$3::text AS documentation_policy_digest,
            $4::text AS execution_fingerprint,$5::text AS verification_fingerprint,
            $6::text AS issued_ms,$7::text AS expires_ms
          WHERE current_database() ~ '^v13_disposable_[0-9]+$' AND session_user='strata_native_registration_fixture'
            AND NOT EXISTS(SELECT 1 FROM actual)`;
        args[1]=[account,owner,policyDigest,execution,verification,String(now-1000),String(now+60000)];
      }
      return Reflect.apply(run,client,args);
    }) as typeof client.query;
  });
  return {begin(){enabled=true;},reads:()=>reads};
}
