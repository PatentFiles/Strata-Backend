import {executionRuntimeRole} from '../lib/strata/warrenRuntimeBoundary';
import { Router, type IRouter } from "express";
import { HealthCheckResponse } from "@workspace/api-zod";
import { BUILD_RELEASE, V13_CHAMPION_PARAMETER_HASH, V13_CHAMPION_PARAMETER_SET } from "@workspace/v13-strategy";
import path from "node:path";
import { buildReleaseIdentity } from "../../../../lib/v13-strategy/build-release.mjs";
import { deployedGitSha } from "../lib/strata/deployedGitSha";

import {BUILD_PROVENANCE} from '../lib/buildProvenance';
import {platformReleaseDiagnostics} from '../lib/strata/platformReleaseDiagnostics';
import { strikeBrtiDiagnostics } from "../lib/strike/v4/liveBrtiBuffer";
import { strikePublicMarketFetchDiagnostics } from "../lib/strike/v4/marketFeed";
import { strikeReadOnlyProbeState } from "../lib/strike/v4/strikeReadOnlyProbe";
const router: IRouter = Router();
const processRelease = BUILD_RELEASE.provenance !== "unavailable"
  ? BUILD_RELEASE
  : process.env.NODE_ENV === "development"
    ? buildReleaseIdentity(path.resolve(import.meta.dirname, "../../../.."))
    : BUILD_RELEASE;

router.get("/healthz", (_req, res) => {
  const data = HealthCheckResponse.parse({
    status: "ok",
    release: {
      ...processRelease,
      championId: V13_CHAMPION_PARAMETER_SET.id,
      parameterHash: V13_CHAMPION_PARAMETER_HASH,
      scoutMaxCents: V13_CHAMPION_PARAMETER_SET.parameters.scoutMaxOffer * 100,
      confirmMaxCents: V13_CHAMPION_PARAMETER_SET.parameters.confirmMaxOffer * 100,
      executionAuthority: "NONE",
    },
  });
  // Liveness is not trading readiness. Return only allowlisted, non-secret
  // pin comparisons so stale startup overrides are visible after each deploy.
  res.setHeader('Cache-Control', 'no-store');
  const role = executionRuntimeRole();
  const diagnostics = role === "WARREN" || role === "COMBINED" ? strikeBrtiDiagnostics() : null;
  const marketData = diagnostics ? {
    state: diagnostics.state,
    connection: diagnostics.connection,
    source: diagnostics.source,
    latestSourceAtMs: diagnostics.latestSourceAtMs,
    latestReceivedAtMs: diagnostics.latestReceivedAtMs,
    sourceAgeMs: diagnostics.sourceAgeMs,
    receiveAgeMs: diagnostics.receiveAgeMs,
    stale: diagnostics.stale,
    bufferSize: diagnostics.bufferSize,
    requiredBufferSize: diagnostics.requiredBufferSize,
    bufferCoverage: diagnostics.bufferCoverage,
    missingSampleCount: diagnostics.missingSampleCount,
    largestGapMs: diagnostics.largestGapMs,
    medianIntervalMs: diagnostics.medianIntervalMs,
    p95IntervalMs: diagnostics.p95IntervalMs,
    maxIntervalMs: diagnostics.maxIntervalMs,
    duplicateCount: diagnostics.duplicateCount,
    pollFailures: diagnostics.pollFailures,
    samplesAccepted: diagnostics.samplesAccepted,
    lastSuccessfulSampleAtMs: diagnostics.lastSuccessfulSampleAtMs,
    lastFailureReason: diagnostics.lastFailureReason,
    warmingRemainingMs: diagnostics.warmingRemainingMs,
    currentMarket: diagnostics.currentMarket,
    lastSuccessfulQuantitativeEvaluationAtMs: diagnostics.lastSuccessfulQuantitativeEvaluationAtMs,
    successfulProbabilityEvaluations: diagnostics.successfulProbabilityEvaluations,
    readOnlyEvaluations: diagnostics.readOnlyEvaluations,
    readOnlyProbe: { lastReason: strikeReadOnlyProbeState().lastReason, ordersSubmitted: 0 },
    publicMarketFetch: strikePublicMarketFetchDiagnostics(),
    ordersSubmitted: 0,
    tradingReady: false,
  } : undefined;
  res.json({ ...data, executionRuntimeRole:role, deployedGitSha: deployedGitSha(), build:BUILD_PROVENANCE,
    platformRelease: platformReleaseDiagnostics(), ...(marketData ? { strikeMarketData: marketData } : {}) });
});

export default router;
