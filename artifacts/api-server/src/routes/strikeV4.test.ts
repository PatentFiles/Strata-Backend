import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import express from "express";
import { SignJWT } from "jose";
import { createStrataAccess, verifySupabaseAccessToken } from "../lib/strata/supabaseAuth";
import { PARAMETER_HASH } from "../lib/strike/v4_0/spec";
import { strikeV4Console, strikeV4NoStore, strikeV4Status } from "./strikeV4";

test("STRIKE handlers stay ahead of the Warren runtime boundary", () => {
  const source = readFileSync("src/routes/strataRouter.ts", "utf8");
  const strike = source.indexOf('router.use("/me/strike-v4", access.requireUser, strikeV4Status())');
  const boundary = source.indexOf("if(deps.warrenRuntimeBoundary)router.use('/me',access.requireUser,deps.warrenRuntimeBoundary)");
  assert.ok(strike > 0 && boundary > strike);
});

const path = "/api/strata/me/strike-v4";
const releaseSha = "ab".repeat(20);
const empty = {
  version: "STRIKE_STATUS_V4", strategyId: "strike-quantitative-v4", strategyVersion: "4.0.0",
  parameterHash: PARAMETER_HASH, releaseSha, mode: "RESEARCH_ONLY", executionAuthority: "NONE",
  liveActivationReady: false, estimate: null, calibration: null, confirmed: null,
};
const estimate = {
  market: "KXBTC15M-26DEC181000-00", observedAtMs: 1797587900000, remainingMs: 100_000,
  yesProbability: 0.61, noProbability: 0.39, uncertainty: 0.03, regime: "NORMAL",
  yesAskMicros: 610001, noAskMicros: null, grossEdgeMicros: -1, netEdgeMicros: -1, feeMicros: 0,
  entryReason: "PASS", exitReason: "FLAT",
};
const calibration = { markets: 123, brier: 0.2, logLoss: 0.56 };
const report = { parameterHash: PARAMETER_HASH, releaseSha, estimate, calibration };

async function fixture(t: TestContext) {
  const env: NodeJS.ProcessEnv = { RAILWAY_GIT_COMMIT_SHA: releaseSha };
  const supabaseUrl = "https://fixture.invalid";
  const key = randomBytes(32);
  const token = (subject: string, aal = "aal2") => new SignJWT({ aal })
    .setProtectedHeader({ alg: "HS256" }).setSubject(subject).setIssuer(`${supabaseUrl}/auth/v1`)
    .setAudience("authenticated").setExpirationTime("5m").sign(key);
  const access = createStrataAccess({
    verifyToken: value => verifySupabaseAccessToken(value, { supabaseUrl, keys: async () => key }),
    roleOf: async () => "STANDARD",
  });
  const app = express();
  app.use(express.json());
  app.use(`${path}/console`, strikeV4NoStore, access.requireUser, strikeV4Console(env));
  app.use(path, strikeV4NoStore, access.requireUser, strikeV4Status(env));
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve())));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const url = `http://127.0.0.1:${address.port}${path}`;
  const a = randomUUID();
  const b = randomUUID();
  const bearer = await token(a);
  async function call(options: { jwt?: string; suffix?: string; method?: string; body?: string; type?: string } = {}) {
    const { jwt = bearer, suffix = "", method = "GET", body, type = "application/json" } = options;
    const req = request(url + suffix, {
      method, headers: {
        ...(jwt && { Authorization: `Bearer ${jwt}` }),
        ...(body && { "Content-Type": type, "Content-Length": Buffer.byteLength(body) }),
        "X-Owner-Id": b,
      },
    });
    const response = once(req, "response");
    req.end(body);
    const [res] = await response;
    let text = "";
    for await (const chunk of res) text += chunk;
    assert.equal(res.headers["cache-control"], "private, no-store");
    assert.ok(!text.includes(a) && !text.includes(b));
    return { status: res.statusCode, allow: res.headers.allow, body: text ? JSON.parse(text) : null };
  }
  return { env, call, a, b, token };
}

async function reporter(t: TestContext, env: NodeJS.ProcessEnv) {
  const dir = await mkdtemp(join(tmpdir(), "strike-v4-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "report.json");
  return async (raw: string) => {
    await writeFile(file, raw);
    env.STRATA_STRIKE_V4_REPORT_FILE = file;
    env.STRATA_STRIKE_V4_REPORT_DIGEST = createHash("sha256").update(raw).digest("hex");
  };
}

test("requires verified AAL2, denies methods including HEAD, parameters and uploads", async t => {
  const { env, call, a, b, token } = await fixture(t);
  for (const jwt of ["", "invalid", await token(a, "aal1")]) {
    assert.equal((await call({ jwt })).status, 401);
  }
  for (const method of ["HEAD", "OPTIONS", "POST", "PUT", "PATCH", "DELETE"]) {
    const result = await call({ method });
    assert.equal(result.status, 405);
    assert.equal(result.allow, "GET");
  }
  assert.equal((await call({ suffix: `?owner=${b}` })).status, 400);
  assert.equal((await call({ suffix: `/${b}` })).status, 404);
  const consoleCall = await call({ suffix: "/console" });
  assert.equal(consoleCall.status, 200);
  assert.equal(consoleCall.body.version, "STRIKE_CONSOLE_V4");
  assert.equal(consoleCall.body.liveActivationReady, false);
  assert.equal(consoleCall.body.selectionEnabled, false);
  assert.equal(consoleCall.body.confirmed, null);
  assert.equal(consoleCall.body.profitabilityEstablished, false);
  assert.equal(consoleCall.body.recorder.status, "UNAVAILABLE");
  assert.equal(consoleCall.body.recorder.ordersSubmitted, 0);
  env.STRATA_STRIKE_RECORDER_ORIGIN = "http://example.invalid";
  assert.equal((await call({ suffix: "/console" })).body.recorder.status, "UNAVAILABLE");
  delete env.STRATA_STRIKE_RECORDER_ORIGIN;
  assert.equal((await call({ body: "{}" })).status, 400);
  assert.equal((await call({ body: JSON.stringify(report), type: "text/plain" })).status, 400);
});

test("console reads a redacted recorder origin and rejects financial claims", async t => {
  const { env, call } = await fixture(t);
  const recorder = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url !== "/health") { res.statusCode = 404; res.end("{}"); return; }
    res.end(JSON.stringify({
      stale: false, brti: "MISSING", credentialsStored: false, ordersSubmitted: 0, financialWrites: 0,
      role: "STRIKE_MARKET_RECORDER",
    }));
  });
  recorder.listen(0, "127.0.0.1");
  await once(recorder, "listening");
  t.after(() => new Promise<void>((resolve, reject) => recorder.close(err => err ? reject(err) : resolve())));
  const address = recorder.address();
  assert.ok(address && typeof address === "object");
  env.STRATA_STRIKE_RECORDER_ORIGIN = `http://127.0.0.1:${address.port}`;
  const missing = await call({ suffix: "/console" });
  assert.equal(missing.status, 200);
  assert.equal(missing.body.recorder.status, "MISSING_BRTI");
  assert.equal(missing.body.liveActivationReady, false);
  assert.equal(missing.body.confirmed, null);
});

test("returns the exact research-only contract, or 503 without a valid deployment SHA", async t => {
  const { env, call } = await fixture(t);
  assert.match(PARAMETER_HASH, /^[0-9a-f]{64}$/);
  env.RAILWAY_GIT_COMMIT_SHA = releaseSha.toUpperCase();
  assert.deepEqual(await call(), { status: 200, allow: undefined, body: empty });
  env.RAILWAY_GIT_COMMIT_SHA = "invalid";
  assert.equal((await call()).status, 503);
  delete env.RAILWAY_GIT_COMMIT_SHA;
  assert.equal((await call()).status, 503);
});

test("two STANDARD tenants see only the same pinned research data, never account state", async t => {
  const { env, call, b, token } = await fixture(t);
  const publish = await reporter(t, env);
  await publish(JSON.stringify(report, null, 2) + "\r\n");
  const other = await token(b);
  for (const result of await Promise.all([call(), call({ jwt: other })])) {
    assert.equal(result.status, 200);
    assert.deepEqual(result.body, { ...empty, estimate, calibration });
  }
  await publish(JSON.stringify({ ...report, estimate: null }));
  assert.deepEqual((await call()).body, { ...empty, calibration });
  await publish(JSON.stringify({ ...report, calibration: null }));
  assert.deepEqual((await call()).body, { ...empty, estimate });
});

test("missing, changed, oversized, off-release or non-redacted reports suppress both fields", async t => {
  const { env, call, b } = await fixture(t);
  const publish = await reporter(t, env);
  const raw = JSON.stringify(report);
  const suppressed = async () => assert.deepEqual((await call()).body, empty);
  await publish(raw);
  await writeFile(env.STRATA_STRIKE_V4_REPORT_FILE!, raw + "\n");
  await suppressed();
  await publish(raw);
  delete env.STRATA_STRIKE_V4_REPORT_DIGEST;
  await suppressed();
  await publish(raw);
  await rm(env.STRATA_STRIKE_V4_REPORT_FILE!);
  await suppressed();
  for (const invalid of ["{", raw + " ".repeat(32_768)]) {
    await publish(invalid);
    await suppressed();
  }
  const badEstimates = [
    { owner: b }, { market: `KXBTC15M-${b}` }, { market: "KXBTC15M-CUSTOMER" },
    { regime: "UNKNOWN" }, { entryReason: "BUY" }, { exitReason: "SELL" },
    { yesProbability: 1.1 }, { noProbability: -1 }, { noProbability: 0.8 },
    { remainingMs: -1 }, { observedAtMs: 9e15 },
    { yesAskMicros: 1_000_001 }, { netEdgeMicros: 1.5 }, { feeMicros: -1 },
  ];
  for (const delta of [
    { releaseSha: "c".repeat(40) }, { parameterHash: "d".repeat(64) },
    { executionAuthority: "LIVE" }, { confirmed: null }, { owner: b }, { estimate: undefined },
    { calibration: { ...calibration, owner: b } }, { calibration: { ...calibration, markets: 0.5 } },
    { calibration: { ...calibration, logLoss: -1 } },
    ...badEstimates.map(fields => ({ estimate: { ...estimate, ...fields } })),
  ]) {
    await publish(JSON.stringify({ ...report, ...delta }));
    await suppressed();
  }
});
