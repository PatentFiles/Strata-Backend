import { attestStoppedDirection } from "../../src/direct-review/attestStoppedDirection";
import { compareRecordedDirection } from "../../src/lib/strata/ownerDirectionScope";
import { directionPins } from "../../src/direct-review/directionProbeProfile";
import { readDirectionProfile } from "../../src/direct-review/directionProbePreflight";
import { verifiedStoppedHandoff } from "../../src/direct-review/verifiedDirectionHandoff";
import { verifyRenewalCase } from "./renewed-run.pg17";
import { assertChampionDirectionDormant } from "../../src/lib/strata/championDirectionFence";
import type { ConfirmedDirection } from "../../src/lib/strata/ownerChampionDirection";
const readSQL = 'SELECT private.strata_direction_probe_v2($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) AS matched';
// Only on an empty disposable PG17 cluster inside the orders-disabled test sandbox.
import assert from "node:assert/strict";
import {
  V13_CHAMPION_PARAMETER_HASH,
  V13_CHAMPION_PARAMETER_SET,
  V13_ENTRY_POLICY_VERSION,
} from "@workspace/v13-strategy";
import { digest } from "../../src/lib/v13-production/types";
import {
  ORIGINAL,
  REVERSED,
} from "../../src/lib/v13-production/championDirection";
import { computeV13LiveMoneyPolicyHash } from "../../src/lib/v13MoneyPolicyCodec";
import { CLASS_IOC_V2 } from "../../src/lib/v13ClassIocTerms";
import type { V13ApprovedLiveMoneyPolicy } from "../../src/lib/v13LiveMoneyRisk";
const heldRelease = "1".repeat(40), release = "2".repeat(40),
  preset = "strata-cash-all-in-no-loss-v1";
const policy = (): V13ApprovedLiveMoneyPolicy => {
  const p: V13ApprovedLiveMoneyPolicy = {
    id: "v13-live-1",
    version: 1,
    supersedesPolicyId: null,
    state: "APPROVED",
    strategyVersion: "V1.3",
    strategyParameterSetId: V13_CHAMPION_PARAMETER_SET.id,
    strategyParameterHash: V13_CHAMPION_PARAMETER_HASH,
    championSelectionReviewId: "final-champion-review-2026-10-07",
    championSelectionEvidenceHash: "a".repeat(64),
    championSelectedBy: "operator",
    championSelectedAt: new Date("2026-10-07T02:55:00.000Z"),
    capitalLimitCents: 2_000_000,
    maxEntryStakeCents: 500_000,
    maxEntryAllInCents: 510_000,
    maxOpenPositions: 1,
    maxDailyLossCents: 2_000_000,
    maxTotalLossCents: 2_000_000,
    maxQuoteAgeMs: 1_000,
    maxFeeEvidenceAgeMs: 15_000,
    feePolicyVersion: "standing-fee-policy-v1",
    feeSourceUrl: "https://fee-source.invalid/schedule",
    feeFormulaVersion: "quadratic-fee-v1",
    requireFullDepth: true,
    entryTimeInForce: "IOC",
    entryLimitSource: "SIGNAL_REFERENCE_OFFER",
    policyHash: null,
    createdBy: "operator",
    approvedBy: "operator",
    approvedAt: new Date("2026-10-07T03:00:00.000Z"),
  };
  p.policyHash = computeV13LiveMoneyPolicyHash(p);
  return p;
};

import { SignJWT, generateKeyPair } from "jose";
import { EventEmitter } from "node:events";
import { championDirectionRouter } from "../../src/lib/strata/ownerChampionDirection";


import {
  verifySupabaseAccessToken,
  createStrataAccess,
} from "../../src/lib/strata/supabaseAuth";

import {
  sha256,
  policyDigest,
} from "../../src/lib/strata/directRoundingReviewEvidence";

import pg from "pg";
import { readFileSync } from "node:fs";
async function main() {
  const socket = process.env.SOCKET;
  assert.match(
    socket ?? "",
    /^\/private\/tmp\/strata-direction-fixture\.[A-Za-z0-9]{8}$/,
  );
  assert.equal(process.env.STRATA_OFFLINE_ORDERS_DISABLED, "true");
  for (const key of Object.keys(process.env)) {
    if (
      /^(?:DATABASE_URL|RAILWAY_|STRATA_DIRECT_|SUPABASE_|KALSHI_|PG(?:USER|HOST|PORT|SERVICE|DATABASE|PASSWORD|SSLMODE|PASSFILE|OPTIONS)|V13_|LIVE_EXECUTION_|FORWARD_TEST_)/.test(
        key,
      )
    )
      throw Error("fixture_environment_refused");
  }
  const db = (user: string) =>
    new pg.Pool({ user, host: socket, database: "postgres", max: 3 });
  const admin = db("supabase_admin");
  const root = await admin.connect();
  assert.equal(
    (
      await root.query(
        "SELECT current_setting('listen_addresses')='' AND current_setting('server_version_num')::int BETWEEN 170000 AND 179999 AND to_regnamespace('private') IS NULL AS private_fixture",
      )
    ).rows[0].private_fixture,
    true,
  );
  await root.query("CREATE ROLE postgres LOGIN CREATEROLE NOSUPERUSER NOBYPASSRLS; ALTER SCHEMA public OWNER TO postgres;");
  const managed = db("postgres");
  const operator = await managed.connect();
  for (const name of ["listen_addresses","unix_socket_directories"]) {
    const profile=await operator.query("SELECT setting IS NOT NULL AS visible FROM pg_settings WHERE name=$1",[name]);
    console.log("CASE limited profile",name,profile.rows[0]?.visible===true?"visible":"restricted");
  }
  const stake = Number(process.argv[2]),
    badScope = false,
    old = false;
  let signedReads = 0;

  assert.ok([500, 1500, 2000, 2001].includes(stake));
  const pair = await generateKeyPair("ES256");
  const host = "https://direction-fixture.invalid";
  const first = "00000000-0000-4000-8000-000000000001",
    second = "00000000-0000-4000-8000-000000000002";
  const access = createStrataAccess({
    verifyToken: async (token) =>
      verifySupabaseAccessToken(token, {
        supabaseUrl: host,
        keys: async () => pair.publicKey,
      }),
    roleOf: async () => "STANDARD",
  });

  const provider = "00000000-0000-4000-8000-000000000005",
    connection = "00000000-0000-4000-8000-000000000006";
  const custody = "00000000-0000-4000-8000-000000000007",
    oldCustody = "00000000-0000-4000-8000-000000000010",
    source = "7".repeat(64);
  const account =
    "strata-account-" + sha256("strata:v13:" + provider + ":1:2").slice(0, 24);
  const p = policy(),
    amount = stake;
  Object.assign(p, {
    id: "class-v2-" + heldRelease + "-" + "2".repeat(64),
    version: 3,
    supersedesPolicyId: "prior",
    entryLimitSource: CLASS_IOC_V2,
    entryPolicyVersion: V13_ENTRY_POLICY_VERSION,
    capitalLimitCents: amount,
    maxEntryStakeCents: amount,
    maxEntryAllInCents: amount,
    maxDailyLossCents: amount,
    maxTotalLossCents: amount,
    feePolicyVersion: "test",
    feeSourceUrl: "test",
    feeFormulaVersion: "test",
    maxFeeEvidenceAgeMs: 5000,
    maxQuoteAgeMs: 5000,
  });
  p.approvedBy = p.createdBy = p.championSelectedBy = first;
  p.feePolicyVersion = "owner_attested_historical_terms_v1";
  p.feeSourceUrl = "strata-durable-owner-fee://fixture";
  Object.assign(p,{executionAccountId:account});
  const evidence = {
    custody: oldCustody,
    source,
    verification: "b".repeat(64),
    feeVersion: p.feePolicyVersion,
    formula: p.feeFormulaVersion,
    quoteMs: p.maxQuoteAgeMs,
    feeMs: p.maxFeeEvidenceAgeMs,
    scoutMicros: 520000,
    confirmMicros: 530000,
    brtiMs: 3000,
    owner: first,
    account,
    sha: heldRelease,
    champion: p.strategyParameterSetId,
    parameters: p.strategyParameterHash,
    action: "approve",
    aal: "aal2",
    hold: "HOLD_TO_SETTLEMENT_V1",
    confirmation: "APPROVE_CHAMPION_CEILING_V2_WITH_HOLD",
    stakeConsent: "APPROVE_HELD_CHAMPION_CASH_ALL_IN_V1",
    policyConfirmation: "I_APPROVE_MY_OWN_STAKE_RISK_POLICY_REVISION",
    modelConsent: "BIND_SAME_HISTORICAL_FEE_SOURCE_TO_CHAMPION_POLICY_V1",
    entryCents: stake,
    allInCents: stake,
    capitalCents: stake,
    selectedPresetId: preset,
    presetId: preset,
    presetRevision: 1,
    allocationPercent: 100,
    marketFeeCheckRequired: true,
    genuineSourceVerified: false,
    sourceCaptureId: null,
    successorModel: "fixture",
    execution: "a".repeat(64),
    version: p.entryLimitSource,
    stakeRevision: 5,
  };
  const decision = (
    await root.query(
      "select encode(sha256(convert_to($1::jsonb::text,'UTF8')),'hex') as d",
      [evidence],
    )
  ).rows[0].d;
  p.id = "class-v2-" + heldRelease + "-" + decision;
  p.policyHash = computeV13LiveMoneyPolicyHash(p);
  await root.query(`
  CREATE ROLE strata_api_runtime NOLOGIN;CREATE ROLE direction_fixture LOGIN INHERIT;GRANT strata_api_runtime TO direction_fixture;
  CREATE ROLE anon;CREATE ROLE authenticated;CREATE SCHEMA private;CREATE SCHEMA auth;CREATE TABLE auth.users(id uuid primary key);
  CREATE TABLE public.v13_production_account(id text primary key,owner_user_id uuid,policy_id text,key_fingerprint text,owner_control_epoch bigint,owner_held_policy jsonb,cash_micros bigint,commissioned boolean,cash_precision_verified boolean,execution_enabled boolean,kill_switch boolean,blocked_reason text,reserved_micros bigint,subaccount int,exchange_index int);
  CREATE TABLE private.strata_owner_arm_attempt(execution_account_id text,owner_user_id uuid,state text,control_epoch bigint);
  CREATE TABLE private.kalshi_account_worker_lease(execution_account_id text,owner_user_id uuid,state text,arm_requested boolean,account_kill boolean,credential_fingerprint text);
  CREATE TABLE private.strata_owner_bot_selection(execution_account_id text,owner_user_id uuid,revision int,bot_id text,bot_fingerprint text,release_sha text,policy_hash text);
  CREATE TABLE public.strata_configured_stake(execution_account_id text,configured_stake_cents int,revision int,risk_preset_id text,risk_preset_revision int,risk_capital_cents int);
  CREATE TABLE private.strata_class_review_v2(policy_id text,account_id text,owner_id uuid,policy_hash text,release_sha text,decision text,evidence jsonb,confirmed_at timestamptz,predecessor text);
  CREATE TABLE private.strata_current_class_v2(policy_id text,decision text);
  CREATE TABLE public.v13_production_position(account_id text,quantity_hundredths bigint);
  CREATE TABLE public.v13_production_intent(account_id text,exchange_order_id text,terminal bool,state text,reserved_micros bigint,client_order_id text);
  CREATE TABLE private.strata_emergency_exit_reservations(execution_account_id text,state text,client_order_id text);
  CREATE TABLE private.kalshi_owner_topups(execution_account_id text,owner_user_id uuid,state text);
  CREATE TABLE private.strata_manual_profit_withdrawals(execution_account_id text,state text,expires_at timestamptz);
  CREATE TABLE private.strata_auto_withdrawal_maintenance(execution_account_id text,state text);
  CREATE TABLE private.kalshi_owner_shard_allocations(execution_account_id text,state text);
  CREATE TABLE private.kalshi_owner_pilot_transfers(execution_account_id text,state text);`);
  const fields = Object.entries(p).map(([key, val]) => [
    key.replace(/[A-Z]/g, (x) => "_" + x.toLowerCase()),
    val,
  ]);
  await root.query(
    "create table public.v13_live_money_policy(" +
      fields
        .map(
          ([k, v]) =>
            k +
            " " +
            (typeof v === "number"
              ? "integer"
              : typeof v === "boolean"
                ? "boolean"
                : v instanceof Date
                  ? "timestamptz"
                  : "text"),
        )
        .join(",") +
      ")",
  );
  await root.query(
    "insert into public.v13_live_money_policy values (" +
      fields.map((_, i) => "$" + (i + 1)).join(",") +
      ")",
    fields.map((e) => e[1]),
  );
  await root.query("insert into auth.users values ($1)", [first]);
  await root.query(
    "insert into public.v13_production_account values ($1,$2,$3,$4,10,$5,40000000,true,true,false,true,NULL,0,1,2)",
    [
      account,
      first,
      p.id,
      "a".repeat(64),
      {
        name: "HOLD_TO_SETTLEMENT_V1",
        ownerId: first,
        accountId: account,
        policyId: p.id,
        policyHash: p.policyHash,
      },
    ],
  );
  await root.query(
    "insert into private.kalshi_account_worker_lease values ($1,$2,'released',false,false,$3)",
    [account, first, "a".repeat(64)],
  );
  await root.query(
    "insert into private.strata_class_review_v2 values ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
    [
      p.id,
      account,
      first,
      p.policyHash,
      heldRelease,
      decision,
      evidence,
      p.approvedAt,
      p.supersedesPolicyId,
    ],
  );
  await root.query(
    "insert into private.strata_current_class_v2 values ($1,$2)",
    [p.id, decision],
  );
  await root.query(
    "insert into public.strata_configured_stake values ($1,$2,5,$3,1,$2)",
    [account, stake, preset],
  );
  await root.query(
    "grant usage on schema private to strata_api_runtime;grant select on all tables in schema private,public to strata_api_runtime;grant update(state) on private.strata_owner_arm_attempt,private.kalshi_account_worker_lease,public.v13_live_money_policy to strata_api_runtime;grant update(revision) on public.strata_configured_stake,private.strata_owner_bot_selection to strata_api_runtime;grant update(owner_control_epoch) on public.v13_production_account to strata_api_runtime;",
  );
  await root.query("ALTER SCHEMA private OWNER TO postgres; GRANT USAGE ON SCHEMA auth TO postgres; GRANT REFERENCES ON auth.users, public.v13_production_account TO postgres;");
  await operator.query(readFileSync("docs/qualification/champion-direction-review.sql","utf8"));
  const runtime = db("direction_fixture");
  const session1 = "00000000-0000-4000-8000-000000000003",
    session2 = "00000000-0000-4000-8000-000000000004";
  const expiration = Math.floor(Date.now() / 1000) + 600;
  const captured: ConfirmedDirection[] = [];
  let postCommitCalls = 0;
  const run = async (
    who: string,
    path: string,
    body?: unknown,
    sid = session1,
    aal = "aal2",
  ) => {
    const token = await new SignJWT({
      aal,
      session_id: sid,
      role: "authenticated",
    })
      .setProtectedHeader({ alg: "ES256" })
      .setSubject(who)
      .setAudience("authenticated")
      .setIssuer(host + "/auth/v1")
      .setExpirationTime(expiration)
      .sign(pair.privateKey);
    const router = championDirectionRouter({
      db: runtime,
      compareCommitted: async (bound, signal) => {
        postCommitCalls++;
        // The issuer must be able to read the committed row on another session.
        assert.ok(Object.isFrozen(bound) && Object.isFrozen(bound.input) && Object.isFrozen(bound.input.request));
        captured.push(bound);
        if (captured.length === 1) {
          // Exercise the restricted writer through the real post-commit hook.
          // At this point no synthetic successor exists, even in the fixture.
          const result=await recordOnce(bound,signal);
          stored = await prepareStorage(bound);
          return result;
        }
        return runPrivate({ bound, signal, session:sid });
      },
      scheduled: () => false,
      signedFlat: async (owner) => {
        signedReads++;
        return {
          ownerId: badScope ? second : owner,
          accountId: owner === first ? account : "foreign",
          fingerprint: "a".repeat(64),
          observedAtMs: Date.now() - (old ? 5001 : 0),
          cashMicros: "40000000",
          historyDigest: "d".repeat(64),
          snapshotDigest: "e".repeat(64),
        };
      },
    });
    return new Promise<{ status: number; body: Record<string, unknown> }>(
      (resolve, reject) => {
        let code = 200;
        const req = {
          url: path,
          method: path === "/" ? "GET" : "POST",
          body,
          headers: {},
          query: {},
          header: () => "Bearer " + token,
          socket: { destroyed: false },
        };
        const res = Object.assign(new EventEmitter(), {
          locals: {},
          setHeader: () => {},
          status(n: number) {
            code = n;
            return this;
          },
          json(out: Record<string, unknown>) {
            resolve({ status: code, body: out });
            res.emit("close");
          },
        });
        access.requireUser(req as never, res as never, (err?: unknown) => {
          if (err) reject(err);
          else
            router(req as never, res as never, () =>
              reject(Error("unhandled endpoint")),
            );
        });
      },
    );
  };

  process.env.STRATA_CHAMPION_DIRECTION_REVIEW_ENABLED = "true";
  process.env.RAILWAY_GIT_COMMIT_SHA = release;

  const probe = async (p: string, b?: any, expect = 200) => {
    const r = await run(first, p, b);
    assert.equal(r.status, expect, p + ": " + r.status);
    return r.body;
  };
  const initial = await probe("/");
  assert.equal(initial.canChange, true);
  assert.equal(initial.stakeCents, stake);
  const r = await probe("/review", { mode: "REVERSED" });
  const t = { mode: "REVERSED", reviewId: r.reviewId, acknowledged: true };
  await root.query("update public.strata_configured_stake set revision=6");
  await probe("/confirm", t, 409);
  await root.query("update public.strata_configured_stake set revision=5");
  await root.query(
    "insert into private.strata_owner_arm_attempt values ($1,$2,'STARTED',10)",
    [account, first],
  );
  await probe("/confirm", t, 409);
  await root.query(
    "update private.strata_owner_arm_attempt set control_epoch=9",
  );
  await root.query(
    "CREATE FUNCTION corrupt_choice_fixture() RETURNS trigger LANGUAGE plpgsql AS $test$ BEGIN NEW.evidence_digest=repeat('0',64); RETURN NEW; END $test$; CREATE TRIGGER corrupt_choice BEFORE INSERT ON private.strata_champion_direction_choice FOR EACH ROW EXECUTE FUNCTION corrupt_choice_fixture()",
  );
  await probe("/confirm", t, 409);
  assert.equal(
    (
      await root.query(
        "SELECT count(*) AS n FROM private.strata_champion_direction_choice",
      )
    ).rows[0].n,
    "0",
  );
  await root.query(
    "DROP TRIGGER corrupt_choice ON private.strata_champion_direction_choice; DROP FUNCTION corrupt_choice_fixture()",
  );
  console.log("PASS altered evidence rolled back without consuming choice");
  // The following two roles exist only in the empty socket-only synthetic cluster.
  const v1File = readFileSync(
    "docs/qualification/direct-rounding-custody.sql",
    "utf8",
  );
  const v1Start = v1File.indexOf(
    "CREATE FUNCTION private.strata_direct_review_gate_v1(",
  );
  const v1End = v1File.indexOf("$gate$;", v1Start);
  assert(v1Start > 0 && v1End > v1Start);
  await root.query(`
  CREATE ROLE strata_direct_review_writer NOLOGIN NOINHERIT;
  CREATE ROLE strata_direct_review_service LOGIN NOINHERIT;
  ALTER TABLE public.v13_production_account ADD COLUMN kalshi_connection_id uuid;
  CREATE TABLE private.strata_direct_review_custody_v1(
    id uuid,owner_user_id uuid,account_id text,financial_account_id uuid,provider_connection_id uuid,
    service_binding jsonb,execution_fingerprint text,verification_fingerprint text,
    configured_at timestamptz,valid_until timestamptz,revoked_at timestamptz);
  CREATE TABLE private.strata_direct_rounding_authority(account_id text,owner_user_id uuid,
    scope_generation bigint,state text,revoked_at timestamptz,run_binding jsonb,review_record_digest text);
  CREATE TABLE private.strata_runtime_auth_user_v1(id uuid,email_confirmed_at timestamptz,banned_until timestamptz);
  CREATE TABLE private.kalshi_connection_credentials(owner_user_id uuid,financial_account_id uuid,
    provider_connection_id uuid,key_fingerprint text,role text,revoked_at timestamptz,verified_at timestamptz,verification_reason text);
  CREATE VIEW private.strata_maintenance_flat_v1 WITH(security_barrier=true) AS
    SELECT id AS account_id FROM public.v13_production_account a WHERE a.reserved_micros=0
    AND NOT EXISTS (SELECT FROM public.v13_production_position p WHERE p.account_id=a.id AND p.quantity_hundredths<>0)
    AND NOT EXISTS (SELECT FROM public.v13_production_intent i WHERE i.account_id=a.id AND i.terminal IS NOT TRUE);
  GRANT USAGE ON SCHEMA private TO strata_direct_review_writer,strata_direct_review_service;
  ${v1File.slice(v1Start,v1End+7)}
  REVOKE ALL ON FUNCTION private.strata_direct_review_gate_v1(uuid,jsonb,uuid,text,text) FROM PUBLIC;
  ALTER FUNCTION private.strata_direct_review_gate_v1(uuid,jsonb,uuid,text,text) OWNER TO strata_direct_review_writer;
  `);
  const diagnostic = {
    deploymentId: provider,
    diagnosticSha: "3".repeat(40),
    observedAtMs: Date.parse("2026-01-02T00:00:00Z"),
    keyMetadataDigest: "d".repeat(64),
    balanceResponseDigest: "e".repeat(64),
    receiptDigest: "",
  };
  diagnostic.receiptDigest = sha256(
    JSON.stringify({
      kind: "DIRECT_SCOPE_REVIEW_ONLY_V1",
      executionAuthority: "NONE",
      accountId: account,
      subaccount: 1,
      exchangeIndex: 2,
      executionFingerprint: "a".repeat(64),
      verificationFingerprint: "b".repeat(64),
      observedAtMs: diagnostic.observedAtMs,
      ok: true,
      balanceResponseDigest: diagnostic.balanceResponseDigest,
      keyMetadataDigest: diagnostic.keyMetadataDigest,
    }),
  );
  const b = Object.freeze({
    mode: "OWNER_ONLY" as const,
    projectId: first,
    environmentId: second,
    serviceId: session1,
    issuerRevision: release,
    issuerSourceDigest: "8".repeat(64),
    authIssuer: host + "/auth/v1",
    diagnostic:Object.freeze(diagnostic),
    documentationPolicyDigest: policyDigest,
  });
  const scope = Object.freeze({
    binding: b,
    runMode: true,
    custodyId: custody,
  });
  await root.query(
    "UPDATE public.v13_production_account SET kalshi_connection_id=$1",
    [connection],
  );
  await root.query(
    "INSERT INTO private.strata_direct_review_custody_v1 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'2026-10-10Z',clock_timestamp()+interval '1 hour',NULL)",
    [
      custody,
      first,
      account,
      connection,
      provider,
      b,
      "a".repeat(64),
      "b".repeat(64),
    ],
  );
  await root.query(
    "INSERT INTO private.strata_runtime_auth_user_v1 VALUES ($1,clock_timestamp(),NULL)",
    [first],
  );
  for (const [role, fp] of [
    ["restricted_execution", "a"],
    ["verification", "b"],
  ])
    await root.query(
      "INSERT INTO private.kalshi_connection_credentials VALUES($1,$2,$3,$4,$5,NULL,clock_timestamp(),'credential_verified')",
      [first, connection, provider, fp.repeat(64), role],
    );
  const originBinding={...b, issuerRevision:heldRelease, issuerSourceDigest:source};
  await root.query(
    "INSERT INTO private.strata_direct_review_custody_v1 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'2026-10-06Z','2026-10-09Z','2026-10-10Z')",
    [oldCustody,first,account,connection,provider,originBinding,"a".repeat(64),"b".repeat(64)]
  );
  // The original single-build predicate admits no mixed-build class receipt.
  const same = await root.query("SELECT count(*)::int AS n FROM private.strata_class_review_v2 cr WHERE cr.release_sha=($1::jsonb->>'issuerRevision')", [b]);
  assert.equal(same.rows[0].n,0);
  console.log("PASS held receipt and replacement differ; prior single-release condition matches zero rows");
  const snapshotSQL=readFileSync("snapshot.fragment.sql","utf8");
  // Use the actual review definitions. Never trust hashes read from this fixture
  // as the expected values. Extract just the three views, not the migrations.
  const readView = (path:string, name:string) => {
    const sql = readFileSync(path,"utf8");
    const key = "CREATE VIEW private." + name + " WITH";
    const start = sql.indexOf(key), end = sql.indexOf(";", start);
    assert.ok(start >= 0 && start === sql.lastIndexOf(key) && end > start);
    return sql.slice(start,end+1);
  };
  await root.query(`
    ALTER TABLE private.strata_runtime_auth_user_v1 RENAME TO auth_record_fixture;
    ALTER TABLE private.strata_current_class_v2 RENAME TO class_record_fixture;
    ALTER TABLE auth.users ADD COLUMN email text, ADD COLUMN email_confirmed_at timestamptz, ADD COLUMN banned_until timestamptz;
    UPDATE auth.users u SET email_confirmed_at=f.email_confirmed_at FROM private.auth_record_fixture f WHERE u.id=f.id;
    GRANT USAGE ON SCHEMA auth TO postgres;
    GRANT SELECT(id,email,email_confirmed_at,banned_until) ON auth.users TO postgres;
    CREATE TABLE private.strata_class_revocation_v2(policy_id text PRIMARY KEY,decision text NOT NULL);
    CREATE TABLE private.strata_economic_exit_discharge_cancel(owner_user_id uuid,request_id uuid);
    ALTER TABLE private.kalshi_account_worker_lease ADD COLUMN fencing_token bigint, ADD COLUMN financial_account_id uuid, ADD COLUMN released_at timestamptz;
    CREATE TABLE private.strata_economic_exit_discharge (
      booking_digest text,
      booking_request_id uuid,
      client_order_id text,
      control_epoch bigint,
      entry_intent_id text,
      execution_account_id text,
      exit_capability_digest text,
      exit_dispatch_at timestamp with time zone,
      exit_intent_id text,
      exit_request jsonb,
      marker_order_digest text,
      owner_user_id uuid,
      posted_revision bigint,
      prior_control_epoch bigint,
      prior_revision bigint,
      prior_worker_fence bigint,
      request_id uuid,
      reservation_id uuid,
      settlement_digest text,
      settlement_event_id text,
      trading_authorized boolean,
      transport_outcome text,
      worker_fence bigint
    );
    CREATE TABLE private.strata_economic_settlement_cancel (
      owner_user_id uuid,
      request_id uuid
    );
    CREATE TABLE private.strata_economic_settlement_receipt (
      control_epoch bigint,
      entry_intent_id text,
      execution_account_id text,
      exit_intent_id text,
      owner_user_id uuid,
      payload jsonb,
      payload_digest text,
      posted_revision bigint,
      request_id uuid,
      reservation_id uuid,
      settlement_digest text,
      settlement_event_id text,
      trading_authorized boolean,
      transport_outcome text,
      worker_fencing_token bigint
    );
    ALTER TABLE private.strata_emergency_exit_reservations ADD COLUMN order_digest text, ADD COLUMN owner_user_id uuid, ADD COLUMN reservation_id uuid, ADD COLUMN trading_authorized boolean, ADD COLUMN worker_fencing_token bigint;
    CREATE TABLE private.strata_protective_exit_local_no_send (
      client_order_id text,
      reservation_id uuid
    );
    ALTER TABLE public.v13_production_account ADD COLUMN revision bigint;
    CREATE TABLE public.v13_production_event (
      account_id text,
      cash_delta_micros bigint,
      digest text,
      event_id text,
      intent_id text,
      kind text,
      occurred_at timestamp with time zone,
      payload jsonb,
      pnl_micros bigint
    );
    ALTER TABLE public.v13_production_intent ADD COLUMN id text, ADD COLUMN capability_digest text, ADD COLUMN dispatch_at timestamp with time zone, ADD COLUMN filled_hundredths bigint, ADD COLUMN kind text, ADD COLUMN parent_id text, ADD COLUMN request jsonb;
    ALTER TABLE public.v13_production_position ADD COLUMN id text, ADD COLUMN basis_micros bigint;
    DROP VIEW private.strata_maintenance_flat_v1;
    ${readView("docs/qualification/owner-maintenance.sql","strata_maintenance_flat_v1")}
    ${readView("docs/qualification/champion-v2-install.sql","strata_current_class_v2")}
    ${readView("supabase/migrations/20261125183143_audit_runtime_least_privilege.sql","strata_runtime_auth_user_v1")}
    GRANT SELECT ON private.strata_current_class_v2 TO strata_api_runtime;
    ALTER TABLE private.kalshi_connection_credentials ADD COLUMN fixture_excluded text;
    ALTER TABLE private.strata_champion_direction_choice ENABLE ROW LEVEL SECURITY;
    ALTER TABLE private.strata_owner_arm_attempt ENABLE ROW LEVEL SECURITY;
    ALTER TABLE private.strata_champion_direction_review ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.v13_production_account ENABLE ROW LEVEL SECURITY;
    ALTER TABLE private.kalshi_account_worker_lease ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.v13_live_money_policy ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.strata_configured_stake ENABLE ROW LEVEL SECURITY;
    ALTER TABLE private.strata_class_review_v2 ENABLE ROW LEVEL SECURITY;
    ALTER TABLE private.strata_direct_review_custody_v1 ENABLE ROW LEVEL SECURITY;
    ALTER TABLE private.strata_direct_rounding_authority ENABLE ROW LEVEL SECURITY;
    ALTER TABLE private.strata_owner_bot_selection ENABLE ROW LEVEL SECURITY;
    ALTER TABLE private.kalshi_connection_credentials ENABLE ROW LEVEL SECURITY;
    CREATE POLICY api_fixture_scope ON private.strata_owner_arm_attempt FOR ALL TO strata_api_runtime
  USING (execution_account_id='${account}') WITH CHECK (false);
CREATE POLICY api_fixture_scope ON public.v13_production_account FOR ALL TO strata_api_runtime
  USING (id='${account}') WITH CHECK (false);
CREATE POLICY api_fixture_scope ON private.kalshi_account_worker_lease FOR ALL TO strata_api_runtime
  USING (execution_account_id='${account}') WITH CHECK (false);
CREATE POLICY api_fixture_scope ON public.v13_live_money_policy FOR ALL TO strata_api_runtime
  USING (execution_account_id='${account}') WITH CHECK (false);
CREATE POLICY api_fixture_scope ON public.strata_configured_stake FOR ALL TO strata_api_runtime
  USING (execution_account_id='${account}') WITH CHECK (false);
CREATE POLICY api_fixture_scope ON private.strata_class_review_v2 FOR ALL TO strata_api_runtime
  USING (account_id='${account}') WITH CHECK (false);
CREATE POLICY api_fixture_scope ON private.strata_owner_bot_selection FOR ALL TO strata_api_runtime
  USING (execution_account_id='${account}') WITH CHECK (false);
    DO $fixture$
    DECLARE item record;
    BEGIN
      FOR item IN SELECT oid::regclass AS rel,relkind FROM pg_class WHERE relnamespace IN ('private'::regnamespace,'public'::regnamespace) AND relkind IN ('r','v')
      LOOP
         EXECUTE format('ALTER %s %s OWNER TO postgres', CASE item.relkind WHEN 'v' THEN 'VIEW' ELSE 'TABLE' END,item.rel);
      END LOOP;
    END $fixture$;
  `);
  // The already isolated bootstrap validates the actual server settings.
  // It writes no host details and confers no extra privileges on the installer.
  await root.query(`
    DO $local$
    BEGIN
      IF (session_user='supabase_admin' AND current_user=session_user
        AND current_setting('listen_addresses')='' AND inet_server_addr() IS NULL AND inet_client_addr() IS NULL
        AND current_setting('unix_socket_directories') ~ '^/private/tmp/strata-direction-fixture[.][A-Za-z0-9]{8}$'
        AND current_setting('server_version_num')::int/10000=17) IS NOT TRUE
        THEN RAISE EXCEPTION 'fixture_locality_unverified'; END IF;
      CREATE UNLOGGED TABLE private.socket_only_fixture_verified(marker boolean);
    END $local$;
  `);
  const inactive=readFileSync("snapshot-schema.test.sql","utf8");
  async function installationRefused(statement:string, expected:RegExp | {code:string}) {
    try {
      await assert.rejects(operator.query(statement), expected);
      console.log("PASS installer refusal",String(expected instanceof RegExp ? expected.source : expected.code));
    } catch (e) {
      const state=(e as {actual?: {code?: string;message?: string}}).actual;
      const code=state?.code ?? "NO_REFUSAL";
      console.log("CASE installer", String(expected instanceof RegExp ? expected.source : expected.code),
        /^([A-Z0-9]{5}|NO_REFUSAL)$/.test(code)?code:"OTHER",
        ["disposable_comparison_only","fresh_stopped_managed_profile_required","disabled_comparison_acl_mismatch","direction_operator_required","direction_stopped_flat_required","direction_catalog_ineligible","direction_unexpected_access"].find(s=>state?.message===s) ?? "unclassified");
      throw e;
    } finally {await operator.query("ROLLBACK")}
    assert.equal((await root.query("SELECT to_regrole('strata_direction_probe') IS NULL AND to_regrole('strata_direction_snapshot') IS NULL AND NOT EXISTS(SELECT FROM pg_proc WHERE proname='strata_direction_probe_v2') AS clean")).rows[0].clean,true);
  }
  await installationRefused(inactive.replace("private.socket_only_fixture_verified","private.absent_fixture"),/disposable_comparison_only/);
  await installationRefused(inactive.replace("private.class_record_fixture","private.absent_fixture"),/disposable_comparison_only/);
  await root.query("BEGIN");
  try {
    await root.query("SELECT execution_account_id FROM private.kalshi_account_worker_lease FOR UPDATE");
    await installationRefused(inactive,{code:"55P03"});
  } finally {await root.query("ROLLBACK")}
  await installationRefused(inactive.replace("DO $check$","UPDATE private.kalshi_account_worker_lease SET arm_requested=true; DO $check$"),/disabled_comparison_acl_mismatch/);
  assert.equal((await root.query("SELECT bool_and(NOT arm_requested) as ok FROM private.kalshi_account_worker_lease")).rows[0].ok,true);
  console.log("PASS required isolated fixture, concurrent lease lock refused without waiting, late lease drift rolled back");
  await root.query("UPDATE private.kalshi_account_worker_lease SET arm_requested=true");
  await installationRefused(inactive,/fresh_stopped_managed_profile_required/);
  await root.query("UPDATE private.kalshi_account_worker_lease SET arm_requested=false");
  await installationRefused(inactive.replace("BEGIN\n  IF (session_user='strata_direction_probe'", "BEGIN\n  -- drift\n  IF (session_user='strata_direction_probe'"),/disabled_comparison_acl_mismatch/);
  await installationRefused(inactive.replace("REVOKE CREATE ON SCHEMA private FROM strata_direction_snapshot;",""),/disabled_comparison_acl_mismatch/);
  assert.match(inactive,/NOLOGIN/);
  // Exercise the disposable installer with all its own checks. The independent
  // managed review file must then install the same disabled objects on its own.
  assert.ok(inactive.endsWith("COMMIT;\n"));
  await operator.query(inactive.slice(0,inactive.lastIndexOf("COMMIT;"))+"ROLLBACK;");
  const proposed=readFileSync("docs/qualification/direction-reader-disabled.review.sql","utf8");
  const objects=inactive.slice(inactive.indexOf("CREATE ROLE strata_direction_snapshot"),inactive.lastIndexOf("COMMIT;"));
  assert.ok(proposed.includes(objects));
  const beforeRows=async()=> (await root.query(`SELECT to_jsonb(a) AS account,to_jsonb(w) AS lease,
    to_jsonb(t) AS stake,to_jsonb(p) AS policy FROM public.v13_production_account a
    JOIN private.kalshi_account_worker_lease w ON w.execution_account_id=a.id
    JOIN public.strata_configured_stake t ON t.execution_account_id=a.id
    JOIN public.v13_live_money_policy p ON p.execution_account_id=a.id AND p.id=a.policy_id`)).rows;
  const beforeInstall=await beforeRows();
  assert.equal(beforeInstall.length,1);
  await root.query("BEGIN");
  try {
    await root.query("SELECT execution_account_id FROM private.kalshi_account_worker_lease FOR UPDATE");
    await installationRefused(proposed,{code:"55P03"});
  } finally {await root.query("ROLLBACK");}
  const stoppedCases=[
    ["UPDATE private.kalshi_account_worker_lease SET arm_requested=true","UPDATE private.kalshi_account_worker_lease SET arm_requested=false"],
    ["UPDATE public.v13_production_account SET reserved_micros=1","UPDATE public.v13_production_account SET reserved_micros=0"],
    ["UPDATE private.strata_owner_arm_attempt SET control_epoch=10,state='READY'","UPDATE private.strata_owner_arm_attempt SET control_epoch=9,state='STARTED'"],
    ["UPDATE public.v13_production_account SET execution_enabled=true,kill_switch=false","UPDATE public.v13_production_account SET execution_enabled=false,kill_switch=true"],
  ];
  for(const [change,restore] of stoppedCases) {
    await root.query(change!);
    try { await installationRefused(proposed,/direction_stopped_flat_required/); }
    finally {await root.query(restore!);}
  }
  await installationRefused(proposed.replace("DO $read_only$", "UPDATE public.v13_production_account SET reserved_micros=1; DO $read_only$"),/direction_stopped_flat_required/);
  await installationRefused(proposed.replace("DO $read_only$", "GRANT SELECT ON public.v13_live_money_policy TO strata_direction_probe; DO $read_only$"),/direction_unexpected_access/);
  await installationRefused(proposed.replace(directionPins.views.strata_runtime_auth_user_v1,"0".repeat(64)),/direction_catalog_ineligible/);
  await operator.query(proposed);
  await assert.rejects(operator.query(proposed),/direction_catalog_ineligible/);
  await operator.query("ROLLBACK");
  assert.deepEqual(await beforeRows(),beforeInstall);
  console.log("PASS managed proposal, lock conflict, four stopped checks, late drift, extra read, view drift, repeat and unchanged account/lease/policy/stake");
  assert.equal((await root.query("SELECT count(*)::int AS total FROM pg_roles WHERE rolname IN ('strata_direction_probe','strata_direction_snapshot') AND NOT rolcanlogin")).rows[0].total,2);
  await assert.rejects(operator.query(inactive),/fresh_stopped_managed_profile_required/);
  await operator.query("ROLLBACK");
  const journal = readFileSync("docs/qualification/direction-receipt-disabled.review.sql","utf8");
  await operator.query(journal);
  assert.equal((await root.query("SELECT rolcanlogin FROM pg_roles WHERE rolname='strata_direction_recorder'")).rows[0].rolcanlogin,false);
  assert.deepEqual(await beforeRows(),beforeInstall);
  operator.release();await managed.end();
  console.log("PASS managed non-superuser installed two disabled roles, active lease, altered SQL, privilege leak and repeated installation refused");
  // Only the disposable socket database can simulate a distinct probe connection.
  assert.equal((await root.query("SELECT current_setting('listen_addresses')='' AND inet_server_addr() IS NULL AND session_user='supabase_admin' AS isolated")).rows[0].isolated,true);
  await root.query("ALTER ROLE strata_direction_probe LOGIN; ALTER ROLE strata_direction_recorder LOGIN");
  const recorder = db("strata_direction_recorder");
  await assert.rejects(recorder.query("SELECT * FROM private.strata_direction_receipt_v1"),{code:"42501"});
  await assert.rejects(recorder.query("DELETE FROM private.strata_direction_receipt_v1"),{code:"42501"});
  await assert.rejects(recorder.query("SELECT * FROM private.strata_champion_direction_choice"),{code:"42501"});
  await assert.rejects(runtime.query("INSERT INTO private.strata_direction_receipt_v1 DEFAULT VALUES"),{code:"42501"});
  console.log("PASS disabled appender, no reads or deletion, ordinary API cannot record");
  await root.query("SET search_path=pg_catalog");
  const snapshotPins=Object.freeze({body:sha256(snapshotSQL),views:Object.freeze((await root.query(`
    SELECT jsonb_object_agg(relname,encode(sha256(convert_to(pg_get_viewdef(oid,false),'UTF8')),'hex')) AS pins
      FROM pg_class WHERE oid IN ('private.strata_maintenance_flat_v1'::regclass,
       'private.strata_runtime_auth_user_v1'::regclass,'private.strata_current_class_v2'::regclass)
  `)).rows[0].pins)});
  await root.query("RESET search_path");
  assert.deepEqual(snapshotPins, directionPins);
  const observer=db("strata_direction_probe");
  const priorService=db("strata_direct_review_service");
  const statusOnly=await readDirectionProfile(observer);
  assert.deepEqual(statusOnly, {
    event:"private_direction_profile_verified", executionAuthority:"NONE",
    ownerDecisionRecorded:false,workerStarted:false,tradingAuthorized:false,directionRunReady:false,
  });
  await assert.rejects(readDirectionProfile(priorService));
  await root.query("ALTER VIEW private.strata_maintenance_flat_v1 SET (security_barrier=false)");
  try { await assert.rejects(readDirectionProfile(observer),/snapshot_profile_refused/); }
  finally { await root.query("ALTER VIEW private.strata_maintenance_flat_v1 SET (security_barrier=true)"); }
  await root.query("GRANT SELECT ON private.strata_class_revocation_v2 TO strata_direction_probe");
  try { await assert.rejects(readDirectionProfile(observer),/snapshot_profile_refused/); }
  finally { await root.query("REVOKE SELECT ON private.strata_class_revocation_v2 FROM strata_direction_probe"); }
  assert.deepEqual(await readDirectionProfile(observer),statusOnly);
  console.log("PASS restricted profile, three release-pinned views; legacy login, lost barrier and excess read access rejected");
  const oldPrivileges=await root.query(`
    SELECT NOT EXISTS(
      SELECT FROM pg_roles r WHERE r.rolname IN ('strata_direct_review_writer','strata_direct_review_service','strata_api_runtime')
        AND has_function_privilege(r.oid,'private.strata_direction_probe_v2(uuid,jsonb,uuid,text,text,text,jsonb,text,bigint,bigint,bigint,bigint)'::regprocedure,'EXECUTE')
    ) AND NOT EXISTS(
      SELECT FROM pg_roles r WHERE r.rolname IN ('strata_direction_probe','strata_direction_snapshot')
        AND has_function_privilege(r.oid,'private.strata_direct_review_gate_v1(uuid,jsonb,uuid,text,text)'::regprocedure,'EXECUTE')
    ) AND NOT has_column_privilege('strata_direction_snapshot','private.kalshi_connection_credentials','fixture_excluded','SELECT') AS ok`);
  assert.equal(oldPrivileges.rows[0].ok,true);
  console.log("PASS legacy role separation, no V1 call permission, excluded credential column denied");

  // Exercise an actual PG policy round trip without changing any account or
  // granting the reader a writer role. Only the disposable fixture owns this
  // shadow relation. No GRANT on the policy table or authority is added.
  assert.equal(process.env.STRATA_OFFLINE_ORDERS_DISABLED, "true");
  assert.equal((await root.query("SELECT inet_server_addr() IS NULL AS offline")).rows[0].offline,true);
  await root.query(`
    CREATE TABLE private.fixture_direction_policy (
      LIKE public.v13_live_money_policy,
      champion_direction_mode text NOT NULL CHECK (champion_direction_mode IN
        ('CHAMPION_ORIGINAL_OWNER_V1','CHAMPION_REVERSED_OWNER_V1')),
      champion_direction_revision integer NOT NULL CHECK (champion_direction_revision>0),
      PRIMARY KEY(execution_account_id,champion_direction_revision)
    );
    ALTER TABLE private.fixture_direction_policy ENABLE ROW LEVEL SECURITY;
    REVOKE ALL ON private.fixture_direction_policy FROM PUBLIC;
    GRANT SELECT ON private.fixture_direction_policy TO strata_api_runtime;
    CREATE POLICY read_self ON private.fixture_direction_policy FOR SELECT TO strata_api_runtime
      USING (created_by=current_setting('strata.direction_owner',true)
        AND approved_by=current_setting('strata.direction_owner',true));
  `);
  type FixtureStored = { policy: V13ApprovedLiveMoneyPolicy; row: Record<string, unknown> };
  let stored: FixtureStored | undefined;
  const prepareStorage = async (choice: ConfirmedDirection) => {
    const r = choice.input.request;
    assert.equal(r.account,account);
    assert.equal(r.owner,first);
    assert.equal(r.predecessor,p.policyHash);
    assert.equal(r.allInCents,stake);
    const policy: V13ApprovedLiveMoneyPolicy = {
      ...p, id: "class-v2-" + release + "-" + "6".repeat(64),
      version: p.version+1, supersedesPolicyId: p.id, approvedAt: new Date(),
      championDirectionMode: r.mode, championDirectionRevision: r.directionRevision,
    };
    policy.policyHash = computeV13LiveMoneyPolicyHash(policy);
    const names = Object.entries(policy).map(([k,v]) => [k.replace(/[A-Z]/g, c=>"_"+c.toLowerCase()),v]);
    assert.ok(names.every(([k]) => typeof k === "string" && /^[a-z_]+$/.test(k)));
    const result = await root.query(
      "INSERT INTO private.fixture_direction_policy (" + names.map(x=>x[0]).join(",") + ") VALUES (" +
      names.map((_,i)=>"$"+(i+1)).join(",") + ")", names.map(x=>x[1]));
    assert.equal(result.rowCount,1);
    const reader = await runtime.connect();
    try {
      await reader.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      const acl = await reader.query(`SELECT NOT has_table_privilege(current_user,
        'private.fixture_direction_policy','INSERT,UPDATE,DELETE,TRUNCATE') AND
        current_setting('transaction_read_only')='on' AS safe`);
      assert.equal(acl.rows[0].safe,true);
      await reader.query("SELECT set_config('strata.direction_owner',$1,true)",[second]);
      assert.equal((await reader.query("SELECT * FROM private.fixture_direction_policy")).rowCount,0);
      await reader.query("SELECT set_config('strata.direction_owner',$1,true)",[first]);
      const rows = await reader.query(`SELECT fp.* FROM private.fixture_direction_policy fp
        JOIN private.strata_champion_direction_choice c
          ON c.execution_account_id=fp.execution_account_id AND c.owner_user_id::text=fp.created_by
          AND c.direction_revision=fp.champion_direction_revision
          AND 'CHAMPION_'||c.mode||'_OWNER_V1'=fp.champion_direction_mode
        JOIN public.v13_live_money_policy base ON base.id=fp.supersedes_policy_id
          AND base.execution_account_id=fp.execution_account_id AND base.policy_hash=$1
        JOIN public.strata_configured_stake st ON st.execution_account_id=fp.execution_account_id
          AND st.configured_stake_cents=fp.max_entry_all_in_cents AND st.revision=$2
        WHERE c.review_id=$3 AND c.evidence_digest=$4 AND c.execution_authority IS FALSE
          AND NOT EXISTS (SELECT FROM private.strata_champion_direction_choice newer
            WHERE newer.execution_account_id=c.execution_account_id AND newer.direction_revision>c.direction_revision)`,
        [r.predecessor,r.stakeRevision,r.reviewId,r.confirmation]);
      assert.equal(rows.rowCount,1);
      return { policy, row:rows.rows[0] };
    } finally {
      await reader.query("ROLLBACK");
      reader.release(true);
    }
  };

  // Verify a second synthetic private request. No bearer is relayed by the API.
  let comparedOnce = false;
  const runPrivate = async (override: any = {}) => {
    const token = await new SignJWT({
      aal: override.aal ?? "aal2",
      session_id: override.session ?? session1,
      role: "authenticated",
    })
      .setProtectedHeader({ alg: "ES256" })
      .setSubject(override.owner ?? first)
      .setAudience("authenticated")
      .setIssuer(host + "/auth/v1")
      .setExpirationTime(override.expires ?? expiration)
      .sign(pair.privateKey);
    const req = {
      socket: { destroyed: false },
      header: () => "Bearer " + token,
      headers: {},
    };
    const response = Object.assign(new EventEmitter(), {
      locals: {},
      status() {
        return this;
      },
      json() {
        throw Error("authentication refused");
      },
    });
    let result: any;
    await access.requireUser(req as never, response as never, () => {
      // Simulate a verified internal handoff reconstructed in an independent
      // JavaScript heap. The input is never taken from the user request.
      const data=structuredClone(override.bound);
      Object.freeze(data.input.request);Object.freeze(data.input);
      if (!override.mutable) Object.freeze(data);
      if (override.close) response.emit("close");
      if (override.record) {
        result = attestStoppedDirection(observer, override.record, scope, data,
          override.signal ?? new AbortController().signal);
        return;
      }
      result = verifiedStoppedHandoff((match) => {
        if (override.exercise) override.exercise(match, () => response.emit("close"));
        if (override.bound === captured[0] && !comparedOnce) {
          assert.ok(stored);
          verifyRenewalCase(data,match,p,heldRelease,release,b.issuerSourceDigest,custody,stored);
          comparedOnce = true;
        }
      },override.pool ?? observer, override.scope ?? scope, data,
        override.signal ?? new AbortController().signal,override.pins ?? snapshotPins);
    });
    if (!result) throw Error("missing private response");
    try {
      return await result;
    } finally {
      response.emit("close");
    }
  };
  const countReceipts = async () => (await root.query(
    "SELECT count(*)::int AS n FROM private.strata_direction_receipt_v1 WHERE NOT execution_authority",
  )).rows[0].n;
  const recordOnce = async (bound: ConfirmedDirection, signal: AbortSignal) => {
    assert.equal(await countReceipts(),0);
    await assert.rejects(runPrivate({bound,record:runtime}), /direction_receipt_refused/);
    await assert.rejects(runPrivate({bound,record:recorder,session:session2}));
    await assert.rejects(runPrivate({bound,record:recorder,owner:second}));
    await assert.rejects(runPrivate({bound,record:recorder,close:true}));
    await assert.rejects(runPrivate({bound,record:recorder,signal:AbortSignal.abort()}));
    await assert.rejects(runPrivate({bound:{...bound,observedAt:Date.now()-5001},record:recorder}));
    await root.query("GRANT SELECT ON private.strata_direction_receipt_v1 TO strata_direction_recorder");
    try { await assert.rejects(runPrivate({bound,record:recorder}), /direction_receipt_refused/); }
    finally { await root.query("REVOKE SELECT ON private.strata_direction_receipt_v1 FROM strata_direction_recorder"); }
    assert.equal(await countReceipts(),0);
    console.log("PASS seven writer, identity, close, cancellation, expiry and access-drift denials");
    const duplicate = await Promise.allSettled([
      runPrivate({bound,record:recorder,signal}), runPrivate({bound,record:recorder,signal}),
    ]);
    assert.equal(duplicate.filter(x=>x.status==="fulfilled" && x.value.executionAuthority==="NONE").length,1);
    assert.equal(duplicate.filter(x=>x.status==="rejected" && x.reason.message==="direction_receipt_refused").length,1);
    assert.equal(await countReceipts(),1);
    assert.equal((await runtime.query("SELECT * FROM private.strata_direction_receipt_v1")).rowCount,0);
    const accepted=duplicate.find(x=>x.status==="fulfilled");
    assert.ok(accepted && accepted.status==="fulfilled");
    console.log("PASS concurrent restricted append committed once, replay refused, no session cannot read");
    return accepted.value;
  };
  assert.equal(postCommitCalls, 0, "no comparison on rollback, stale revision or active run");
  const pairResults = await Promise.all([
    run(first, "/confirm", t),
    run(first, "/confirm", t),
  ]);
  assert.deepEqual(pairResults.map((r) => r.status).sort(), [200, 409]);
  // Independently reload the committed non-authorizing inputs through an
  // owner-scoped, read-only connection. This is not a real private deployment.
  const status = pairResults.find((x) => x.status === 200)!.body;
  assert.equal(status.executionEnabled, false);
  assert.equal(postCommitCalls, 1);
  assert.equal(status.directionComparison, "MATCHED_REVIEW_ONLY");
  for (const key of ["input","owner","confirmation","decisionDigest","sessionDigest","observedAt","request","reviewExpires"])
    assert.equal(Object.hasOwn(status,key), false);
  assert.equal(status.liveReady, false);
  const reload = async () => {
    const r = await runtime.connect();
    try {
      await r.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      await r.query("select set_config('strata.direction_owner',$1,true)", [
        first,
      ]);
      const got = await r.query(
        `
        SELECT c.direction_revision, c.review_id,c.evidence_digest,c.execution_authority,c.mode,
          s.revision,s.configured_stake_cents,a.key_fingerprint,a.owner_control_epoch::text epoch,
          a.policy_id, m.policy_hash, live.decision, r.scoped_review#>>'{preview,terms,selectedOn}' AS release,
          r.scoped_review#>>'{preview,terms,selectionRevision}' AS selected, a.id,a.owner_user_id
        FROM public.v13_production_account a JOIN private.strata_champion_direction_choice c
          ON c.execution_account_id=a.id AND c.owner_user_id=a.owner_user_id
        JOIN private.strata_champion_direction_review r USING(review_id)
        JOIN public.strata_configured_stake s ON s.execution_account_id=a.id
        JOIN public.v13_live_money_policy m ON m.id=a.policy_id AND m.state='APPROVED'
        JOIN private.strata_current_class_v2 live ON live.policy_id=m.id
        WHERE a.owner_user_id=$1::uuid AND a.id=$2
        ORDER BY c.direction_revision DESC LIMIT 1`,
        [first, account],
      );
      assert.equal(got.rows.length, 1);
      const z = got.rows[0];
      assert.equal(z.execution_authority, false);
      await r.query("COMMIT");
      return {
        kind: "STOPPED_CHAMPION_DIRECTION_INPUT_V1",
        owner: z.owner_user_id,
        account: z.id,
        release: z.release,
        epoch: z.epoch,
        credential: z.key_fingerprint,
        selectionRevision: Number(z.selected),
        policyId: z.policy_id,
        predecessor: z.policy_hash,
        classDecision: z.decision,
        stakeRevision: z.revision,
        allInCents: z.configured_stake_cents,
        mode: "CHAMPION_" + z.mode + "_OWNER_V1",
        directionRevision: z.direction_revision,
        reviewId: z.review_id,
        confirmation: z.evidence_digest,
        executionAuthority: "NONE",
      };
    } finally {
      r.release(true);
    }
  };
  const initialInput = await reload();
  const input = {
    request: initialInput,
    commitment: status.directionReviewCommitment,
  };
  assert.equal(initialInput.mode, REVERSED);
  assert.equal(initialInput.allInCents, stake);
  assert.equal(digest(input.request), input.commitment);
  const now = Date.now();
  assert.deepEqual(captured[0]!.input, input);
  const bound = captured[0]!;
  assert.equal(comparedOnce,false);
  assert.equal((await runPrivate({bound})).executionAuthority,"NONE");
  assert.ok(comparedOnce);
  await recorder.end();
  const exercise = (match:Awaited<ReturnType<typeof verifiedStoppedHandoff>>) =>
    verifyRenewalCase(bound,match,p,heldRelease,release,b.issuerSourceDigest,custody,stored!);
  const escaped = await runPrivate({ bound });
  assert.throws(() => exercise(escaped), /direction_renewal_unverified/);
  const closed = (match:typeof escaped, close:()=>void) => { close(); exercise(match); };
  await assert.rejects(runPrivate({ bound, exercise:closed }), /owner_arm_current_session_required/);
  const cancellation = new AbortController();
  const interrupted = (match:typeof escaped) => { cancellation.abort(); exercise(match); };
  await assert.rejects(runPrivate({ bound, signal:cancellation.signal, exercise:interrupted }), /direction_renewal_unverified/);
  await assert.rejects(runPrivate({ bound, scope:Object.freeze({...scope,binding:Object.freeze({...b,diagnostic:{...b.diagnostic}})}) }), /direction_renewal_unverified/);
  console.log("PASS escaped comparison, closed response, cancellation after DB read and mutable binding refused");
  const armFence=async()=>{
    const reader=await runtime.connect();
    try {
      await reader.query("BEGIN ISOLATION LEVEL READ COMMITTED READ ONLY");
      await assertChampionDirectionDormant(reader,first,account,true);
    } finally {await reader.query("ROLLBACK");reader.release(true)}
  };
  await assert.rejects(armFence(),/champion_direction_separate_authority_required/);
  await assert.rejects(runPrivate({bound,mutable:true}),/mutable_direction_proof/);
  await assert.rejects(runPrivate({bound,close:true}));
  await assert.rejects(runPrivate({bound,pool:priorService}));
  await assert.rejects(runPrivate({bound,pool:runtime}));
  await assert.rejects(runPrivate({bound,pins:Object.freeze({...snapshotPins,body:"0".repeat(64)})}),/snapshot_pin_refused/);
  await assert.rejects(runPrivate({bound,pins:Object.freeze({...snapshotPins,views:Object.freeze({})})}),/snapshot_pin_refused/);
  await assert.rejects(runPrivate({bound,scope:Object.freeze({...scope,binding:Object.freeze({...b,issuerRevision:"a".repeat(40)})})}),/snapshot_identity_or_time_refused/);
  await assert.rejects(runPrivate({bound,scope:Object.freeze({...scope,custodyId:second})}),/snapshot_terms_refused/);
  console.log("PASS real ARM/START direction guard refused Reversed, eight private reader boundary denials");
  const aborted = new AbortController();
  aborted.abort();
  // Even a matching pair of locally recomputed digests cannot replace
  // the timestamp committed in the database.
  const shifted = bound.observedAt - 1;
  const forged = { ...initialInput, confirmation: digest([
    "STOPPED_DIRECTION_CONFIRMATION_V2", bound.decisionDigest, bound.sessionDigest,
    bound.sessionExpires, shifted, bound.reviewedAt, bound.reviewExpires, initialInput.reviewId,
  ]) };
  for (const override of [
    { owner: second }, { session: session2 }, { aal: "aal1" }, { signal: aborted.signal },
    { bound: { ...bound, sessionDigest: "0".repeat(64) } },
    { bound: { ...bound, sessionExpires: bound.sessionExpires + 1 } },
    { bound: { ...bound, observedAt: shifted } },
    { bound: { ...bound, reviewedAt: bound.reviewedAt - 1, reviewExpires: bound.reviewExpires - 1 } },
    { bound: { ...bound, decisionDigest: "0".repeat(64) } },
    { bound: { ...bound, observedAt: shifted, input: { request: forged, commitment: digest(forged) } } },
    { bound: { ...bound, observedAt: now - 5000 } },
    { bound: { ...bound, observedAt: now + 60_000 } },
    { bound: { ...bound, reviewedAt: now - 60_000, reviewExpires: now } },
    { bound: { ...bound, reviewExpires: bound.reviewExpires + 1 } },
    { bound: { ...bound, input: { ...input, commitment: "0".repeat(64) } } },
    { bound: { ...bound, input: { ...input, request: { ...initialInput, allInCents: stake + 1 } } } },
  ]) await assert.rejects(runPrivate({ bound, ...override }));
  console.log("PASS one post-commit handoff, 16 session, expiry, scope and receipt refusals");
  let phase = 0;
  async function refusal(deny: string, restore: string, expected: string) {
    phase++;
    await root.query(deny);
    try {await assert.rejects(runPrivate({bound}),new RegExp(expected))} finally {await root.query(restore)}
    assert.equal((await runPrivate({bound})).executionAuthority,"NONE");
    if(phase===1||phase%8===0)console.log("PASS restored case",phase,"elapsed ms",Date.now()-bound.observedAt);
  }
  await assert.rejects(observer.query("SELECT * FROM private.strata_champion_direction_choice"),{code:"42501"});
  await assert.rejects(observer.query("UPDATE public.strata_configured_stake SET revision=revision"),{code:"42501"});
  await assert.rejects(observer.query("SELECT private.strata_direct_review_gate_v1(NULL,NULL,NULL,NULL,NULL)"),{code:"42501"});
  const args=[custody, JSON.stringify(b), first,account,bound.sessionDigest,bound.input.request.reviewId,
      JSON.stringify(bound.input.request), bound.decisionDigest,bound.observedAt,bound.sessionExpires,bound.reviewedAt,bound.reviewExpires];
  for(const pool of [runtime,priorService]) await assert.rejects(pool.query(readSQL,args),{code:"42501"});
  assert.equal((await observer.query(readSQL,args)).rows[0].matched,false,"read-write connection");
  const reader=await observer.connect();
  try {
    await reader.query("BEGIN ISOLATION LEVEL READ COMMITTED READ ONLY; SET LOCAL search_path=pg_catalog");
    await reader.query("SELECT set_config('strata.dx_account','different',true),set_config('strata.dx_owner',$1,true)",[second]);
    assert.equal((await reader.query(readSQL,args)).rows[0].matched,true);
    for(const [k,v] of [[2,second],[3,'other'],[4,'2'.repeat(64)],[5,'4'.repeat(64)],
      [6,JSON.stringify({...bound.input.request,allInCents:501})],[7,"9".repeat(64)],
      [8,bound.observedAt-1],[8,bound.observedAt-5000],[9,bound.sessionExpires+1],[10,bound.reviewedAt-1],
      [11,bound.reviewExpires+1]] as const) {
      const changed=args.slice();changed[k]=v;
      assert.equal((await reader.query(readSQL,changed)).rows[0].matched,false);
    }
  } finally {await reader.query("ROLLBACK");reader.release(true)}
  console.log("PASS caller session settings ignored, 11 independent SQL denials for scope, stake, receipt and time");
  console.log("PASS five direct access denials and refusal on read-write connection");
  await refusal("UPDATE private.strata_owner_arm_attempt SET control_epoch=10,state='READY'",
    "UPDATE private.strata_owner_arm_attempt SET control_epoch=9,state='STARTED'","snapshot_terms_refused");
  await refusal("UPDATE private.kalshi_account_worker_lease SET arm_requested=true",
    "UPDATE private.kalshi_account_worker_lease SET arm_requested=false","snapshot_terms_refused");
  await refusal("UPDATE public.v13_production_account SET reserved_micros=1",
    "UPDATE public.v13_production_account SET reserved_micros=0","snapshot_terms_refused");
  await refusal("UPDATE public.v13_production_account SET cash_micros=4999999",
    "UPDATE public.v13_production_account SET cash_micros=40000000","snapshot_terms_refused");
  const slots="private.strata_direct_review_custody_v1";
  const change=(id:string,field:string,value:string)=>`UPDATE ${slots} SET ${field}=${value} WHERE id='${id}'`;
  await refusal(change(custody,"revoked_at","clock_timestamp()"),change(custody,"revoked_at","NULL"),"snapshot_terms_refused");
  for(const [field, value, original] of [
    ["revoked_at","NULL","'2026-10-10Z'"],
    ["revoked_at","'2026-10-10Z'::timestamptz-interval '1 microsecond'","'2026-10-10Z'"],
    ["revoked_at","'2026-10-10Z'::timestamptz+interval '1 microsecond'","'2026-10-10Z'"],
    ["valid_until","'2026-10-11Z'","'2026-10-09Z'"],
    ["valid_until","'2026-10-07Z'","'2026-10-09Z'"],
    ["execution_fingerprint","repeat('9',64)","repeat('a',64)"],
    ["verification_fingerprint","repeat('8',64)","repeat('b',64)"],
    ["provider_connection_id",`'${second}'`,`'${provider}'`],
    ["financial_account_id",`'${second}'`,`'${connection}'`],
    ["owner_user_id",`'${second}'`,`'${first}'`],
  ] as const) {
    await refusal(change(oldCustody,field,value),change(oldCustody,field,original),"snapshot_terms_refused");
  }
  for(const drift of [{issuerRevision:release},{issuerSourceDigest:"9".repeat(64)},{serviceId:second}]){
    await root.query("UPDATE private.strata_direct_review_custody_v1 SET service_binding=$1 WHERE id=$2",[{...originBinding,...drift},oldCustody]);
    try {await assert.rejects(runPrivate({bound}),/snapshot_terms_refused/)}
    finally {await root.query("UPDATE private.strata_direct_review_custody_v1 SET service_binding=$1 WHERE id=$2",[originBinding,oldCustody])}
    assert.equal((await runPrivate({bound})).executionAuthority,"NONE");
  }
  await refusal(`INSERT INTO ${slots} SELECT '${second}',owner_user_id,account_id,financial_account_id,provider_connection_id,service_binding,execution_fingerprint,verification_fingerprint,configured_at,valid_until,revoked_at FROM ${slots} WHERE id='${custody}'`,
    `DELETE FROM ${slots} WHERE id='${second}'`,"snapshot_terms_refused");
  assert.equal((await root.query("SELECT count(*)::int AS n FROM private.strata_class_review_v2 WHERE policy_id=$1 AND decision=$2 AND evidence=$3::jsonb AND release_sha=$4",[p.id,decision,evidence,heldRelease])).rows[0].n,1);
  console.log("PASS linked replacement verified with unchanged prior receipt; 14 missing, ambiguous, stale, owner, routing, time and fingerprint refusals");
  await refusal("UPDATE private.kalshi_connection_credentials SET revoked_at=clock_timestamp() WHERE role='verification'",
    "UPDATE private.kalshi_connection_credentials SET revoked_at=NULL","snapshot_terms_refused");
  await refusal("UPDATE public.strata_configured_stake SET revision=6",
    "UPDATE public.strata_configured_stake SET revision=5","snapshot_terms_refused");
  await refusal("INSERT INTO private.strata_class_revocation_v2 SELECT policy_id,decision FROM private.strata_class_review_v2",
    "DELETE FROM private.strata_class_revocation_v2","snapshot_terms_refused");
  console.log("PASS class revocation invalidates private comparison");
  await refusal("UPDATE auth.users SET banned_until=clock_timestamp()+interval '1 hour'",
    "UPDATE auth.users SET banned_until=NULL","snapshot_terms_refused");
  await refusal("INSERT INTO private.strata_owner_bot_selection SELECT id,owner_user_id,9,'another',NULL,NULL,NULL FROM public.v13_production_account",
    "DELETE FROM private.strata_owner_bot_selection","snapshot_terms_refused");
  // Purely negative test, no approval or authority row is created.
  await refusal("ALTER VIEW private.strata_maintenance_flat_v1 SET (security_barrier=false)",
    "ALTER VIEW private.strata_maintenance_flat_v1 SET (security_barrier=true)","snapshot_profile_refused");
  await refusal("GRANT SELECT(fixture_excluded) ON private.kalshi_connection_credentials TO strata_direction_snapshot",
    "REVOKE SELECT(fixture_excluded) ON private.kalshi_connection_credentials FROM strata_direction_snapshot","snapshot_profile_refused");
  await refusal("GRANT EXECUTE ON FUNCTION private.strata_direction_probe_v2(uuid,jsonb,uuid,text,text,text,jsonb,text,bigint,bigint,bigint,bigint) TO PUBLIC",
    "REVOKE EXECUTE ON FUNCTION private.strata_direction_probe_v2(uuid,jsonb,uuid,text,text,text,jsonb,text,bigint,bigint,bigint,bigint) FROM PUBLIC","snapshot_profile_refused");
  console.log("PASS 9 stopped-state changes, 3 access/view drifts, positive readback after each restore");
  for (const rel of ["strata_owner_arm_attempt","strata_direct_rounding_authority","strata_owner_bot_selection","strata_champion_direction_choice"]) {
    await refusal("CREATE POLICY hide_conflict ON private."+rel+" AS RESTRICTIVE FOR SELECT TO strata_direction_snapshot USING(false)",
      "DROP POLICY hide_conflict ON private."+rel,"snapshot_terms_refused");
  }
  await refusal("ALTER POLICY direction_snapshot_read_v2 ON private.strata_owner_arm_attempt USING (control_epoch<10)",
    "ALTER POLICY direction_snapshot_read_v2 ON private.strata_owner_arm_attempt USING (execution_account_id=current_setting('strata.dx_account',true))","snapshot_terms_refused");
  console.log("PASS five RLS changes that could suppress conflicting rows");
  await refusal("GRANT strata_direction_snapshot TO direction_fixture","REVOKE strata_direction_snapshot FROM direction_fixture","snapshot_profile_refused");
  await refusal("GRANT strata_direction_probe TO direction_fixture","REVOKE strata_direction_probe FROM direction_fixture","snapshot_profile_refused");
  console.log("PASS extra memberships on both roles refused");
  await refusal("ALTER ROLE strata_direction_probe CONNECTION LIMIT 3",
    "ALTER ROLE strata_direction_probe CONNECTION LIMIT 2","snapshot_profile_refused");
  assert.equal(phase,32);
  console.log("PASS changed reader connection budget refused and restored");
  // Re-read the same stored terms through an authenticated restricted request.
  // This checks consistency only. It never requests or mints a run permission.
  assert.equal(process.env.STRATA_OFFLINE_ORDERS_DISABLED, "true");
  assert.equal((await root.query("SELECT inet_server_addr() IS NULL AS offline")).rows[0].offline,true);
  await root.query("ALTER TABLE private.strata_owner_arm_attempt ADD COLUMN request_id uuid");
  const { readDirectionLink } = await import("../../src/lib/strata/ownerDirectionScope");
  const authenticatedRead = async <T>(read:()=>Promise<T>, sid=session1) => {
    const token = await new SignJWT({ aal: "aal2", session_id: sid, role: "authenticated" })
      .setProtectedHeader({ alg: "ES256" }).setSubject(first).setAudience("authenticated")
      .setIssuer(host + "/auth/v1").setExpirationTime(expiration).sign(pair.privateKey);
    const request = { socket: { destroyed: false }, header: () => "Bearer " + token, headers: {} };
    const response = Object.assign(new EventEmitter(), { locals: {}, status() { return this; },
      json() { throw Error("authentication refused"); } });
    let result: Promise<T> | undefined;
    try {
      await access.requireUser(request as never, response as never, () => {
        result = read();
      });
      assert.ok(result);
      return await result;
    } finally {
      response.emit("close");
    }
  };
  const reviewedScope = {
    ownerId: first, accountId: account, releaseSha: release,
    policyId: initialInput.policyId, policyHash: initialInput.predecessor,
    botId: V13_CHAMPION_PARAMETER_SET.id, botSpecHash: V13_CHAMPION_PARAMETER_HASH,
    botRevision: initialInput.selectionRevision, controlEpoch: initialInput.epoch,
    stakeCents: initialInput.allInCents, fingerprint: initialInput.credential,
  };
  const reread = () => authenticatedRead(() => readDirectionLink(runtime,reviewedScope));
  const linked = await reread();
  assert.equal(linked?.commitment, input.commitment);
  assert.equal(linked?.executionAuthority, "NONE");
  const pins = { custodyId:custody, issuerSource:b.issuerSourceDigest };
  const history = (issuer=pins,sid=session1) =>
    authenticatedRead(() => compareRecordedDirection(runtime,reviewedScope,issuer),sid);
  const historyOnly = {verifiedHistory:true,executionAuthority:"NONE",tradingAuthorized:false,releaseAuthorized:false};
  assert.deepEqual(await history(),historyOnly);
  await assert.rejects(history({...pins,custodyId:oldCustody}),/direction_receipt_scope_changed/);
  await assert.rejects(history({...pins,issuerSource:"c".repeat(64)}),/direction_receipt_scope_changed/);
  await assert.rejects(history(pins,session2),/owner_arm_direction_scope_changed/);
  // A fixture administrator changes only the witness input. An independent
  // read must detect even a validly formatted substitute and shifted window.
  const receiptRow=(await root.query("SELECT * FROM private.strata_direction_receipt_v1")).rows[0];
  for(const edit of [
    "decision_digest=repeat('f',64)",
    "observed_ms=observed_ms-1,deadline_ms=deadline_ms-1",
  ]) {
    await root.query("UPDATE private.strata_direction_receipt_v1 SET "+edit);
    try { await assert.rejects(history(),/direction_receipt_scope_changed/); }
    finally {
      await root.query(`UPDATE private.strata_direction_receipt_v1
        SET decision_digest=$1,observed_ms=$2,deadline_ms=$3`,
        [receiptRow.decision_digest,receiptRow.observed_ms,receiptRow.deadline_ms]);
    }
  }
  console.log("PASS original confirmation independently rejects a changed witness digest and shifted clock");
  for (const [change,restore] of [
    ["UPDATE public.strata_configured_stake SET configured_stake_cents=configured_stake_cents+1","UPDATE public.strata_configured_stake SET configured_stake_cents=configured_stake_cents-1"],
    ["UPDATE public.strata_configured_stake SET revision=revision+1","UPDATE public.strata_configured_stake SET revision=revision-1"],
    ["UPDATE public.v13_production_account SET owner_control_epoch=owner_control_epoch+1","UPDATE public.v13_production_account SET owner_control_epoch=owner_control_epoch-1"],
    ["UPDATE private.kalshi_account_worker_lease SET arm_requested=true","UPDATE private.kalshi_account_worker_lease SET arm_requested=false"],
  ] as const) {
    await root.query(change);
    try { await assert.rejects(history(),/owner_arm_direction_scope_changed/); }
    finally { await root.query(restore); }
  }
  assert.deepEqual(await history(),historyOnly);
  const { beginOwnerArm,beginPreparedStart }=await import("../../src/lib/strata/ownerArmStore");
  const requestId="00000000-0000-4000-8000-000000000019";
  const before=await beforeRows();
  const noGrant=/champion_direction_separate_authority_required/;
  await assert.rejects(authenticatedRead(()=>beginOwnerArm({
    owner:first, account, requestId, scopeDigest:"f".repeat(64), sha:release,
    expectedEpoch:initialInput.epoch,reviewedDirection:"REVERSED",
  },runtime)),noGrant);
  await assert.rejects(authenticatedRead(()=>beginPreparedStart(first,requestId,release,runtime)),noGrant);
  assert.deepEqual(await beforeRows(),before);
  console.log("PASS actual ARM and START refuse the receipt alone and preserve account, lease, policy and stake");
  console.log("PASS $5 authenticated readback, changed custody, source, session, amount, revision, epoch and lease refused");
  for (const [column, original, changed] of [
    ["max_quote_age_ms", p.maxQuoteAgeMs, p.maxQuoteAgeMs - 1],
    ["max_fee_evidence_age_ms", p.maxFeeEvidenceAgeMs, p.maxFeeEvidenceAgeMs - 1],
    ["fee_formula_version", p.feeFormulaVersion, "fixture-altered"],
  ] as const) {
    const write = async (value: string | number) => {
      const q = await root.query(`UPDATE public.v13_live_money_policy SET ${column}=$1 WHERE id=$2 AND policy_hash=$3`,
        [value, p.id, p.policyHash]);
      assert.equal(q.rowCount, 1);
    };
    assert.ok(original != null && original !== changed);
    await write(changed);
    try {
      await assert.rejects(reread(), /owner_arm_direction_scope_changed/);
    } finally {
      await write(original);
    }
    assert.deepEqual(await reread(), linked);
  }
  console.log("PASS authenticated owner recheck: three altered financial terms with unchanged stored hash refused, original readback restored");
  const req=await run(first,"/review",{mode:"ORIGINAL"},session2);
  assert.equal(req.status,200);
  const restored=await run(first,"/confirm",{mode:"ORIGINAL",reviewId:req.body.reviewId,acknowledged:true},session2);
  assert.equal(restored.status,200);
  assert.equal(restored.body.liveReady,false);
  assert.equal(restored.body.directionComparison,"MATCHED_REVIEW_ONLY");
  await assert.rejects(runPrivate({bound}),/snapshot_terms_refused/);
  assert.equal((await reload()).mode,ORIGINAL);
  assert.equal((await reload()).allInCents,stake);
  console.log("PASS latest choice in different authenticated session supersedes prior evidence, Original restored at 500 cents");
  await assert.rejects(history(),/owner_arm_direction_scope_changed/);
  assert.equal(await countReceipts(),1);
  console.log("PASS switching to Original supersedes the record without deleting it");
  await armFence();
  console.log("PASS Original clears only the separate direction refusal, no ARM or START");
  await observer.end();await priorService.end();
  assert.equal(
    (
      await root.query(
        "SELECT count(*) FROM private.strata_direct_rounding_authority",
      )
    ).rows[0].count,
    "0",
  );
  assert.equal((await probe("/")).mode, "ORIGINAL");
  const ledger = (
    await root.query(
      "select (select count(*) from private.strata_champion_direction_choice) n,(select count(*) from private.strata_champion_direction_choice where execution_authority) grants,(select count(*) from public.v13_production_intent) orders, execution_enabled,kill_switch from public.v13_production_account",
    )
  ).rows[0];
  assert.deepEqual(ledger, {
    n: "2",
    grants: "0",
    orders: "0",
    execution_enabled: false,
    kill_switch: true,
  });
  console.log(
    "PASS restricted API + PG17: released disabled, stale stake 409, current STARTED 409, duplicate confirmation 200/409, Original restored, 2 receipts, 0 grants or orders",
  );
  root.release();
  await runtime.end();
  await admin.end();
}
main().catch((e) => {
  console.error("offline_isolated_reader_refused", e.code || e.name);
  process.exit(1);
});
