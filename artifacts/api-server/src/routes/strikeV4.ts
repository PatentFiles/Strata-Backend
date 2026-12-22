import { createHash } from "node:crypto";
import { constants, open } from "node:fs/promises";
import type { RequestHandler } from "express";
import { deployedGitSha } from "../lib/strata/deployedGitSha";
import { productionDispatch } from "../lib/strike/v4_0/production";
import { selectStrikeStrategy } from "../lib/strike/v4/selection";
import { PARAMETER_HASH, STRIKE } from "../lib/strike/v4_0/spec";

const recorderStatuses = new Set(["UNAVAILABLE", "RECORDING", "STALE", "MISSING_BRTI"]);

const unavailableRecorder = { status: "UNAVAILABLE" as const, credentialsStored: false as const, ordersSubmitted: 0 as const };

function classifyRecorder(health: Record<string, unknown>) {
  if (health.credentialsStored !== false || health.ordersSubmitted !== 0 || health.financialWrites !== 0) return unavailableRecorder;
  if (health.role != null && health.role !== "STRIKE_MARKET_RECORDER") return unavailableRecorder;
  const status = health.stale === true ? "STALE" : health.brti === "MISSING" || health.brti == null ? "MISSING_BRTI" : "RECORDING";
  return { status, credentialsStored: false as const, ordersSubmitted: 0 as const };
}

function recorderOrigin(value: string | undefined, env: NodeJS.ProcessEnv) {
  if (!value) return null;
  try {
    const origin = new URL(value);
    const local = env.NODE_ENV !== "production" && origin.protocol === "http:"
      && (origin.hostname === "127.0.0.1" || origin.hostname === "localhost");
    const railwayPrivate = origin.protocol === "http:" && /^[a-z0-9-]+\.railway\.internal$/.test(origin.hostname);
    const secure = origin.protocol === "https:";
    if ((!local && !railwayPrivate && !secure) || origin.username || origin.password
      || (origin.pathname !== "/" && origin.pathname !== "") || origin.search || origin.hash) return null;
    return origin;
  } catch {
    return null;
  }
}

async function readRecorderFile(file: string) {
  try {
    const handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size < 2 || stat.size > 8_192) return unavailableRecorder;
      const buffer = Buffer.alloc(stat.size);
      const { bytesRead } = await handle.read(buffer);
      if (bytesRead !== stat.size) return unavailableRecorder;
      return classifyRecorder(JSON.parse(buffer.toString("utf8")) as Record<string, unknown>);
    } finally {
      await handle.close();
    }
  } catch {
    return unavailableRecorder;
  }
}

async function readRecorderOrigin(env: NodeJS.ProcessEnv) {
  if (!env.STRATA_STRIKE_RECORDER_ORIGIN) return null;
  const origin = recorderOrigin(env.STRATA_STRIKE_RECORDER_ORIGIN, env);
  if (!origin) return unavailableRecorder;
  try {
    const response = await fetch(new URL("/health", origin), {
      method: "GET", redirect: "error", credentials: "omit", signal: AbortSignal.timeout(2_500),
      headers: { accept: "application/json" },
    });
    if (response.status !== 200 && response.status !== 503) return unavailableRecorder;
    const text = await response.text();
    if (text.length < 2 || text.length > 8_192) return unavailableRecorder;
    return classifyRecorder(JSON.parse(text) as Record<string, unknown>);
  } catch {
    return unavailableRecorder;
  }
}

async function readQualification(env: NodeJS.ProcessEnv) {
  const origin = recorderOrigin(env.STRATA_STRIKE_RECORDER_ORIGIN, env);
  const token = env.STRATA_STRIKE_RECORDER_TOKEN;
  if (!origin || !token || token.length < 32) return null;
  try {
    const response = await fetch(new URL("/qualification", origin), {
      method: "GET", redirect: "error", credentials: "omit", signal: AbortSignal.timeout(8_000),
      headers: { accept: "application/json", authorization: `Bearer ${token}` },
    });
    if (!response.ok) return null;
    const text = await response.text();
    if (text.length < 2 || text.length > 65_536) return null;
    const report = JSON.parse(text) as Record<string, unknown>;
    if (report.rawBrtiExposed !== false || report.credentialsStored !== false || report.ordersSubmitted !== 0
      || report.financialWrites !== 0 || report.profitabilityEstablished !== false) return null;
    return report;
  } catch {
    return null;
  }
}

async function readRecorder(env: NodeJS.ProcessEnv) {
  if (env.STRATA_STRIKE_RECORDER_HEALTH) {
    const local = await readRecorderFile(env.STRATA_STRIKE_RECORDER_HEALTH);
    if (local.status !== "UNAVAILABLE") return local;
  }
  return (await readRecorderOrigin(env)) ?? unavailableRecorder;
}

const MAX_REPORT_BYTES = 8 * 1024;
// Accept only dated BTC15M tickers, never a free-form market label or owner ID.
const market = /^KXBTC15M-\d{2}(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)(?:0[1-9]|[12]\d|3[01])(?:[01]\d|2[0-3])(?:00|15|30|45)(?:-(?:00|15|30|45))?$/;

function exact(value: unknown, keys: string[]): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

const numberIn = (n: unknown, max: number, min = 0) =>
  typeof n === "number" && Number.isFinite(n) && n >= min && n <= max;
const integerIn = (n: unknown, max: number, min = 0) => Number.isSafeInteger(n) && numberIn(n, max, min);
const price = (n: unknown) => n === null || integerIn(n, 1_000_000);
const edge = (n: unknown) => n === null || integerIn(n, 2_000_000, -2_000_000);

function validEstimate(e: unknown) {
  return e === null || (exact(e, [
    "market", "observedAtMs", "remainingMs", "yesProbability", "noProbability", "uncertainty",
    "regime", "yesAskMicros", "noAskMicros", "grossEdgeMicros", "netEdgeMicros", "feeMicros",
    "entryReason", "exitReason",
  ]) && typeof e.market === "string" && market.test(e.market)
    && integerIn(e.observedAtMs, 8.64e15) && integerIn(e.remainingMs, STRIKE.durationMs)
    && numberIn(e.yesProbability, 1) && numberIn(e.noProbability, 1) && numberIn(e.uncertainty, 1)
    && Math.abs(Number(e.yesProbability) + Number(e.noProbability) - 1) <= Number.EPSILON
    && price(e.yesAskMicros) && price(e.noAskMicros) && price(e.feeMicros)
    && edge(e.grossEdgeMicros) && edge(e.netEdgeMicros)
    && (e.regime === "QUIET" || e.regime === "NORMAL" || e.regime === "VOLATILE")
    && (e.entryReason === "PASS" || e.entryReason === "YES_IOC" || e.entryReason === "NO_IOC")
    && (e.exitReason === "HOLD" || e.exitReason === "EXIT" || e.exitReason === "MONITOR" || e.exitReason === "FLAT"));
}

function validCalibration(c: unknown) {
  return c === null || (exact(c, ["markets", "brier", "logLoss"])
    && integerIn(c.markets, Number.MAX_SAFE_INTEGER, 1) && numberIn(c.brier, 1)
    && numberIn(c.logLoss, Number.MAX_SAFE_INTEGER));
}

/** One operator-pinned, redacted research snapshot shared across tenants. */
async function readReport(env: NodeJS.ProcessEnv, releaseSha: string) {
  const file = env.STRATA_STRIKE_V4_REPORT_FILE;
  const digest = env.STRATA_STRIKE_V4_REPORT_DIGEST;
  if (!file || !digest || !/^[a-f0-9]{64}$/.test(digest)) return null;
  try {
    const handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size < 1 || stat.size > MAX_REPORT_BYTES) return null;
      // Bound the read even if the file grows after stat.
      const buffer = Buffer.alloc(stat.size + 1);
      const { bytesRead } = await handle.read(buffer);
      if (bytesRead !== stat.size) return null;
      const bytes = buffer.subarray(0, bytesRead);
      if (createHash("sha256").update(bytes).digest("hex") !== digest) return null;
      const report: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
      if (!exact(report, ["parameterHash", "releaseSha", "estimate", "calibration"])
        || report.parameterHash !== PARAMETER_HASH || report.releaseSha !== releaseSha
        || !validEstimate(report.estimate) || !validCalibration(report.calibration)) return null;
      return { estimate: report.estimate, calibration: report.calibration };
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}

export const strikeV4NoStore: RequestHandler = (_req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  next();
};

export function strikeV4Status(env: NodeJS.ProcessEnv = process.env): RequestHandler {
  return async (req, res) => {
    if (!res.locals.strata?.subject) return void res.status(401).json({ error: "Unauthorized" });
    if (req.path !== "/") return void res.status(404).json({ error: "Not found" });
    // Express implicitly serves HEAD for a GET route. Only literal GET is allowed.
    if (req.method !== "GET") return void res.set("Allow", "GET").status(405).json({ error: "GET only" });
    if (req.originalUrl.includes("?") || req.body !== undefined || req.headers["transfer-encoding"]
      || Number(req.headers["content-length"] ?? 0) !== 0) {
      return void res.status(400).json({ error: "No parameters accepted" });
    }
    const releaseSha = deployedGitSha(env).toLowerCase();
    if (!/^[a-f0-9]{40}$/.test(releaseSha)) return void res.status(503).json({ error: "Release unavailable" });
    const report = await readReport(env, releaseSha);
    res.json({
      version: "STRIKE_STATUS_V4",
      strategyId: STRIKE.id,
      strategyVersion: STRIKE.version,
      parameterHash: PARAMETER_HASH,
      releaseSha,
      mode: "RESEARCH_ONLY",
      executionAuthority: STRIKE.executionAuthority,
      liveActivationReady: false,
      estimate: report?.estimate ?? null,
      calibration: report?.calibration ?? null,
      confirmed: null,
    });
  };
}

/** Aggregate qualification only. Raw BRTI samples and licensed books stay on the recorder volume. */
export function strikeV4Qualification(env: NodeJS.ProcessEnv = process.env): RequestHandler {
  return async (req, res) => {
    if (!res.locals.strata?.subject) return void res.status(401).json({ error: "Unauthorized" });
    if (req.path !== "/") return void res.status(404).json({ error: "Not found" });
    if (req.method !== "GET") return void res.set("Allow", "GET").status(405).json({ error: "GET only" });
    if (req.originalUrl.includes("?") || req.body !== undefined || req.headers["transfer-encoding"]
      || Number(req.headers["content-length"] ?? 0) !== 0) {
      return void res.status(400).json({ error: "No parameters accepted" });
    }
    const report = await readQualification(env);
    res.json({
      version: "STRIKE_QUALIFICATION_V1",
      strategyId: STRIKE.id,
      executionAuthority: "NONE",
      liveActivationReady: false,
      selectionEnabled: false,
      profitabilityEstablished: false,
      confirmedClass: "UNAVAILABLE",
      qualification: report,
      status: report ? "AVAILABLE" : "UNAVAILABLE",
    });
  };
}

/** Expanded research console. The V4 status contract stays unchanged for mixed rollout. */
export function strikeV4Console(env: NodeJS.ProcessEnv = process.env): RequestHandler {
  return async (req, res) => {
    if (!res.locals.strata?.subject) return void res.status(401).json({ error: "Unauthorized" });
    if (req.path !== "/") return void res.status(404).json({ error: "Not found" });
    if (req.method !== "GET") return void res.set("Allow", "GET").status(405).json({ error: "GET only" });
    if (req.originalUrl.includes("?") || req.body !== undefined || req.headers["transfer-encoding"]
      || Number(req.headers["content-length"] ?? 0) !== 0) {
      return void res.status(400).json({ error: "No parameters accepted" });
    }
    const releaseSha = deployedGitSha(env).toLowerCase();
    if (!/^[a-f0-9]{40}$/.test(releaseSha)) return void res.status(503).json({ error: "Release unavailable" });
    const implementationHash = typeof env.STRATA_STRIKE_V4_IMPLEMENTATION_HASH === "string"
      && /^[a-f0-9]{64}$/.test(env.STRATA_STRIKE_V4_IMPLEMENTATION_HASH)
      ? env.STRATA_STRIKE_V4_IMPLEMENTATION_HASH : null;
    const report = await readReport(env, releaseSha);
    const dispatch = productionDispatch();
    const recorder = await readRecorder(env);
    if (!recorderStatuses.has(recorder.status)) return void res.status(503).json({ error: "Recorder unavailable" });
    res.json({
      version: "STRIKE_CONSOLE_V4",
      strategyId: STRIKE.id,
      strategyVersion: STRIKE.version,
      parameterHash: PARAMETER_HASH,
      implementationHash,
      releaseSha,
      mode: "RESEARCH_ONLY",
      executionAuthority: "NONE",
      liveActivationReady: false,
      selectionEnabled: false,
      selectionReason: dispatch.reason,
      estimateClass: report?.estimate ? "ESTIMATED" : "UNAVAILABLE",
      confirmedClass: "UNAVAILABLE",
      estimate: report?.estimate ?? null,
      calibration: report?.calibration ?? null,
      exposure: null,
      confirmed: null,
      recorder,
      profitabilityEstablished: false,
    });
  };
}

/** Owner selection is implemented and stays refused until activation gates pass. */
export function strikeV4Select(env: NodeJS.ProcessEnv = process.env): RequestHandler {
  return async (req, res) => {
    const owner = res.locals.strata?.subject;
    if (!owner) return void res.status(401).json({ error: "Unauthorized" });
    if (req.method !== "POST") return void res.set("Allow", "POST").status(405).json({ error: "POST only" });
    const body = req.body && typeof req.body === "object" ? req.body as Record<string, unknown> : {};
    const releaseSha = deployedGitSha(env).toLowerCase();
    try {
      const { pool } = await import("@workspace/db");
      const account = (await pool.query(`SELECT a.id, a.kill_switch, a.execution_enabled, a.reserved_micros::text,
        (SELECT count(*)::int FROM v13_production_position p WHERE p.account_id=a.id AND p.quantity_hundredths<>0) AS open_positions,
        (SELECT count(*)::int FROM v13_production_intent i WHERE i.account_id=a.id AND i.terminal IS NOT TRUE) AS unresolved
        FROM v13_production_account a WHERE a.owner_user_id=$1::uuid AND a.subaccount=1 AND a.exchange_index=2 LIMIT 2`, [owner])).rows;
      if (account.length !== 1) return void res.status(409).json({ ok: false, reason: "owned_account_missing_or_ambiguous", selectionChanged: false });
      const row = account[0]!;
      const result = await selectStrikeStrategy(pool, {
        ownerId: owner,
        accountId: String(row.id),
        confirmation: typeof body.confirmation === "string" ? body.confirmation : "",
        releaseSha,
        stopped: row.kill_switch === true || row.execution_enabled === false,
        flat: Number(row.open_positions) === 0,
        reservedMicros: String(row.reserved_micros),
        unresolved: Number(row.unresolved),
      }, env);
      res.status(result.ok ? 200 : 409).json(result);
    } catch {
      res.status(503).json({ ok: false, reason: "STRIKE_SELECTION_UNAVAILABLE", selectionChanged: false, workerStarted: false });
    }
  };
}
