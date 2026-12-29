import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {randomUUID} from "node:crypto";
import {readFileSync} from "node:fs";
import type {TestContext} from "node:test";
import type {Pool} from "pg";
import {matchesDiagnostic,sha256} from "../lib/strata/directRoundingReviewEvidence";

// Runs only in the isolated managed-PG fixture. No passwords or real decisions.
// All fixture records and fixture DDL roll back.
export async function runCustodyTests(t:TestContext,setup:Pool,worker:Pool){
  const url=process.env.V13_DISPOSABLE_DATABASE_URL!;
  assert.equal(process.env.NODE_ENV,"test");
  assert.equal(process.env.STRATA_OFFLINE_ORDERS_DISABLED,"true");
  assert.equal(url,process.env.DATABASE_URL);
  assert.match(url,/^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/);
  const target=new URL(url);
  const c=await setup.connect();
  try{
    const verify=async(client:typeof c,login:"postgres"|"maintenance_fixture")=>{
      assert.equal((await client.query(`SELECT 1 FROM pg_roles
        WHERE rolname=session_user AND current_user=session_user AND session_user::text=$1
          AND NOT rolsuper AND NOT rolbypassrls AND current_setting('role')='none'
          AND current_database()='postgres' AND host(inet_server_addr())='127.0.0.1'
          AND host(inet_client_addr())='127.0.0.1' AND inet_server_port()=$2
          AND current_setting('server_version_num')::int/10000=17
          AND EXISTS(SELECT FROM pg_roles WHERE oid=10 AND rolname='supabase_admin' AND rolsuper)
          AND EXISTS(SELECT FROM pg_database WHERE datname='untouched_empty_template')
          AND NOT EXISTS(SELECT FROM pg_database WHERE datname=$3)`,
        [login,Number(target.port),target.pathname.slice(1)])).rowCount,1);
    };
    await verify(c,"postgres");
    assert.equal((await c.query("SELECT count(*)::int n FROM private.strata_direct_review_custody_v1")).rows[0].n,0);
    const plan=(...args:string[])=>execFileSync(process.execPath,["scripts/direct-review-plan.mjs",...args],
      {encoding:"utf8",stdio:["ignore","pipe","pipe"],timeout:5000});
    const owner=randomUUID(),financial=randomUUID(),provider=randomUUID(),vault=randomUUID();
    const account="strata-account-"+sha256("strata:v13:"+provider+":1:2").slice(0,24);
    const execution=sha256("disposable execution"),verification=sha256("disposable verification");
    const old=randomUUID(),next=randomUUID(),sha="2".repeat(40),source=sha256("disposable successor");
    const now=Date.now(),utc=(offset:number)=>new Date(now+offset).toISOString();
    const until=utc(3600000),expired=utc(-10000);
    const denied=await worker.connect();
    try{
      await verify(denied,"maintenance_fixture");
      await denied.query("SELECT set_config('strata.direct_review_account',$1,false)",[account]);
      await assert.rejects(denied.query(plan("renew",sha,source,next,until,old,sha256("old"),expired)),
        /owner_binding_input_refused/);
      await denied.query("ROLLBACK");
      await assert.rejects(denied.query(plan("rebind",sha,source,next,until,old,sha256("old"),until)),
        /owner_binding_input_refused/);
    }finally{denied.release(true);}
    await c.query("BEGIN");
    const observation={observedAtMs:now-60000,balanceResponseDigest:sha256("balance"),keyMetadataDigest:sha256("metadata")};
    const diagnostic={deploymentId:randomUUID(),diagnosticSha:"1".repeat(40),...observation,
      receiptDigest:sha256(JSON.stringify({kind:"DIRECT_SCOPE_REVIEW_ONLY_V1",executionAuthority:"NONE",accountId:account,
        subaccount:1,exchangeIndex:2,executionFingerprint:execution,verificationFingerprint:verification,
        observedAtMs:observation.observedAtMs,ok:true,balanceResponseDigest:observation.balanceResponseDigest,
        keyMetadataDigest:observation.keyMetadataDigest}))};
    assert.ok(matchesDiagnostic(diagnostic,{accountId:account,executionFingerprint:execution,verificationFingerprint:verification},now));
    // The synthetic event is confined to the disposable PG constraint and
    // plan. The installer and production planner have no diagnostic override.
    const synthetic=(text:string)=>text.replace(/\{"deploymentId":"[^']+?\}/,JSON.stringify(diagnostic));
    const seed=synthetic(plan("binding","1".repeat(40),sha256("predecessor"),old,until));
    const install=/strata-owner-plan:[a-f0-9]{64}/.exec(seed)![0];
    const previous=JSON.parse(/\$binding\$(.*?)\$binding\$/.exec(seed)![1]!);
    const schema=readFileSync("../../docs/qualification/direct-rounding-custody.sql","utf8").replaceAll("\r\n","\n");
    const check=schema.slice(schema.indexOf("CONSTRAINT direct_review_evidence_v1"),schema.indexOf(",\n  account_id text"));
    await c.query(`COMMENT ON FUNCTION private.protect_direct_review_provenance_v1() IS '${install}';
      ALTER TABLE private.strata_direct_review_custody_v1 DROP CONSTRAINT direct_review_evidence_v1, ADD ${synthetic(check)}`);
    await c.query("SELECT set_config('strata.direct_review_account',$1,true)",[account]);
    await c.query("INSERT INTO auth.users(id,email,email_confirmed_at) VALUES($1,'custody@example.invalid',now())",[owner]);
    await c.query("INSERT INTO public.financial_accounts(id,user_id,provider) VALUES($1,$2,'kalshi')",[financial,owner]);
    const serviceVault=randomUUID(),verifyVault=randomUUID();
    await c.query("INSERT INTO vault.secrets(id) VALUES($1),($2),($3)",[vault,verifyVault,serviceVault]);
    await c.query("INSERT INTO private.provider_connections(id,financial_account_id,vault_secret_id) VALUES($1,$2,$3)",
      [provider,financial,serviceVault]);
    await c.query(`INSERT INTO private.kalshi_connection_credentials(id,owner_user_id,financial_account_id,
      provider_connection_id,role,vault_secret_id,key_fingerprint,verified_at,verification_reason) VALUES
      (gen_random_uuid(),$1,$2,$3,'restricted_execution',$4,$5,now(),'credential_verified'),
      (gen_random_uuid(),$1,$2,$3,'verification',$6,$7,now(),'credential_verified')`,
      [owner,financial,provider,vault,execution,verifyVault,verification]);
    await c.query(`INSERT INTO public.v13_production_account(id,owner_user_id,kalshi_connection_id,
      subaccount,exchange_index,key_fingerprint,cash_micros,initial_cash_micros,owner_control_epoch,kill_switch,execution_enabled)
      VALUES($1,$2,$3,1,2,$4,0,0,1,true,false)`,[account,owner,financial,execution]);
    // The schema requires an account-bound policy even though the technical
    // binder supplies no permission. Leave it DRAFT with zero spending limits.
    await c.query(`INSERT INTO public.v13_live_money_policy(id,version,state,execution_account_id,created_by)
      VALUES($1,1,'DRAFT',$1,$2)`,[account,owner]);
    await c.query(`UPDATE public.v13_production_account SET commissioned=true,policy_id=$1,
      commissioning_digest=$2,minimum_exit_micros=10000 WHERE id=$1`,[account,sha256("fixture")]);
    await c.query(`INSERT INTO private.kalshi_account_worker_lease(execution_account_id,owner_user_id,financial_account_id,
      provider_connection_id,vault_secret_id,holder_id,fencing_token,state,credential_fingerprint,heartbeat_at,released_at)
      VALUES($1,$2,$3,$4,$5,'custody-fixture',1,'released',$6,now(),now())`,[account,owner,financial,provider,vault,execution]);
    const insert=await c.query(`INSERT INTO private.strata_direct_review_custody_v1(id,service_binding,account_id,
      owner_user_id,financial_account_id,provider_connection_id,execution_fingerprint,verification_fingerprint,configured_at,valid_until)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING encode(sha256(convert_to(service_binding::text,'UTF8')),'hex') AS hash`,
      [old,previous,account,owner,financial,provider,execution,verification,utc(-30000),expired]);
    const hash=insert.rows[0].hash as string;
    const args=[sha,source,next,until,old,hash,expired];
    const raw=plan("renew",...args);
    assert.equal(raw.match(/^BEGIN;$/gm)?.length,1);
    assert.equal(raw.match(/^COMMIT;$/gm)?.length,1);
    assert.doesNotMatch(raw.replace(/--[^\n]*/g,""),/\b(?:GRANT|REVOKE|ALTER|DELETE|TRUNCATE)\b/i);
    const inner=(sql:string)=>sql.replace(/^BEGIN;$/m,"").replace(/^COMMIT;$/m,"");
    // Use the complete generated SQL body on the genuine non-superuser
    // postgres connection. The outer fixture owns BEGIN and ROLLBACK.
    const renew=synthetic(inner(raw));
    const deny=async(sql:string,reason:RegExp)=>{
      await c.query("SAVEPOINT refusal");
      try{await assert.rejects(c.query(sql),reason);}
      finally{await c.query("ROLLBACK TO refusal; RELEASE SAVEPOINT refusal");}
    };
    const snapshot=async()=> (await c.query(`SELECT id,to_jsonb(s)-'revoked_at' AS immutable,revoked_at
      FROM private.strata_direct_review_custody_v1 s ORDER BY configured_at`)).rows;
    const before=await snapshot();
    await t.test("technical renewal refuses changed or active custody, wrong principal and mismatched signer evidence",async()=>{
      assert.throws(()=>plan("renew",sha,source,old,until,old,hash,expired));
      await deny(inner(raw),/owner_binding_receipt_refused/);
      await deny(renew.replace(old,randomUUID()),/custody_predecessor_drift/);
      await deny(renew.replace(hash,sha256("wrong binding")),/custody_predecessor_drift/);
      await deny(renew.replace(expired,utc(-9000)),/custody_predecessor_drift/);
      await deny(renew.replace(expired,utc(10000)),/custody_renewal_input_refused/);
      await deny(renew.replace(until,utc(-1)),/owner_binding_input_refused/);
      await deny(renew.replace(previous.serviceId,randomUUID()),/custody_predecessor_drift/);
      await deny(`UPDATE private.strata_direct_review_custody_v1 SET verification_fingerprint=repeat('b',64);`+renew,
        /custody_predecessor_drift/);
      await deny(`UPDATE private.kalshi_connection_credentials SET key_fingerprint=repeat('c',64)
        WHERE owner_user_id='${owner}' AND role='verification';`+renew,/owner_binding_receipt_refused/);
      await deny(`UPDATE private.strata_direct_review_custody_v1 SET revoked_at=clock_timestamp();`+renew,
        /custody_predecessor_retired/);
      assert.deepEqual(await snapshot(),before);
    });
    const attempt=randomUUID();
    await c.query(`INSERT INTO private.strata_owner_arm_attempt(request_id,owner_user_id,execution_account_id,
      control_epoch,scope_digest,release_commit_sha,state,stage,reason,expires_at)
      VALUES($1,$2,$3,1,$4,$5,'PREPARING','preparing','fixture',clock_timestamp()+interval '1 minute')`,
      [attempt,owner,account,sha256("synthetic request"),"1".repeat(40)]);
    await deny(renew,/custody_renewal_not_stopped/);
    await c.query("UPDATE private.strata_owner_arm_attempt SET state='BLOCKED' WHERE request_id=$1",[attempt]);
    const history=async()=> (await c.query(`SELECT
      (SELECT jsonb_agg(a) FROM private.strata_direct_rounding_authority a) AS authority,
      (SELECT jsonb_agg(d) FROM private.strata_direct_rounding_review_audit d) AS audit,
      (SELECT to_jsonb(r) FROM private.strata_owner_arm_attempt r WHERE request_id=$1) AS attempt,
      (SELECT to_jsonb(a) FROM public.v13_production_account a WHERE id=$2) AS account,
      (SELECT to_jsonb(w) FROM private.kalshi_account_worker_lease w WHERE execution_account_id=$2) AS lease`,[attempt,account])).rows;
    // A statement trigger catches even a zero-row rewrite of authority or
    // historical audit data. No artificial owner decision is needed to test it.
    await c.query(`CREATE FUNCTION private.reject_custody_history_touch() RETURNS trigger LANGUAGE plpgsql AS
      $$ BEGIN RAISE EXCEPTION 'custody_history_touched'; END $$;
      CREATE TRIGGER forbid_custody_history BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE
        ON private.strata_direct_rounding_authority FOR EACH STATEMENT EXECUTE FUNCTION private.reject_custody_history_touch();
      CREATE TRIGGER forbid_custody_history BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE
        ON private.strata_direct_rounding_review_audit FOR EACH STATEMENT EXECUTE FUNCTION private.reject_custody_history_touch();`);
    const retained=await history();
    await t.test("failed replacement rolls back retirement, exact replay preserves deadlines and run history",async()=>{
      await deny(`ALTER TABLE private.strata_direct_review_custody_v1 ADD CONSTRAINT reject_late
        CHECK (id<>'${next}'::uuid);`+renew,/reject_late/);
      assert.deepEqual(await snapshot(),before);
      await c.query(renew);
      const after=await snapshot();
      assert.equal(after.length,2);
      assert.deepEqual(after[0].immutable,before[0].immutable);
      assert.equal(after[1].id,next);
      assert.equal(after[1].revoked_at,null);
      assert.equal(after[1].immutable.service_binding.issuerRevision,sha);
      assert.equal(after[1].immutable.service_binding.issuerSourceDigest,source);
      assert.equal(new Date(after[1].immutable.valid_until).toISOString(),until);
      assert.equal(new Date(after[1].immutable.configured_at).getTime(),after[0].revoked_at.getTime());
      await c.query(renew);
      await deny(renew.replace(until,utc(7200000)),/owner_binding_drift/);
      await deny(renew.replace(next,randomUUID()),/custody_predecessor_retired/);
      assert.deepEqual(await snapshot(),after);
      assert.deepEqual(await history(),retained);
    });
    // The new path is post-install and pre-consent only. Install the actual
    // schema inside our outer rollback, with every disposable account idle.
    await c.query("UPDATE public.v13_production_account SET execution_enabled=false,kill_switch=true WHERE execution_enabled");
    await c.query("SET CONSTRAINTS ALL IMMEDIATE");
    const installer=readFileSync("../../docs/qualification/champion-v2-install.sql","utf8").replaceAll("\r\n","\n");
    const body=inner(installer.replace(/^BEGIN ISOLATION LEVEL READ COMMITTED;$/m,"BEGIN;"));
    assert.doesNotMatch(body,/^(BEGIN[^\n]*;|COMMIT;)$/m);
    await c.query(body);
    const fixed=randomUUID(),revision="3".repeat(40),corrected=sha256("corrected build");
    const predecessor=(await c.query(`SELECT encode(sha256(convert_to(service_binding::text,'UTF8')),'hex') AS hash
      FROM private.strata_direct_review_custody_v1 WHERE id=$1`,[next])).rows[0].hash as string;
    const render=(newUntil:string)=>plan("rebind",revision,corrected,fixed,newUntil,next,predecessor,until);
    const complete=render(until);
    assert.equal(complete.match(/^BEGIN;$/gm)?.length,1);
    assert.equal(complete.match(/^COMMIT;$/gm)?.length,1);
    assert.doesNotMatch(complete.replace(/--[^\n]*/g,""),/\b(?:GRANT|REVOKE|ALTER|DELETE|TRUNCATE)\b/i);
    const rebind=synthetic(inner(complete)),prior=await snapshot();
    const again=await history();
    await t.test("rebind refuses deadline or identity drift, conflicting controls and outstanding work",async()=>{
      assert.throws(()=>render(utc(7200000)));
      assert.throws(()=>render(utc(1800000)));
      assert.throws(()=>plan("renew",revision,corrected,fixed,until,next,predecessor,until));
      await deny(rebind.replace(until,utc(7200000)),/custody_rebind_input_refused/);
      await deny(rebind.replaceAll(until,expired),/owner_binding_input_refused/);
      await deny(rebind.replace(predecessor,sha256("different")),/custody_predecessor_drift/);
      await deny(rebind.replace(revision,sha),/custody_predecessor_drift/);
      assert.throws(()=>plan("rebind",revision,"invalid-source-digest",fixed,until,next,predecessor,until));
      await deny(rebind.replace(previous.serviceId,randomUUID()),/custody_predecessor_drift/);
      await deny(`UPDATE private.strata_direct_review_custody_v1 SET revoked_at=clock_timestamp() WHERE id='${next}';`+
        rebind,/custody_predecessor_retired/);
      await deny("UPDATE public.v13_production_account SET execution_enabled=true,kill_switch=false WHERE id='fixture-0';"+
        rebind,/custody_rebind_not_stopped/);
      await deny(`UPDATE public.v13_production_account SET owner_control_epoch=owner_control_epoch+1 WHERE id='fixture-0';
        INSERT INTO private.strata_owner_arm_attempt(request_id,owner_user_id,execution_account_id,
        control_epoch,scope_digest,release_commit_sha,state,stage,reason,expires_at)
        SELECT gen_random_uuid(),owner_user_id,id,owner_control_epoch,repeat('e',64),repeat('3',40),
          'PREPARING','preparing','fixture',clock_timestamp()+interval '1 minute'
          FROM public.v13_production_account WHERE id='fixture-0';`+rebind,/custody_rebind_not_stopped/);
      assert.deepEqual(await snapshot(),prior);
    });
    await t.test("unused active slot changes build once, retaining original deadline and all owner history",async()=>{
      await deny(`ALTER TABLE private.strata_direct_review_custody_v1 ADD CONSTRAINT reject_rebind
        CHECK (id<>'${fixed}'::uuid);`+rebind,/reject_rebind/);
      assert.deepEqual(await snapshot(),prior);
      await c.query(rebind);
      const after=await snapshot();
      assert.equal(after.length,3);
      assert.deepEqual(after[0],prior[0]);
      assert.deepEqual(after[1].immutable,prior[1].immutable);
      assert.equal(after[2].id,fixed);
      assert.equal(after[2].revoked_at,null);
      assert.equal(new Date(after[2].immutable.configured_at).getTime(),after[1].revoked_at.getTime());
      assert.deepEqual(after[2].immutable,{...prior[1].immutable,id:fixed,configured_at:after[2].immutable.configured_at,
        service_binding:{...prior[1].immutable.service_binding,issuerRevision:revision,issuerSourceDigest:corrected}});
      await c.query(rebind);
      await deny(rebind.replace(fixed,randomUUID()),/custody_predecessor_retired/);
      await deny(rebind.replace(corrected,sha256("changed build")),/owner_binding_drift/);
      assert.deepEqual(await snapshot(),after);
      assert.deepEqual(await history(),again);
    });

    await t.test("a Warren-only release can rebind the identical issuer source without any owner decision or deadline extension",async()=>{
      const nextSlot=randomUUID(),nextRevision="4".repeat(40);
      const oldState=await snapshot(),oldHistory=await history();
      const oldHash=(await c.query("SELECT encode(sha256(convert_to(service_binding::text,'UTF8')),'hex') hash FROM private.strata_direct_review_custody_v1 WHERE id=$1",[fixed])).rows[0].hash;
      const same=synthetic(inner(plan("rebind",nextRevision,corrected,nextSlot,until,fixed,oldHash,until)));
      assert.throws(()=>plan("rebind",nextRevision,corrected,nextSlot,utc(7200000),fixed,oldHash,until));
      await deny(same.replace(nextRevision,revision),/custody_predecessor_drift/);
      await deny(same.replace(oldHash,sha256("wrong predecessor")),/custody_predecessor_drift/);
      await deny("UPDATE public.v13_production_account SET execution_enabled=true,kill_switch=false WHERE id='fixture-0';"+same,
        /custody_rebind_not_stopped/);
      await deny(`ALTER TABLE private.strata_direct_review_custody_v1 ADD CONSTRAINT reject_same_source CHECK(id<>'${nextSlot}'::uuid);`+same,
        /reject_same_source/);
      assert.deepEqual(await snapshot(),oldState);assert.deepEqual(await history(),oldHistory);
      await c.query(same);
      const result=await snapshot();
      assert.equal(result.length,4);
      assert.deepEqual(result.slice(0,2),oldState.slice(0,2));
      assert.deepEqual(result[2].immutable,oldState[2].immutable);
      assert.equal(result[3].id,nextSlot);assert.equal(result[3].revoked_at,null);
      assert.equal(new Date(result[3].immutable.configured_at).getTime(),result[2].revoked_at.getTime());
      assert.deepEqual(result[3].immutable,{...oldState[2].immutable,id:nextSlot,configured_at:result[3].immutable.configured_at,
        service_binding:{...oldState[2].immutable.service_binding,issuerRevision:nextRevision}});
      assert.equal(new Date(result[3].immutable.valid_until).toISOString(),until);
      await c.query(same);assert.deepEqual(await snapshot(),result);assert.deepEqual(await history(),oldHistory);
      await deny(same.replace(nextSlot,randomUUID()),/custody_predecessor_retired/);
      await deny(same.replace(corrected,sha256("different successor source")),/owner_binding_drift/);
      assert.deepEqual(await snapshot(),result);assert.deepEqual(await history(),oldHistory);
    });

  }finally{try{await c.query("ROLLBACK");}finally{c.release();}}
}
