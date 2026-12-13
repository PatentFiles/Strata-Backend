import test from "node:test";
import assert from "node:assert/strict";
import {createHash, randomUUID} from "node:crypto";
import {once} from "node:events";
import {readFileSync} from "node:fs";
import type {AddressInfo} from "node:net";
import express from "express";
import {createLocalJWKSet, exportJWK, generateKeyPair, SignJWT} from "jose";
import {Pool} from "pg";
import {pool} from "@workspace/db";
import {createStrataAccess, verifySupabaseAccessToken} from "../lib/strata/supabaseAuth";
import {closedUserScopePort, createUserExecutionRouter} from "./userExecutionRouter";
import {CONFIRM_DIRECT, isolatedDirectReviewRouter} from "./directRoundingIssuer.fixture";
import {type Diagnostic, policyDigest, retainedDiagnostic} from "../lib/strata/directRoundingReviewEvidence";

const url = process.env.V13_DISPOSABLE_DATABASE_URL;
assert.ok(process.env.NODE_ENV === "test" && url && url === process.env.DATABASE_URL
  && /^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/.test(url));
const target = new URL(url);
const hash = (v: string) => createHash("sha256").update(v).digest("hex");
const reviewer = randomUUID(), second = randomUUID(), owner = randomUUID(), other = randomUUID();
const connection = randomUUID(), provider = randomUUID();
const accountId = "strata-account-" + hash(provider).slice(0, 24);
const executionFingerprint = hash("fixture-execution"), verificationFingerprint = hash("fixture-verification");
const observedAtMs = Date.now() - 500;
const receipt = {
  kind: "DIRECT_SCOPE_REVIEW_ONLY_V1", executionAuthority: "NONE",
  accountId, subaccount: 1, exchangeIndex: 2, executionFingerprint, verificationFingerprint,
  observedAtMs, ok: true, balanceResponseDigest: hash("fixture-balance"), keyMetadataDigest: hash("fixture-metadata"),
};
const event: Diagnostic = {
  deploymentId: randomUUID(), diagnosticSha: "a".repeat(40), observedAtMs,
  balanceResponseDigest: receipt.balanceResponseDigest, keyMetadataDigest: receipt.keyMetadataDigest,
  receiptDigest: hash(JSON.stringify(receipt)),
};
const source = {event, documentationPolicyDigest: policyDigest, validUntilMs: observedAtMs + 3600000};
const scopedPool = (user: string) => new Pool({host: "127.0.0.1", port: Number(target.port),
  user, database: target.pathname.slice(1), max: 4});
const reader = scopedPool("direct_runtime"), issuer = scopedPool("direct_review_issuer");

async function schema() {
  const actual = await pool.query(`SELECT current_user AS usr, current_database() AS db,
    host(inet_server_addr()) AS host, inet_server_port() AS port`);
  assert.deepEqual(actual.rows, [{usr: "v13_test", db: target.pathname.slice(1),
    host: "127.0.0.1", port: Number(target.port)}]);
  // Empty disposable cluster only. The inert lock columns let the issuer take
  // row locks without a grant to change any identity, account or key field.
  await pool.query(`
    CREATE ROLE anon; CREATE ROLE authenticated;
    CREATE ROLE direct_runtime LOGIN NOBYPASSRLS;
    CREATE ROLE direct_review_issuer LOGIN NOBYPASSRLS;
    CREATE SCHEMA private;
    CREATE TABLE private.strata_runtime_auth_user_v1(id uuid PRIMARY KEY, email text,
      email_confirmed_at timestamptz, banned_until timestamptz, lock_column int);
    CREATE TABLE private.role_assignments(email text,role text,lock_column int);
    CREATE TABLE public.v13_production_account(id text PRIMARY KEY,owner_user_id uuid,commissioned boolean,
      subaccount bigint,exchange_index bigint,key_fingerprint text,kalshi_connection_id uuid,lock_column int);
    CREATE TABLE private.kalshi_connection_credentials(owner_user_id uuid,financial_account_id uuid,
      provider_connection_id uuid,key_fingerprint text,role text,revoked_at timestamptz,
      verified_at timestamptz,verification_reason text,lock_column int);
  `);
  for (const file of ["direct-rounding-authority", "direct-rounding-review-audit"]) {
    await pool.query(readFileSync("../../docs/qualification/" + file + ".sql", "utf8"));
  }
  await pool.query(`
    GRANT USAGE ON SCHEMA private TO direct_runtime,direct_review_issuer;
    GRANT SELECT ON public.v13_production_account, private.kalshi_connection_credentials,
      private.strata_runtime_auth_user_v1, private.role_assignments,
      private.strata_direct_rounding_authority TO direct_runtime,direct_review_issuer;
    GRANT UPDATE(lock_column) ON public.v13_production_account,private.kalshi_connection_credentials,
      private.strata_runtime_auth_user_v1,private.role_assignments TO direct_review_issuer;
    GRANT INSERT, UPDATE(state,revoked_at) ON private.strata_direct_rounding_authority TO direct_review_issuer;
    GRANT INSERT ON private.strata_direct_rounding_review_audit TO direct_review_issuer;
    CREATE POLICY read_registry ON private.strata_direct_rounding_authority FOR SELECT
      TO direct_runtime,direct_review_issuer USING (true);
    CREATE POLICY publish ON private.strata_direct_rounding_authority FOR INSERT
      TO direct_review_issuer WITH CHECK (state='APPROVED');
    CREATE POLICY retire ON private.strata_direct_rounding_authority FOR UPDATE
      TO direct_review_issuer USING (state='APPROVED') WITH CHECK (state='REVOKED');
    CREATE POLICY audit ON private.strata_direct_rounding_review_audit FOR INSERT
      TO direct_review_issuer WITH CHECK (true);
  `);
  for (const id of [reviewer, second, owner, other]) {
    await pool.query("INSERT INTO private.strata_runtime_auth_user_v1 VALUES ($1,$2,now())", [id, id+"@example.invalid"]);
    await pool.query("INSERT INTO private.role_assignments VALUES ($1,$2)",
      [id+"@example.invalid", id === other ? "STANDARD" : "ADMIN"]);
  }
  await pool.query("INSERT INTO public.v13_production_account VALUES ($1,$2,true,1,2,$3,$4)",
    [accountId, owner, executionFingerprint, connection]);
  await pool.query(`INSERT INTO private.kalshi_connection_credentials VALUES
    ($1,$2,$3,$4,'restricted_execution',null,now(),'credential_verified'),
    ($1,$2,$3,$5,'verification',null,now(),'credential_verified')`,
  [owner, connection, provider, executionFingerprint, verificationFingerprint]);
}

test("Direct account review on disposable restricted roles", async t => {
  process.env.STRATA_RESTRICTED_RUNTIME_AUTH = "true";
  t.after(async () => { await Promise.all([reader.end(), issuer.end(), pool.end()]); });
  await schema();
  const pair = await generateKeyPair("RS256");
  const keys = createLocalJWKSet({keys: [{...await exportJWK(pair.publicKey), alg: "RS256", use: "sig"}]});
  const auth = createStrataAccess({
    verifyToken: token => verifySupabaseAccessToken(token, {supabaseUrl: "https://example.supabase.co", keys}),
    roleOf: async () => "ADMIN", // deliberately stale for STANDARD
  });
  const token = (id: string, aal = "aal2") => new SignJWT({aal}).setSubject(id)
    .setProtectedHeader({alg: "RS256"}).setIssuer("https://example.supabase.co/auth/v1")
    .setAudience("authenticated").setIssuedAt().setExpirationTime("5m").sign(pair.privateKey);
  const app = express();
  app.use(express.json());
  app.use("/me", createUserExecutionRouter(auth.requireUser, closedUserScopePort()));
  const mount = (path: string, evidence: typeof source, writer = issuer) =>
    app.use(path, isolatedDirectReviewRouter(auth.requireUser, reader, writer, evidence));
  mount("/isolated", source);
  mount("/expired", {...source, validUntilMs: Date.now() - 1});
  mount("/changed", {...source, documentationPolicyDigest: hash("other-policy")});
  mount("/runtime", source, reader);
  assert.throws(() => mount("/real", {...source, event: retainedDiagnostic}), /disposable_review_fixture_only/);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => { server.close(); await once(server, "close"); });
  const base = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  const admin = await token(reviewer);
  async function post(path: string, body: unknown, signed = admin, expected?: number) {
    const response = await fetch(base+path, {method: "POST", headers: {
      "content-type": "application/json", authorization: "Bearer " + signed,
    }, body: JSON.stringify(body)});
    if (expected !== undefined) assert.equal(response.status, expected);
    if (response.status === 404) return null;
    assert.match(response.headers.get("cache-control") ?? "", /no-store/);
    const data = await response.json() as Record<string, any>;
    if (data.ok !== undefined) {
      assert.equal(data.releaseAuthorized, false);
      assert.equal(data.tradingAuthorized, false);
    }
    return data;
  }
  const peek = async () => (await post("/isolated/preview", {accountId}, admin, 200))!;
  const confirmation = async () => ({
    accountId, previewDigest: (await peek()).previewDigest,
    confirmation: CONFIRM_DIRECT, documentationPolicyDigest: policyDigest, expiresAtMs: Date.now()+600000,
  });
  const counts = async () => (await pool.query(`SELECT
    (SELECT count(*)::int FROM private.strata_direct_rounding_review_audit) audits,
    (SELECT count(*)::int FROM private.strata_direct_rounding_authority) generations,
    (SELECT count(*)::int FROM private.strata_direct_rounding_authority WHERE state='APPROVED') active`)).rows[0];

  await t.test("real app route verifies AAL2, rejects other users including ADMIN and refuses supplied proof", async () => {
    const path = "/me/rounding/direct/review";
    for (const bad of ["invalid", await token(reviewer, "aal1")]) await post(path,{accountId},bad,401);
    await post(path,{accountId},await token(other),403);
    await post(path,{accountId},admin,403);
    for (const extra of [{reviewer}, {receipt}, {ownerUserId:owner}, {releaseSha:event.diagnosticSha}])
      await post(path, {accountId,...extra},admin,400);
    await post(path+"?reviewer=other",{accountId},admin,400);
    await post(path+"/confirm",{accountId},admin,404);
  });
  await t.test("the actual retained diagnostic cannot match a disposable account or become an approval", async () => {
    const denied = await post("/me/rounding/direct/review",{accountId},await token(owner),409);
    assert.equal(denied?.reason, "direct_scope_unproven");
    assert.equal(denied?.reviewRecorded, false);
    assert.equal(denied?.diagnosticDigest, undefined);
    assert.deepEqual(await counts(), {audits:0,generations:0,active:0});
  });
  await t.test("scoped preview exposes no key material, cannot self-review, and binds the reviewer", async () => {
    const view = await peek();
    assert.equal(view.reviewRecorded, false);
    assert.equal(view.diagnosticDigest, event.receiptDigest);
    assert.equal(view.documentationPolicyDigest, policyDigest);
    assert.ok(!JSON.stringify(view).includes(executionFingerprint) && !JSON.stringify(view).includes(verificationFingerprint));
    await post("/isolated/preview",{accountId},await token(owner),409);
    const request = await confirmation();
    await post("/isolated/confirm",request,await token(second),409);
    await post("/isolated/confirm",{...request,reviewer},admin,409);
    await post("/isolated/confirm",{...request,confirmation:""},admin,409);
  });
  await t.test("unconfirmed email and role loss after preview block confirmation", async () => {
    const request = await confirmation();
    for (const sql of [
      "UPDATE private.strata_runtime_auth_user_v1 SET email_confirmed_at=null WHERE id=$1",
      "UPDATE private.role_assignments SET role='STANDARD' WHERE email=$1::text||'@example.invalid'",
    ]) {
      await pool.query(sql,[reviewer]);
      await post("/isolated/confirm",request,admin,409);
      await pool.query("UPDATE private.strata_runtime_auth_user_v1 SET email_confirmed_at=now()");
      await pool.query("UPDATE private.role_assignments SET role='ADMIN' WHERE email=$1",[reviewer+"@example.invalid"]);
    }
  });
  await t.test("revocation, rotation, duplicate credentials and lost commissioning each invalidate scope", async () => {
    const request = await confirmation();
    for (const role of ["verification","restricted_execution"]) {
      const fp = role === "verification" ? verificationFingerprint : executionFingerprint;
      await pool.query("UPDATE private.kalshi_connection_credentials SET revoked_at=now() WHERE role=$1",[role]);
      await post("/isolated/confirm",request,admin,409);
      await pool.query("UPDATE private.kalshi_connection_credentials SET revoked_at=null,key_fingerprint=$2 WHERE role=$1",[role,hash(role)]);
      if (role === "restricted_execution") await pool.query("UPDATE public.v13_production_account SET key_fingerprint=$1",[hash(role)]);
      await post("/isolated/confirm",request,admin,409);
      await pool.query("UPDATE private.kalshi_connection_credentials SET key_fingerprint=$2 WHERE role=$1",[role,fp]);
      await pool.query("UPDATE public.v13_production_account SET key_fingerprint=$1",[executionFingerprint]);
    }
    await pool.query("UPDATE public.v13_production_account SET commissioned=false");
    await post("/isolated/confirm",request,admin,409);
    await pool.query("UPDATE public.v13_production_account SET commissioned=true");
    await pool.query(`INSERT INTO private.kalshi_connection_credentials SELECT * FROM private.kalshi_connection_credentials WHERE role='verification'`);
    await post("/isolated/confirm",request,admin,409);
    await pool.query("DELETE FROM private.kalshi_connection_credentials WHERE ctid=(SELECT max(ctid) FROM private.kalshi_connection_credentials WHERE role='verification')");
  });
  await t.test("a scope change while the issuer waits invalidates the earlier preview", async () => {
    const request = await confirmation();
    const locker = await pool.connect();
    await locker.query("BEGIN");
    await locker.query("SELECT id FROM public.v13_production_account FOR UPDATE");
    const pending = post("/isolated/confirm",request,admin,409);
    try {
      const deadline = Date.now()+1500;
      let blocked = false;
      while (Date.now()<deadline && !blocked) {
        blocked = (await pool.query(`SELECT 1 FROM pg_stat_activity
          WHERE usename='direct_review_issuer' AND wait_event_type='Lock'`)).rows.length === 1;
        if (!blocked) await new Promise(resolve=>setTimeout(resolve,10));
      }
      assert.ok(blocked);
      await locker.query("UPDATE private.kalshi_connection_credentials SET revoked_at=now() WHERE role='verification'");
      await locker.query("COMMIT");
    } finally { locker.release(true); }
    await pending;
    await pool.query("UPDATE private.kalshi_connection_credentials SET revoked_at=null WHERE role='verification'");
    assert.deepEqual(await counts(), {audits:0,generations:0,active:0});
  });
  await t.test("wrong documentation, expired window or overlong review cannot publish", async () => {
    const request = await confirmation();
    await post("/changed/confirm",request,admin,409);
    await post("/expired/confirm",request,admin,409);
    await post("/isolated/confirm",{...request,documentationPolicyDigest:hash("changed")},admin,409);
    await post("/isolated/confirm",{...request,expiresAtMs:Date.now()-1},admin,409);
    await post("/isolated/confirm",{...request,expiresAtMs:source.validUntilMs+1},admin,409);
    assert.deepEqual(await counts(), {audits:0,generations:0,active:0});
  });
  await t.test("runtime lacks issue, revoke, audit, role escalation and account-edit privileges", async () => {
    await post("/runtime/confirm",await confirmation(),admin,409);
    for (const sql of [
      "INSERT INTO private.strata_direct_rounding_authority DEFAULT VALUES",
      "UPDATE private.strata_direct_rounding_authority SET state='REVOKED'",
      "INSERT INTO private.strata_direct_rounding_review_audit DEFAULT VALUES",
      "SET ROLE direct_review_issuer",
    ]) await assert.rejects(reader.query(sql), {code:"42501"});
    await assert.rejects(issuer.query("UPDATE public.v13_production_account SET commissioned=false"),{code:"42501"});
    await assert.rejects(issuer.query("UPDATE private.role_assignments SET role='ADMIN'"),{code:"42501"});
    assert.deepEqual(await counts(), {audits:0,generations:0,active:0});
  });
  await t.test("one authenticated confirmation binds immutable review bytes separately from diagnostic", async () => {
    const request = await confirmation();
    const issued = await post("/isolated/confirm",request,admin,200);
    assert.equal(issued?.generation,1);
    assert.equal(issued?.expiresAt,new Date(request.expiresAtMs).toISOString());
    assert.notEqual(issued?.reviewDigest,event.receiptDigest);
    const row = (await pool.query(`SELECT a.review_bytes, r.* FROM private.strata_direct_rounding_review_audit a
      JOIN private.strata_direct_rounding_authority r USING(account_id,scope_generation,review_record_digest)`)).rows[0];
    assert.equal(hash(row.review_bytes),issued?.reviewDigest);
    assert.equal(row.reviewed_by_user_id,reviewer);
    const data = JSON.parse(row.review_bytes);
    assert.equal(data.evidence.reviewer,reviewer);
    assert.equal(data.evidence.diagnostic.receiptDigest,event.receiptDigest);
    assert.equal(data.evidence.documentationPolicyDigest,policyDigest);
    assert.equal(data.evidence.owner,owner);
    await post("/isolated/confirm",request,admin,409);
    assert.deepEqual(await counts(), {audits:1,generations:1,active:1});
  });
  await t.test("a failed renewal after revocation rolls back audit and preserves the old grant",async () => {
    await pool.query(`ALTER TABLE private.strata_direct_rounding_authority ADD CONSTRAINT fail_second CHECK(scope_generation<2)`);
    await post("/isolated/confirm",await confirmation(),admin,409);
    await pool.query("ALTER TABLE private.strata_direct_rounding_authority DROP CONSTRAINT fail_second");
    assert.deepEqual(await counts(), {audits:1,generations:1,active:1});
  });
  await t.test("two waiting confirmations serialize on the account, only one new generation survives",async () => {
    const request = await confirmation();
    const blocker = await pool.connect();
    await blocker.query("BEGIN");
    await blocker.query("SELECT id FROM public.v13_production_account FOR UPDATE");
    const race = Promise.all([post("/isolated/confirm",request),post("/isolated/confirm",request)]);
    try {
      const deadline = Date.now()+1500;
      let n = 0;
      while (Date.now()<deadline && n<2) {
        n = (await pool.query(`SELECT count(*)::int AS n FROM pg_stat_activity
          WHERE usename='direct_review_issuer' AND wait_event_type='Lock'`)).rows[0].n;
        if (n<2) await new Promise(resolve=>setTimeout(resolve,10));
      }
      assert.equal(n,2);
    } finally { await blocker.query("ROLLBACK"); blocker.release(); }
    assert.equal((await race).filter(r=>r?.ok).length,1);
    assert.deepEqual(await counts(), {audits:2,generations:2,active:1});
    assert.deepEqual((await reader.query(`SELECT state FROM private.strata_direct_rounding_authority
      ORDER BY scope_generation`)).rows.map(r=>r.state),["REVOKED","APPROVED"]);
  });
});
