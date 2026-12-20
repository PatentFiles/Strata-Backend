import { timingSafeEqual } from "node:crypto";
import type { RequestHandler } from "express";
import { readKalshiBrtiShadowStatus } from "./kalshiBrtiShadowStream";
import { executionRuntimeRole } from "./strata/warrenRuntimeBoundary";

const FRESH_MS = 5_000;

function tokenMatches(header: string | undefined, expected: string) {
  if (!header?.startsWith("Bearer ") || expected.length < 32) return false;
  const given = Buffer.from(header.slice(7));
  const want = Buffer.from(expected);
  return given.length === want.length && timingSafeEqual(given, want);
}

/** Redacted read of the BRTI observation the existing authenticated publisher
 * already holds. This does not open a socket, sign a request, or grant trading
 * authority. Coinbase and other spot prices are never labeled as BRTI. */
export function readStrikeBrtiExport(now = Date.now()) {
  const status = readKalshiBrtiShadowStatus(now);
  const tick = status.lastIndex;
  if (!tick || tick.indexId !== "BRTI" || !status.instantSourceFresh) {
    return { ok: false as const, reason: "BRTI_UNAVAILABLE" };
  }
  const priceUsd = Number(tick.currentIndexUsd);
  if (!Number.isFinite(priceUsd) || priceUsd <= 0) return { ok: false as const, reason: "BRTI_UNAVAILABLE" };
  if (now - tick.sourceTimestampMs > FRESH_MS || tick.sourceTimestampMs > now + 2_000) {
    return { ok: false as const, reason: "BRTI_STALE" };
  }
  const frame = status.lastFrame;
  return {
    ok: true as const,
    observation: {
      source: "EXISTING_BRTI_PUBLISHER" as const,
      indexId: "BRTI" as const,
      channel: "cfbenchmarks_value" as const,
      priceUsd,
      priceUsdText: tick.currentIndexUsd,
      sourceAtMs: tick.sourceTimestampMs,
      receivedAtMs: tick.receivedAtMs,
      sequence: tick.sourceTimestampMs,
      finalMinuteAverageUsd: frame?.windowAverageUsd ?? null,
      finalMinuteWindowSize: frame?.windowSize ?? null,
      tradingAuthority: false as const,
      credentialsStored: false as const,
      settlementAuthority: false as const,
    },
  };
}

export function strikeBrtiExportHandler(env: NodeJS.ProcessEnv = process.env): RequestHandler {
  return (req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    const role = executionRuntimeRole(env);
    if (role !== "CHAMPION" && role !== "WARREN" && role !== "COMBINED") {
      return void res.status(404).json({ error: "not_found" });
    }
    if (req.method !== "GET") return void res.status(405).json({ error: "GET only" });
    const expected = env.STRIKE_BRTI_EXPORT_TOKEN ?? "";
    if (!tokenMatches(req.headers.authorization, expected)) {
      return void res.status(401).json({ error: "Unauthorized" });
    }
    const read = readStrikeBrtiExport();
    if (!read.ok) return void res.status(503).json({ error: read.reason, source: "EXISTING_BRTI_PUBLISHER" });
    res.json(read.observation);
  };
}
