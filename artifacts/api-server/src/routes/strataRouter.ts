import {gtbRouter} from './gtb';
import {warrenIndependentRouter} from './warrenIndependent';
import type {IndependentWarrenStatusService} from '../lib/warren-value/v3/ownerStatus';
import {warrenKnownSettlementRouter} from './warrenKnownSettlement';
import type {createKnownFilledSettlementService} from '../lib/warren-runtime/v1/strata/knownFilledSettlementService';
import {warrenExperimentsRouter} from './warrenExperiments';
import type {WarrenExperimentService} from '../lib/warren-runtime/v1/experiments/selection';
import type {RequestHandler} from 'express';
import {createOwnerUnknownRecoveryRouter} from "./ownerUnknownRecoveryRouter";
import type {OwnerUnknownRecoveryPort} from "../lib/strata/ownerUnknownRecoveryService";
import { EmergencyStopMicroLiveBody } from "@workspace/api-zod";
import { Router, type IRouter } from "express";
import { executionRuntimeRole } from "../lib/strata/warrenRuntimeBoundary";
import { localReviewedRelease, routerReviewedRelease } from "../lib/strata/routerReleaseIdentity";
import { sanitizePublic } from "../lib/v13-production/sanitize";
import { createLiveHistoryRouter } from "./liveHistoryRouter";
import { createStrataAccess, type StrataAccessDeps } from "../lib/strata/supabaseAuth";
import { createCryptoOwnerRouter, createCryptoPublicRouter } from "./crypto";
import { emptySnapshot } from "../lib/strata/commissioning";
import { createProductionRouter, type ProductionHttpDeps } from "./productionRouter";
import { createStrataCommissioningRouter, type CommissioningPort } from "./strataCommissioning";
import { closedUserScopePort, createUserExecutionRouter, type UserScopePort } from "./userExecutionRouter";
import { createManualProfitWithdrawalRouter } from "./manualProfitWithdrawals";
import { createProtectiveReleaseRouter } from "./protectiveReleaseRouter";
import { createStoppedCashDiagnosticRouter } from "./stoppedCashDiagnosticHandler";
import { readForwardTestBrtiReference } from "./forwardTest";
import { strikeV4Console, strikeV4NoStore, strikeV4Qualification, strikeV4Select, strikeV4Status } from "./strikeV4";

export interface StrataHttpDeps extends ProductionHttpDeps, StrataAccessDeps {
  forwardTestStatus: () => Promise<unknown>;
  forwardTestHistory: () => Promise<unknown>;
  /** Injected only for isolated read-only diagnostics tests. */
  brtiSettlementReference?: () => Promise<unknown>;
  /** Read-only observer diagnostic; injected by isolated router tests. */
  marketTriangulation?: () => Promise<unknown>;
  /** Pure read-only research recommendation; never a release or trading action. */
  adaptiveShadowResearch?: () => Promise<unknown>;
  phase4State: () => Promise<unknown>;
  microLiveState: () => Promise<unknown>;
  emergencyStop: () => Promise<unknown>;
  commissioning?: CommissioningPort;
  userScope?: UserScopePort;
  /** Optional server-only, read-only comparison. Never accept this port from a request. */
  privateDirectionComparison?: import("../lib/strata/committedDirectionLink").PrivateChannel;
  unknownAccountingRecovery?: OwnerUnknownRecoveryPort;
  warrenKnownSettlement?:ReturnType<typeof createKnownFilledSettlementService>;
  warrenExperiments?:WarrenExperimentService;
  warrenIndependent?:IndependentWarrenStatusService;
  warrenRuntimeBoundary?:RequestHandler;
  warrenOnlyRuntime?:boolean;
}

function blockedCommissioningPort(): CommissioningPort {
  const read = async () => emptySnapshot();
  return {
    read,
    readSubaccountStatus: async () => ({
      subaccount1Exists: false,
      subaccount1Exchange2Exists: false,
      matchingRows: 0,
      numberedSubaccounts: [],
      exchangeIndexesForSubaccount1: [],
      readyForCleanBoundary: false,
      reason: "subaccount_status_unavailable",
      apiTier: null,
      subaccountCreationTierEligible: false,
      nettingSubaccount1Exists: false,
      balanceInventorySubaccount1Exists: false,
    }),
    createSubaccount: async () => ({
      state: "blocked",
      reason: "subaccount_creation_unavailable",
      posts: 0,
      returnedSubaccount: null,
      workerStarted: false,
      environmentChanged: false,
      funded: false,
      commissioned: false,
    }),
    generateIndex2Key: async () => ({
      state: "blocked",
      reason: "index2_generation_unavailable",
      posts: 0,
      privateKeyPersisted: false,
      verified: false,
      workerStarted: false,
      environmentChanged: false,
    }),
    replaceIndex2Key: async () => ({
      state: "blocked",
      reason: "index2_replacement_unavailable",
      posts: 0,
      privateKeyPersisted: false,
      verified: false,
      workerStarted: false,
      environmentChanged: false,
    }),
    verifySigner: async () => ({ snapshot: emptySnapshot(), calls: [] }),
    verifyBoundary: read,
    reconcileFunding: async () => ({
      state: "blocked", reason: "funding_anchor_missing", transferAttempted: false,
    }),
    fund: async () => ({
      state: "blocked", reason: "reviewed_funding_not_invoked", transferAttempted: false, attempts: 0,
    }),
    verifyFee: async () => ({
      snapshot: await read(),
      feeVerification: {
        ok: false,
        reason: "official_fee_schedule_not_verified",
        digestStored: false,
        httpStatus: null,
        contentType: null,
        finalOrigin: null,
        finalPathname: null,
        retryAfterSeconds: null,
        networkAttempts: 0,
      },
    }),
    verifyFeeUpload: async () => ({
      feeVerification: {
        ok: false,
        reason: "uploaded_fee_pdf_invalid",
        digestStored: false,
        sourceMode: null,
        effectiveDate: null,
        formulaVersion: null,
      },
    }),
    verifyCash: read,
    captureBoundary: async () => ({
      snapshot: emptySnapshot(), calls: [], blocked: true, reason: "boundary_capture_unavailable",
    }),
    acknowledgePreBoundaryRoundTrip: async () => ({
      status: "BLOCKED",
      reason: "pre_boundary_acknowledgment_unavailable",
      acknowledged: false,
      eligible: false,
      inboundTransferId: null,
      outboundTransferId: null,
      amountCents: null,
      inboundCreatedAt: null,
      outboundCreatedAt: null,
      evidenceDigest: null,
      calls: [],
      funded: false,
      commissioned: false,
      armed: false,
      workerStarted: false,
      executionFlagsChanged: false,
    }),
    readPolicy: async () => ({ draft: null, approved: false }),
    proposePolicy: async () => ({ status: "BLOCKED", reason: "policy_proposal_unavailable" }),
    approvePolicy: async () => ({ status: "BLOCKED", reason: "policy_approval_unavailable" }),
    approveMinimumExit: async () => ({ status: "BLOCKED", reason: "minimum_exit_approval_unavailable" }),
    arm: async () => ({ status: "BLOCKED", reason: "arm_unavailable", workerStarted: false, environmentChanged: false }),
    disarm: async () => ({ status: "BLOCKED", reason: "disarm_unavailable", emergencyStop: false }),
    commission: async () => ({
      status: "BLOCKED",
      blockers: ["live_money_policy_missing"],
      executionEnabled: null,
      killSwitch: null,
      commissioned: null,
      workerStarted: false,
      environmentChanged: false,
      accountCount: 0,
    }),
  };
}

/** Supabase-authenticated launch routes. Legacy Clerk routes stay on their own router. */
export function createStrataRouter(deps: StrataHttpDeps): IRouter {
  const access = createStrataAccess(deps);
  const router: IRouter = Router();
  // The dedicated Warren deployment has no all-account developer controls.
  // Health is outside this router; authenticated owner routes are rechecked.
  if(deps.warrenOnlyRuntime)router.use((req,res,next)=>{
   if(req.path==='/me'||req.path.startsWith('/me/')
    ||req.path==='/production/protective-release'||req.path.startsWith('/production/protective-release/'))return next();
   res.status(404).json({error:'Route unavailable on isolated Warren runtime'});
  });
  // Apply only the cache policy before auth so isolated-runtime denials are also private.
  router.use("/me/strike-v4", strikeV4NoStore);
  router.use("/me/strike-v4/console", strikeV4NoStore);
  router.use("/me/strike-v4/qualification", strikeV4NoStore);
  router.use("/me/strike-v4/select", strikeV4NoStore);
  // STRIKE reads and the gated selection stay independent of the saved Warren or C52 bot.
  router.use("/me/strike-v4/console", access.requireUser, strikeV4Console());
  router.use("/me/strike-v4/qualification", access.requireUser, strikeV4Qualification());
  router.use("/me/strike-v4/select", access.requireUser, strikeV4Select());
  router.use("/me/strike-v4", access.requireUser, strikeV4Status());
  // Cryptocurrency routes are independent of the saved Kalshi bot and must be
  // mounted before the Warren/Champion owner forwarder.
  router.use("/crypto", createCryptoPublicRouter());
  router.use("/me/crypto", createCryptoOwnerRouter(access.requireUser));
  if(deps.warrenRuntimeBoundary)router.use('/me',access.requireUser,deps.warrenRuntimeBoundary);
  // Exact-SHA owner approval must run on the isolated execution runtime.
  // Mount after research/crypto owner routes and before the protective-release handler.
  if(deps.warrenRuntimeBoundary)router.use('/production/protective-release',access.requireUser,deps.warrenRuntimeBoundary);
  router.use('/me/warren-settled-position',warrenKnownSettlementRouter(access.requireUser,deps.warrenKnownSettlement));
  router.use('/me/gtb',gtbRouter(access.requireUser));
  router.use('/me/warren-independent',warrenIndependentRouter(access.requireUser,deps.warrenIndependent));
  router.use('/me/warren-experiments',warrenExperimentsRouter(access.requireUser,deps.warrenExperiments));
  router.use(createProductionRouter(deps, access.requireDeveloper));
  // All-account financial analytics is ADMIN-only; an authenticated standard
  // customer can read only their own execution records. No provider calls.
  router.use(createLiveHistoryRouter(access.requireUser));
  const userScope = deps.userScope ?? closedUserScopePort();
  router.use("/me/unknown-accounting", createOwnerUnknownRecoveryRouter(access.requireUser, deps.unknownAccountingRecovery));
  router.use("/me/profit-withdrawals", createManualProfitWithdrawalRouter(access.requireUser));
  router.use("/me/release", createStoppedCashDiagnosticRouter(access.requireUser));
  router.use("/me", createUserExecutionRouter(access.requireUser, userScope, deps.privateDirectionComparison));
  router.use("/production/protective-release", createProtectiveReleaseRouter(access.requireUser));
  router.post("/production/owned-execution/enable", access.requireDeveloper, async (req, res) => {
    const result = await userScope.enableOwnedExecution(req.body ?? {});
    res.status(result.ok ? 200 : 409).json(sanitizePublic(result));
  });
  router.post("/production/shared-live/enable", access.requireDeveloper, async (req, res) => {
    const result = await userScope.enableSharedLive(req.body ?? {});
    res.status(result.ok ? 200 : 409).json(sanitizePublic(result));
  });
  router.use("/commissioning", createStrataCommissioningRouter(
    access.requireDeveloper,
    deps.commissioning ?? blockedCommissioningPort(),
  ));
  router.get("/release", async (_req, res) => {
    try {
      const release = executionRuntimeRole() === "ROUTER"
        ? await routerReviewedRelease(process.env.STRATA_CHAMPION_SERVICE_ORIGIN)
        : localReviewedRelease();
      res.json(sanitizePublic(release));
    } catch {
      res.status(503).json({ error: "champion_release_unavailable" });
    }
  });
  router.get("/forward-test/status", access.requireUser, (_req, res) => {
    res.setHeader("Cache-Control","no-store");
    res.status(410).json({code:"LEGACY_SIMULATION_RETIRED"});
  });
  // The published Wallets/Dashboard uses Supabase JWTs, not the legacy
  // Clerk /api/forward-test endpoint. Reuse its identical read-only payload.
  // Never expose a current BRTI tick as official settlement or live authority.
  router.get("/forward-test/settlement-reference", access.requireUser, async (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      res.json(await (deps.brtiSettlementReference ?? readForwardTestBrtiReference)());
    } catch {
      res.status(503).json({ error: "BRTI reference is temporarily unavailable" });
    }
  });
  // Deprecated simulation / research routes do not query archived data.
  // The unrelated authenticated BRTI market-data route above remains available.
  for (const path of [
    "/forward-test/adaptive-shadow-research",
    "/forward-test/market-triangulation",
    "/forward-test/history",
  ]) {
    router.get(path, access.requireUser, (_req, res) => {
      res.setHeader("Cache-Control","no-store");
      res.status(410).json({code:"LEGACY_SIMULATION_RETIRED"});
    });
  }
  router.get("/phase4/state", access.requireDeveloper, async (_req, res) => {
    try { res.json(await deps.phase4State()); }
    catch { res.status(503).json({ error: "Phase 4 state is unavailable" }); }
  });
  router.get("/micro-live/state", access.requireDeveloper, async (_req, res) => {
    try { res.json(await deps.microLiveState()); }
    catch { res.status(503).json({ error: "Micro-live state is unavailable" }); }
  });
  router.post("/micro-live/emergency-stop", access.requireDeveloper, async (req, res) => {
    const input = EmergencyStopMicroLiveBody.safeParse(req.body);
    if (!input.success) {
      res.status(400).json({ error: "Invalid emergency-stop request" });
      return;
    }
    try {
      res.json(await deps.emergencyStop());
    } catch {
      res.status(503).json({ error: "Unable to persist micro-live emergency stop" });
    }
  });
  return router;
}
