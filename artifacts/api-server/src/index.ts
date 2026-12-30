import {startHeldCashQueue} from './lib/strata/heldCashQueueReader';
import {Pool as StoppedSignerPool} from 'pg';
import {stoppedSignerConnection} from './lib/strata/stoppedSignerRoute';
import {startStoppedSigner} from './lib/strata/stoppedSignerHost';
import {executionRuntimeRole} from './lib/strata/warrenRuntimeBoundary';
import {startHeldLifecycleShadowProbe} from './lib/strata/heldLifecycleShadowProbe';
import {startHeldPrimaryBalanceProbe} from "./lib/strata/heldPrimaryBalanceProbe";
import {startHeldExchangeLatencyProbe} from "./lib/strata/heldExchangeLatencyProbe";
import application from "./app";
import {routeListener} from "../../../scripts/railway-api-routing.mjs";
import { logger } from "./lib/logger";
import { REVIEWED_RELEASE } from "./lib/strata/reviewedRelease";
import { isV13DevelopmentStaged } from "./lib/v13DevelopmentStaging";
import { startKalshiBrtiShadowFeed } from "./lib/kalshiBrtiShadowStream";
import { recoverStartedStrikeSessions } from "./lib/strike/v4/ownerSession";
import { startStrikeStartupRecovery } from "./lib/strike/v4/startupRecovery";
import { recoverV5DataOnlySessions } from "./lib/strike/v5/dataOnlyOwnerSession";
import { startStrikeLiveBrtiSampler } from "./lib/strike/v4/liveBrtiBuffer";
import { startStrikeReadOnlyProbe } from "./lib/strike/v4/strikeReadOnlyProbe";
import { startTriangulatedMarketObserver } from "./lib/strataResearchMarketObserver";
import { startShadowObserver } from "./lib/shadowLive";
import { startFeeArtifactMonitor } from "./lib/microLiveFeeApproval";
import { verifyProductionShadowReads } from "./lib/productionShadowPreflight";
import { establishOfficialFeeDigest } from "./lib/microLiveFeeArtifact";
import { startAutoSweepWorker } from "./lib/strata/autoProfitWithdrawals";
import {startOwnerIndependentFeeV5Collector} from "./lib/strata/ownerIndependentFeeV5Collector";
import {startCryptoIntelligenceWorker} from "./lib/crypto/worker";

import {activatePaperFreeApiRuntime} from "./lib/strata/deployedGitSha";

import {pool} from '@workspace/db';
import {personalTradingSession} from './lib/strata/sharedPersonalTradingControls';
import {flushLiveDecisionAnalytics} from './lib/v13-production/liveDecisionAnalytics';
import {startTelemetryCaptureHeartbeat} from './lib/telemetryArchive/captureHeartbeat';
import {createRuntimeShutdown} from './lib/runtimeShutdown';
activatePaperFreeApiRuntime();
// Archive/capture monitoring is advisory, disabled by default, and has its own
// connection pool so a slow observer never consumes an order-critical client.
const telemetryCaptureHeartbeat=startTelemetryCaptureHeartbeat();

const rawPort = process.env["PORT"];

if (!rawPort) {
  throw new Error(
    "PORT environment variable is required but was not provided.",
  );
}

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

let heldReader:Promise<{close:()=>Promise<void>}|null>|undefined;
let strikeStartupRecovery: ReturnType<typeof startStrikeStartupRecovery> | undefined;
const app=routeListener(application,pool,process.env);
const server=app.listen(port, "0.0.0.0", (err) => {
  if (err) {
    logger.error({ err }, "Error listening on port");
    process.exit(1);
  }

  logger.info({ port, reviewedCommit: REVIEWED_RELEASE.commit, instances: 1 },
    "Server listening. Run one instance only so a second process cannot trade the same account.");
  if (isV13DevelopmentStaged()) {
    logger.info("Development staged: all background workers and exchange startup reads disabled pending revision review");
    return;
  }
  if(executionRuntimeRole()==='ROUTER'){
    // Router never constructs or schedules a Kalshi trading task. Cryptocurrency
    // market intelligence is independent and does not require a funded wallet.
    startCryptoIntelligenceWorker();
    return;
  }
  if(executionRuntimeRole()==='WARREN'){
    // Isolated Warren has no fleet-wide auto-withdrawal, legacy scheduler or
    // commissioning observers. Authenticated owner START is still required.
    startKalshiBrtiShadowFeed();
    // Collect genuine BRTI independently of owner START, books, history and orders.
    startStrikeLiveBrtiSampler();
    startStrikeReadOnlyProbe();
    // Re-read durable START/unfinished STOP authority after transient pool
    // failures. A deployment-time connection rejection must not strand recovery.
    strikeStartupRecovery = startStrikeStartupRecovery({
      recover: () => recoverStartedStrikeSessions(pool),
      report: event => {
        if (event.state === "failed") logger.error(event, "STRIKE startup recovery failed");
        else if (event.state === "retrying") logger.warn(event, "STRIKE startup recovery retry scheduled");
        else logger.info(event, "STRIKE startup recovery complete");
      },
    });
    void recoverV5DataOnlySessions(pool).catch((error: unknown) => {
      logger.error({ errorType: error instanceof Error ? error.name : "UnknownError" },
        "V5 DATA owner-start recovery failed; no unapproved sessions started");
    });
    return;
  }
  startStoppedSigner(()=>new StoppedSignerPool(stoppedSignerConnection(process.env)));
  if(process.env.STRATA_DIRECT_HELD_CASH_SHA!==undefined){
    if(process.env.STRATA_STOPPED_SIGNER_SHA)throw Error("conflicting_stopped_signers");
    heldReader=startHeldCashQueue(()=>new StoppedSignerPool({...stoppedSignerConnection(process.env),
      max:3,application_name:"strata-held-reader",statement_timeout:4500,query_timeout:4900,
      options:"-c search_path=pg_catalog,public -c join_collapse_limit=3 -c from_collapse_limit=3"
    })).then(reader=>{
      console.info(JSON.stringify({event:"held_cash_reader_ready",revision:process.env.RAILWAY_GIT_COMMIT_SHA,execution:"NONE"}));
      return reader;
    }).catch(()=>{
      console.error(JSON.stringify({event:"held_cash_reader_unavailable",execution:"NONE"}));
      return null;
    });
  }
  startFeeArtifactMonitor();
  // Opt-in single-account source observer; no account trading state changes.
  startOwnerIndependentFeeV5Collector();
  // Disabled unless the operator has explicitly enabled both cashier-route
  // withdrawals and owner-approved automatic rules. Never on in demo.
  startAutoSweepWorker();
  if (process.env.NODE_ENV === "production" &&
      process.env.STRATA_FEE_BRIDGE_CANARY_ON_BOOT === "true" &&
      process.env.STRATA_V5_RAILWAY_CAPTURE_ENABLED !== "true") {
    // Explicitly enabled, GET-only production proof for the alternate fee
    // source. Do not write policy approvals, cash, risk limits, or trading flags.
    void establishOfficialFeeDigest().then((result) => {
      logger.info({
        verified: result.ok,
        reason: result.ok ? "canonical_pdf_strict_parser_verified" : result.reason,
        httpStatus: result.diagnostic.httpStatus,
        networkAttempts: result.diagnostic.networkAttempts,
      }, "Official Kalshi fee source canary completed; execution authority unchanged");
    }, (err: unknown) => {
      logger.error({ errorType: err instanceof Error ? err.name : "UnknownError" },
        "Official Kalshi fee source canary failed; execution authority unchanged");
    });
  }
  if (process.env.NODE_ENV === "production" &&
      process.env.SHADOW_LIVE_PRODUCTION_PREFLIGHT_ENABLED === "true" &&
      process.env.SHADOW_LIVE_PRODUCTION_ENABLED !== "true") {
    void verifyProductionShadowReads().then(
      () => logger.info("Production shadow GET-only preflight passed; observer remains disabled"),
      (error: unknown) => logger.error(
        { errorType: error instanceof Error ? error.name : "UnknownError" },
        "Production shadow GET-only preflight failed; observer remains disabled",
      ),
    );
  }
  startShadowObserver();
  // The paper scheduler is started only by the standalone paper-worker entry point.
  // Opt-in, bounded signed GET diagnostics; requires a released account.
  startHeldExchangeLatencyProbe();
  startHeldLifecycleShadowProbe();
  startHeldPrimaryBalanceProbe();
  // GET-only reference monitor, default OFF; no order capability or live gate.
  startKalshiBrtiShadowFeed();
  // Champion keeps the existing publisher. Live STRIKE sampling and read-only
  // valuation run only on Warren/combined runtimes so C52/C53 stay isolated.
  if (executionRuntimeRole() === "WARREN" || executionRuntimeRole() === "COMBINED") {
    startStrikeLiveBrtiSampler();
    startStrikeReadOnlyProbe();
  }
  // Upgraded Warren starts only from an owner START. A restart resumes only
  // accounts whose durable lease still records that START. Stopped accounts stay stopped.
  if (executionRuntimeRole() === "WARREN" || executionRuntimeRole() === "COMBINED") {
    void recoverStartedStrikeSessions(pool).catch((error: unknown) => {
      logger.error({ errorType: error instanceof Error ? error.name : "UnknownError" },
        "STRIKE owner-session recovery failed; stopped accounts stay stopped");
    });
    void recoverV5DataOnlySessions(pool).catch((error: unknown) => {
      logger.error({ errorType: error instanceof Error ? error.name : "UnknownError" },
        "V5 DATA owner-start recovery failed; no unapproved sessions started");
    });
  }
  // Research-only market-data sockets: default OFF; no trade/order authority.
  startTriangulatedMarketObserver();
});

const shutdown=createRuntimeShutdown({
 closeHttp:()=>new Promise<void>((resolve,reject)=>{server.close(error=>error?reject(error):resolve());server.closeIdleConnections();}),
 quiesce:()=>{
  const drain=()=>personalTradingSession.quiesce?.()??Promise.resolve({stopped:false,managingExposure:false});
  return strikeStartupRecovery?strikeStartupRecovery.stop().then(drain):drain();
 },
 flush:()=>flushLiveDecisionAnalytics(5000),
 closePool:async()=>{try{await (await heldReader)?.close();}finally{await telemetryCaptureHeartbeat.stop();await pool.end();}},
 report:reason=>logger.info({reason},'Backend process drain'),exit:code=>process.exit(code),
});
process.once('SIGTERM',()=>{void shutdown();});
process.once('SIGINT',()=>{void shutdown();});
