import {exerciseReadOnly} from "./phaseDryRun";
import {assertChampionDirectionDormant} from "../../../artifacts/api-server/src/lib/strata/championDirectionFence";
// Only on an empty disposable PG17 cluster inside the orders-disabled test sandbox.
import assert from "node:assert/strict";
import {
  V13_CHAMPION_PARAMETER_HASH,
  V13_CHAMPION_PARAMETER_SET,
  V13_ENTRY_POLICY_VERSION,
} from "@workspace/v13-strategy";
import { digest } from "../../../artifacts/api-server/src/lib/v13-production/types";
import {
  ORIGINAL,
  REVERSED,
} from "../../../artifacts/api-server/src/lib/v13-production/championDirection";
import { computeV13LiveMoneyPolicyHash } from "../../../artifacts/api-server/src/lib/v13MoneyPolicyCodec";
import { CLASS_IOC_V2 } from "../../../artifacts/api-server/src/lib/v13ClassIocTerms";
import type { V13ApprovedLiveMoneyPolicy } from "../../../artifacts/api-server/src/lib/v13LiveMoneyRisk";
const originalRelease = "a".repeat(40),
  originId = "00000000-0000-4000-8000-000000000008",
  originSource = "d".repeat(64),
  release = "06f8b2fff899e7d5713c16bd3efd663089bddd9f",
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
import { championDirectionRouter } from "../../../artifacts/api-server/src/lib/strata/ownerChampionDirection";
import { inspectDirectionInput } from "../../../artifacts/api-server/src/direct-review/inspectDirectionInput";

import {
  verifySupabaseAccessToken,
  createStrataAccess,
} from "../../../artifacts/api-server/src/lib/strata/supabaseAuth";

import {
  sha256,
  policyDigest,
} from "../../../artifacts/api-server/src/lib/strata/directRoundingReviewEvidence";
import { compareHeldDirectionV2 } from "./compareHeldDirectionV2";
import pg from "pg";
import { readdirSync, readFileSync, lstatSync, realpathSync } from "node:fs";
async function main() {
  // Deliberately Linux-only, disposable network-none test. Nothing may connect
  // before the process, privilege and socket-directory restrictions pass.
  assert.equal(process.platform,"linux");
  assert.equal(process.env.NODE_ENV,"test");
  assert.equal(process.getuid?.(),999);
  assert.deepEqual(readdirSync("/sys/class/net"),["lo"]);
  const procStatus = readFileSync("/proc/self/status","utf8");
  assert.match(procStatus,/^CapEff:\s+0+$/m);
  assert.match(procStatus,/^NoNewPrivs:\s+1$/m);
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
  const info=lstatSync(socket!);
  assert.ok(info.isDirectory() && !info.isSymbolicLink() && realpathSync(socket!)===socket);
  assert.equal(info.uid,process.getuid?.());
  assert.equal(info.mode & 0o777,0o700);
  const db = (user: string) =>
    new pg.Pool({ user, host: socket, database: "postgres", max: 3 });
  const admin = db("postgres");
  const root = await admin.connect();
  assert.equal(
    (
      await root.query(
        "SELECT current_setting('listen_addresses')='' AND current_setting('server_version_num')::int BETWEEN 170000 AND 179999 AND to_regnamespace('private') IS NULL AS private_fixture",
      )
    ).rows[0].private_fixture,
    true,
  );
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
    source = "7777777777777777777777777777777777777777777777777777777777777777";
  const account =
    "strata-account-" + sha256("strata:v13:" + provider + ":1:2").slice(0, 24);
  const p = policy(),
    amount = stake;
  Object.assign(p, {
    id: "class-v2-" + originalRelease + "-" + "2".repeat(64),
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
  Object.assign(p, { executionAccountId: account });
  const evidence = {
    custody:originId,
    source:originSource,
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
    sha: originalRelease,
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
  p.id = "class-v2-" + originalRelease + "-" + decision;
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
      originalRelease,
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
  await root.query(
    readFileSync("docs/qualification/champion-direction-review.sql", "utf8"),
  );
  const runtime = db("direction_fixture");
  const dbFor = () => ({
    connect: async () => {
      let c = await runtime.connect(),
        query = c.query.bind(c);
      return {
        query: async (...args) => {
          try {
            return await query(...args);
          } catch (e) {
            throw e;
          }
        },
        release: () => c.release(),
      };
    },
  });
  const session1 = "00000000-0000-4000-8000-000000000003",
    session2 = "00000000-0000-4000-8000-000000000004";
  const expiration = Math.floor(Date.now() / 1000) + 600;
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
      db: dbFor(),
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
  const pairResults = await Promise.all([
    run(first, "/confirm", t),
    run(first, "/confirm", t),
  ]);
  assert.deepEqual(pairResults.map((r) => r.status).sort(), [200, 409]);
  // Independently reload the committed non-authorizing inputs through an
  // owner-scoped, read-only connection. This is not a real private deployment.
  const status = pairResults.find((x) => x.status === 200)!.body;
  assert.equal(status.executionEnabled, false);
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
  const body = readFileSync(
    "research/champion-direction-review/held-link/direction-held-compare-v2.fragment.sql",
    "utf8",
  );
  const keySig =
    "private.strata_held_direction_compare_v2(uuid,jsonb,uuid,text,text,text)";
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
  CREATE ROLE strata_direction_compare_service LOGIN NOINHERIT;
  CREATE ROLE strata_direction_compare_reader NOLOGIN NOINHERIT;
  GRANT USAGE ON SCHEMA private TO strata_direction_compare_service,strata_direction_compare_reader;
  GRANT SELECT(account_kill,arm_requested,credential_fingerprint,execution_account_id,owner_user_id,state) ON private.kalshi_account_worker_lease TO strata_direction_compare_reader;
  GRANT SELECT(financial_account_id,key_fingerprint,owner_user_id,provider_connection_id,revoked_at,role,verification_reason,verified_at) ON private.kalshi_connection_credentials TO strata_direction_compare_reader;
  GRANT SELECT(confirmed_at,direction_revision,evidence_digest,execution_account_id,execution_authority,mode,owner_user_id,review_id) ON private.strata_champion_direction_choice TO strata_direction_compare_reader;
  GRANT SELECT(created_at,direction_revision,execution_account_id,expires_at,mode,owner_user_id,review_id,scoped_review,session_digest) ON private.strata_champion_direction_review TO strata_direction_compare_reader;
  GRANT SELECT(account_id,confirmed_at,decision,evidence,owner_id,policy_hash,policy_id,predecessor,release_sha) ON private.strata_class_review_v2 TO strata_direction_compare_reader;
  GRANT SELECT(decision,policy_id) ON private.strata_current_class_v2 TO strata_direction_compare_reader;
  GRANT SELECT(account_id,configured_at,execution_fingerprint,financial_account_id,id,owner_user_id,provider_connection_id,revoked_at,service_binding,valid_until,verification_fingerprint) ON private.strata_direct_review_custody_v1 TO strata_direction_compare_reader;
  GRANT SELECT(account_id,owner_user_id,review_record_digest,revoked_at,run_binding,scope_generation,state) ON private.strata_direct_rounding_authority TO strata_direction_compare_reader;
  GRANT SELECT(account_id) ON private.strata_maintenance_flat_v1 TO strata_direction_compare_reader;
  GRANT SELECT(control_epoch,execution_account_id,state) ON private.strata_owner_arm_attempt TO strata_direction_compare_reader;
  GRANT SELECT(bot_fingerprint,bot_id,execution_account_id,owner_user_id,policy_hash,release_sha,revision) ON private.strata_owner_bot_selection TO strata_direction_compare_reader;
  GRANT SELECT(banned_until,email_confirmed_at,id) ON private.strata_runtime_auth_user_v1 TO strata_direction_compare_reader;
  GRANT SELECT(configured_stake_cents,execution_account_id,revision,risk_capital_cents,risk_preset_id,risk_preset_revision) ON public.strata_configured_stake TO strata_direction_compare_reader;
  GRANT SELECT(approved_at,approved_by,capital_limit_cents,created_by,entry_limit_source,entry_time_in_force,execution_account_id,fee_formula_version,fee_policy_version,fee_source_url,id,max_daily_loss_cents,max_entry_all_in_cents,max_entry_stake_cents,max_fee_evidence_age_ms,max_open_positions,max_quote_age_ms,max_total_loss_cents,policy_hash,require_full_depth,state,strategy_parameter_hash,strategy_parameter_set_id,supersedes_policy_id) ON public.v13_live_money_policy TO strata_direction_compare_reader;
  GRANT SELECT(blocked_reason,cash_micros,cash_precision_verified,commissioned,exchange_index,execution_enabled,id,kalshi_connection_id,key_fingerprint,kill_switch,owner_control_epoch,owner_held_policy,owner_user_id,policy_id,reserved_micros,subaccount) ON public.v13_production_account TO strata_direction_compare_reader;
  CREATE POLICY isolated_choice ON private.strata_champion_direction_choice FOR SELECT TO strata_direction_compare_reader USING (owner_user_id::text=current_setting('strata.direction_owner',true)
    AND execution_account_id=current_setting('strata.direction_account',true));
  CREATE POLICY isolated_review ON private.strata_champion_direction_review FOR SELECT TO strata_direction_compare_reader USING (owner_user_id::text=current_setting('strata.direction_owner',true)
    AND execution_account_id=current_setting('strata.direction_account',true) AND session_digest=current_setting('strata.direction_session',true));
  CREATE TABLE private.offline_unused(probe text);
  ${v1File.slice(v1Start, v1End + 7)}
  REVOKE ALL ON FUNCTION private.strata_direct_review_gate_v1(uuid,jsonb,uuid,text,text) FROM PUBLIC;
  ALTER FUNCTION private.strata_direct_review_gate_v1(uuid,jsonb,uuid,text,text) OWNER TO strata_direct_review_writer;
  CREATE FUNCTION private.strata_held_direction_compare_v2(p_custody uuid,p_binding jsonb,p_subject uuid,p_account text,p_session text,p_review text)
    RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET row_security=on AS $inspect$${body}$inspect$;
  REVOKE ALL ON FUNCTION ${keySig} FROM PUBLIC;
  ALTER FUNCTION ${keySig} OWNER TO strata_direction_compare_reader;
  GRANT EXECUTE ON FUNCTION ${keySig} TO strata_direction_compare_service;`);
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
    issuerSourceDigest: source,
    authIssuer: host + "/auth/v1",
    diagnostic,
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
  await root.query(
    "INSERT INTO private.strata_direct_review_custody_v1 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'2026-01-03Z','2026-10-09Z','2026-10-10Z')",
    [originId,first,account,connection,provider,{...b,issuerRevision:originalRelease,issuerSourceDigest:originSource},"a".repeat(64),"b".repeat(64)]);
  const svc = db("strata_direction_compare_service");

  // Offline only. Check the exact login and both reflexive refusals in PG.
  const baseIssuer = db("strata_direct_review_service");
  try {
    assert.equal((await svc.query('SELECT session_user AS u')).rows[0].u,'strata_direction_compare_service');
    await assert.rejects(baseIssuer.query('SELECT private.strata_held_direction_compare_v2(NULL,NULL,NULL,NULL,NULL,NULL)'),{code:'42501'});
    await assert.rejects(svc.query('SELECT private.strata_direct_review_gate_v1(NULL,NULL,NULL,NULL,NULL)'),{code:'42501'});
    assert.equal((await root.query("SELECT count(*) n FROM pg_roles r CROSS JOIN pg_class t JOIN pg_namespace n ON t.relnamespace=n.oid WHERE n.nspname='private' AND r.rolname IN ('strata_direct_review_service','strata_direct_review_writer') AND t.relname IN ('strata_champion_direction_review','strata_champion_direction_choice','strata_owner_bot_selection','kalshi_account_worker_lease','strata_maintenance_flat_v1') AND has_any_column_privilege(r.oid,t.oid,'SELECT,UPDATE,INSERT,REFERENCES')")).rows[0].n,'0');
    assert.equal((await root.query("SELECT count(*) n FROM pg_roles r CROSS JOIN pg_proc f WHERE r.rolname IN ('strata_direction_compare_service','strata_direction_compare_reader') AND f.proname='strata_direct_review_gate_v1' AND has_function_privilege(r.oid,f.oid,'EXECUTE')")).rows[0].n,'0');
    console.log('PASS PG17 separate login, issuer and comparator mutually denied, five extra relations inaccessible to both issuer roles');
  } finally {await baseIssuer.end();}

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
      result = compareHeldDirectionV2(
        svc,
        override.scope ?? scope,
        override.input ?? input,
      );
    });
    if (!result) throw Error("missing private response");
    try {
      return await result;
    } finally {
      response.emit("close");
    }
  };
  assert.notEqual(initialInput.release,originalRelease);
  assert.equal(initialInput.policyId,"class-v2-"+originalRelease+"-"+decision);
  // The same, otherwise valid, cross-release record must fail the unchanged V1 comparison.
  assert.throws(()=>inspectDirectionInput(input as never,{
    current:{...initialInput} as never,authenticatedOwner:first,issuerRevision:release,
    currentSessionMfa:true,reviewRevoked:false,released:true,flat:true,activeRun:false,
    custodyValidUntil:now+4000,sessionValidUntil:now+4000,observedAt:now
  },now),/direction_issuer_scope_mismatch/);
  console.log("PASS unchanged V1 refused mixed-release review");
  const result = await runPrivate();
  assert.deepEqual(result, {
    reason: "direction_origin_and_choice_match_review_only",
    renewalVerified:false,ownerApprovalIssued:false,
    executionAuthority: "NONE",
    releaseAuthorized: false,
    tradingAuthorized: false,
    reviewRecorded: false,
  });
  console.log(
    "PASS owner confirmation and separate MFA under a different current release, no renewal or authority inferred",
  );
  const validatePhases=async(receipt:any)=>{
    const compared=await runPrivate({input:receipt});
    assert.deepEqual(compared,result);
    const money=await runtime.query("SELECT * FROM public.v13_live_money_policy WHERE id=$1 AND execution_account_id=$2 AND state='APPROVED'",[receipt.request.policyId,account]);
    assert.equal(money.rowCount,1);
    const post=await runtime.query("SELECT configured_stake_cents,revision,risk_preset_id FROM public.strata_configured_stake WHERE execution_account_id=$1",[account]);
    assert.deepEqual(post.rows,[{configured_stake_cents:stake,revision:5,risk_preset_id:preset}]);
    const creds=await root.query("SELECT verification_fingerprint FROM private.strata_direct_review_custody_v1 WHERE id=$1 AND revoked_at IS NULL",[custody]);
    assert.equal(creds.rowCount,1);
    await exerciseReadOnly(receipt,reload,money.rows[0],compared.reason, {
       sessionDigest:sha256(JSON.stringify([first,host + "/auth/v1",session1])),
       verificationFingerprint:creds.rows[0].verification_fingerprint,
       classSource:originSource,classCustodyId:originId,custodyId:custody,issuerSource:b.issuerSourceDigest,
       reviewedTree:"ce1a62a69f89d100507e395dc98cf20d582cd830"
    });
    const c=await runtime.connect();
    try{
      await c.query('BEGIN');
      await c.query("SELECT owner_control_epoch FROM public.v13_production_account WHERE id=$1 AND owner_user_id=$2 FOR UPDATE",[account,first]);
      if(receipt.request.mode===REVERSED)
        await assert.rejects(assertChampionDirectionDormant(c,first,account),/champion_direction_separate_authority_required/);
      else await assertChampionDirectionDormant(c,first,account);
    }finally{await c.query("ROLLBACK");c.release(true);}
  };
  await validatePhases(input);
  console.log("PASS pending reversal still refused by ordinary ARM fence");
  const denies: string[] = [];
  for (const [tag, o] of Object.entries({
    owner: { owner: second },
    session: { session: session2 },
    aal: { aal: "aal1" },
    expiry: { expires: 1 },
    commitment: { input: { ...input, commitment: "f".repeat(64) } },
    grant: {
      input: {
        ...input,
        request: { ...initialInput, executionAuthority: "LIVE" },
      },
    },
    switched: {
      input: { ...input, request: { ...initialInput, mode: ORIGINAL } },
    },
    custody: { scope: Object.freeze({ ...scope, custodyId: second }) },
    source: {
      scope: Object.freeze({
        ...scope,
        binding: Object.freeze({ ...b, issuerSourceDigest: "4".repeat(64) }),
      }),
    },
    release: {
      scope: Object.freeze({
        ...scope,
        binding: Object.freeze({ ...b, issuerRevision: "3".repeat(40) }),
      }),
    },
  })) {
    await assert.rejects(runPrivate(o));
    denies.push(tag);
  }
  const cur=" WHERE id='"+custody+"'", prior=" WHERE id='"+originId+"'";
  const updateSlot="UPDATE private.strata_direct_review_custody_v1 SET ";
  const trials = [
    ["cutover-gap",updateSlot+"revoked_at='2026-10-10Z'::timestamptz-interval '1 microsecond'"+prior,updateSlot+"revoked_at='2026-10-10Z'"+prior],
    ["active-origin",updateSlot+"revoked_at=NULL"+prior,updateSlot+"revoked_at='2026-10-10Z'"+prior],
    ["early-revocation",updateSlot+"valid_until='2026-10-11Z'"+prior,updateSlot+"valid_until='2026-10-09Z'"+prior],
    ["consent-after-origin-expired",updateSlot+"valid_until='2026-10-07Z'"+prior,updateSlot+"valid_until='2026-10-09Z'"+prior],
    ["wrong-account",updateSlot+"account_id='different'"+prior,updateSlot+"account_id='"+account+"'"+prior],
    ["wrong-owner",updateSlot+"owner_user_id='"+second+"'"+prior,updateSlot+"owner_user_id='"+first+"'"+prior],
    ["different-provider",updateSlot+"provider_connection_id='"+second+"'"+prior,updateSlot+"provider_connection_id='"+provider+"'"+prior],
    ["verification-changed",updateSlot+"verification_fingerprint=repeat('9',64)"+prior,updateSlot+"verification_fingerprint=repeat('b',64)"+prior],
    ["predecessor-image",updateSlot+"service_binding=jsonb_set(service_binding,'{issuerSourceDigest}',to_jsonb(repeat('e',64)))"+prior,updateSlot+"service_binding=jsonb_set(service_binding,'{issuerSourceDigest}',to_jsonb(repeat('d',64)))"+prior],
    ["predecessor-release",updateSlot+"service_binding=jsonb_set(service_binding,'{issuerRevision}',to_jsonb(repeat('e',40)))"+prior,updateSlot+"service_binding=jsonb_set(service_binding,'{issuerRevision}',to_jsonb(repeat('a',40)))"+prior],
    ["scope-drift",updateSlot+"service_binding=service_binding||jsonb_build_object('unexpected',true)"+prior,updateSlot+"service_binding=service_binding-'unexpected'"+prior],
    ["extra-custody","INSERT INTO private.strata_direct_review_custody_v1 SELECT '"+second+"',owner_user_id,account_id,financial_account_id,provider_connection_id,service_binding,execution_fingerprint,verification_fingerprint,configured_at,valid_until,revoked_at FROM private.strata_direct_review_custody_v1"+cur,"DELETE FROM private.strata_direct_review_custody_v1 WHERE id='"+second+"'"],
    ["stake-cents-changed","UPDATE public.strata_configured_stake SET configured_stake_cents=configured_stake_cents+1","UPDATE public.strata_configured_stake SET configured_stake_cents=configured_stake_cents-1"],
    ["late-slot",updateSlot+"configured_at=clock_timestamp()"+cur,updateSlot+"configured_at='2026-10-10Z'"+cur],
  
    [
      "lease",
      "update private.kalshi_account_worker_lease set state='owned'",
      "update private.kalshi_account_worker_lease set state='released'",
    ],
    [
      "start",
      "update private.strata_owner_arm_attempt set control_epoch=10",
      "update private.strata_owner_arm_attempt set control_epoch=9",
    ],
    [
      "reserved",
      "update public.v13_production_account set reserved_micros=1",
      "update public.v13_production_account set reserved_micros=0",
    ],
    [
      "exposure",
      "insert into public.v13_production_position select id,1 from public.v13_production_account",
      "delete from public.v13_production_position",
    ],
    [
      "cash",
      "update public.v13_production_account set cash_micros=0",
      "update public.v13_production_account set cash_micros=40000000",
    ],
    [
      "stake",
      "update public.strata_configured_stake set revision=6",
      "update public.strata_configured_stake set revision=5",
    ],
    [
      "class",
      "update private.strata_current_class_v2 set decision=repeat('e',64)",
      "update private.strata_current_class_v2 set decision=(select decision from private.strata_class_review_v2)",
    ],
    [
      "epoch",
      "update public.v13_production_account set owner_control_epoch=11",
      "update public.v13_production_account set owner_control_epoch=10",
    ],
    [
      "expired",
      "update private.strata_direct_review_custody_v1 set valid_until=clock_timestamp()"+cur,
      "update private.strata_direct_review_custody_v1 set valid_until=clock_timestamp()+interval '1 hour'"+cur,
    ],
    [
      "revoked",
      "update private.strata_direct_review_custody_v1 set revoked_at=clock_timestamp()"+cur,
      "update private.strata_direct_review_custody_v1 set revoked_at=NULL"+cur,
    ],
    [
      "verification",
      "update private.kalshi_connection_credentials set revoked_at=clock_timestamp() where role='verification'",
      "update private.kalshi_connection_credentials set revoked_at=NULL",
    ],
    [
      "banned",
      "update private.strata_runtime_auth_user_v1 set banned_until=clock_timestamp()+interval '5 minutes'",
      "update private.strata_runtime_auth_user_v1 set banned_until=NULL",
    ],
    [
      "overgrant",
      "grant select(review_id) on private.strata_champion_direction_choice to strata_direction_compare_service",
      "revoke select(review_id) on private.strata_champion_direction_choice from strata_direction_compare_service",
    ],
    [
      "wrong-selection",
      "insert into private.strata_owner_bot_selection(execution_account_id,owner_user_id,revision,bot_id) select id,owner_user_id,1,'unrelated' from public.v13_production_account",
      "delete from private.strata_owner_bot_selection",
    ],
    [
      "wrong-auth-scope",
      "update private.strata_champion_direction_review set session_digest=repeat('e',64) where review_id in (select review_id from private.strata_champion_direction_choice)",
      "update private.strata_champion_direction_review set session_digest='" +
        sha256(JSON.stringify([first, host + "/auth/v1", session1])) +
        "' where review_id in (select review_id from private.strata_champion_direction_choice)",
    ],
    [
      "financial-consent",
      "update public.v13_live_money_policy set max_entry_all_in_cents=1",
      "update public.v13_live_money_policy set max_entry_all_in_cents=max_entry_stake_cents",
    ],
    [
      "pinned-implementation",
      "alter function " + keySig + " set search_path=public",
      "alter function " + keySig + " set search_path=pg_catalog",
    ],
    [
      "direct-login-can-execute-v1",
      "grant execute on function private.strata_direct_review_gate_v1(uuid,jsonb,uuid,text,text) to strata_direction_compare_service",
      "revoke execute on function private.strata_direct_review_gate_v1(uuid,jsonb,uuid,text,text) from strata_direction_compare_service",
    ],
    [
      "public-execute",
      "grant execute on function " + keySig + " to public",
      "revoke execute on function " + keySig + " from public",
    ],
  ];
  for (const [tag, change, restore] of trials) {
    assert.match(tag,/^[a-z-]+[0-9]*$/);
    await root.query(change);
    await assert.rejects(runPrivate(), undefined, tag);
    denies.push(tag);
    await root.query(restore);
    assert.deepEqual(await runPrivate(), result);
  }
  await assert.rejects(
    svc.query("SELECT * FROM private.strata_champion_direction_choice"),
    { code: "42501" },
  );
  await assert.rejects(
    svc.query(
      "SELECT private.strata_direct_review_gate_v1(NULL,NULL,NULL,NULL,NULL)",
    ),
    { code: "42501" },
  );
  await assert.rejects(
    svc.query(
      "UPDATE public.v13_production_account SET execution_enabled=true",
    ),
    { code: "42501" },
  );
  await assert.rejects(
    runtime.query(
      "SELECT private.strata_held_direction_compare_v2(NULL,NULL,NULL,NULL,NULL,NULL)",
    ),
    { code: "42501" },
  );
  console.log(
    "PASS " + denies.length + " private denials and 4 direct access denials",
  );

  console.log("PASS original private denials plus 14 cross-release cases, checked positive after each restore");
  const r2 = await probe("/review", { mode: "ORIGINAL" });
  const switched = await probe("/confirm", {
    mode: "ORIGINAL",
    reviewId: r2.reviewId,
    acknowledged: true,
  });
  const original = await reload();
  await assert.rejects(runPrivate());
  assert.deepEqual(
    await runPrivate({
      input: {
        request: original,
        commitment: switched.directionReviewCommitment,
      },
    }),
    result,
  );
  await validatePhases({request:original,commitment:switched.directionReviewCommitment});
  // The operator and issuer cannot confuse a subsequently replaced function with this exact comparison.
  await root.query(`CREATE OR REPLACE FUNCTION private.strata_held_direction_compare_v2(p_custody uuid,p_binding jsonb,p_subject uuid,p_account text,p_session text,p_review text)
    RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET row_security=on AS $inspect$${body}\n-- altered source\n$inspect$;`);
  await assert.rejects(
    runPrivate({
      input: {
        request: original,
        commitment: switched.directionReviewCommitment,
      },
    }),
  );
  assert.equal(
    (
      await svc.query(
        "SELECT count(*) FROM pg_catalog.pg_proc WHERE proname='strata_held_direction_compare_v2'",
      )
    ).rows[0].count,
    "1",
  );
  console.log(
    "PASS isolated reader rejects an altered comparator body, login has no direct writer privilege",
  );
  await svc.end();
  assert.equal(original.mode, ORIGINAL);
  assert.equal(original.allInCents, stake);
  assert.equal(original.stakeRevision, 5);
  console.log(
    "PASS prior comparison refused after switch-back. Amount and revision preserved, cents",
    stake,
  );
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
  console.error("offline_direction_comparison_refused",e.name==="AssertionError"?"assertion":"fixture");
  process.exit(1);
});
