import {createIndependentWarrenStatus} from '../lib/warren-value/v3/ownerStatus';
import {createKnownFilledSettlementService} from '../lib/warren-runtime/v1/strata/knownFilledSettlementService';
import {readOwnedKalshiFeeds as readWarrenRecoveryFeeds} from '../lib/warren-runtime/v1/strata/personalExchangeRead';
import {warrenValueSizingEligible} from '../lib/warren-runtime/v1/experiments/precision';
import {createWarrenExperimentService} from '../lib/warren-runtime/v1/experiments/selection';
import {executionRuntimeRole,warrenOwnerBoundary} from '../lib/strata/warrenRuntimeBoundary';
import {createOwnerUnknownRecoveryService} from "../lib/strata/ownerUnknownRecoveryService";
import {loadedMaterial} from "../lib/strata/inAppProtectiveRelease";
import {readOwnedKalshiFeeds} from "../lib/strata/personalExchangeRead";
import { pool } from "@workspace/db";
import { emergencyStopMicroLive, getMicroLiveState } from "../lib/microLive";
import { getPhase4State } from "../lib/shadowLive";
import { remoteJwks, verifySupabaseAccessToken } from "../lib/strata/supabaseAuth";
import {
  getLiveProductionSupervisor,
  readLatestProductionTrade,
  readProductionFills,
  readProductionOrders,
  readProductionPositions,
  readProductionStatus,
  readProductionTrades,
} from "../lib/v13-production/liveControl";
import { readForwardTestHistory, readForwardTestStatus } from "./forwardTest";
import { createDatabaseCommissioningPort } from "../lib/strata/commissioningStore";
import { createDatabaseStakePort } from "../lib/strata/configuredStakeStore";
import { personalTradingControls, personalTradingSession } from "../lib/strata/sharedPersonalTradingControls";
import { createStrataRouter } from "./strataRouter";

let keys: ReturnType<typeof remoteJwks> | null = null;

function keysFor(url: string) {
  if (!keys) keys = remoteJwks(url);
  return keys;
}

async function roleOf(subject: string): Promise<string | null> {
  const { rows } = await pool.query<{ role: string }>(
    "SELECT role FROM public.profiles WHERE id = $1 LIMIT 1",
    [subject],
  );
  return rows[0]?.role ?? null;
}

const supervisor = () => getLiveProductionSupervisor();

export default createStrataRouter({
  verifyToken: async (token) => {
    const url = process.env.SUPABASE_URL;
    if (!url) throw new Error("supabase_url_missing");
    return verifySupabaseAccessToken(token, { supabaseUrl: url, keys: keysFor(url) });
  },
  roleOf,
  control: {
    start: () => supervisor().start(),
    stop: () => supervisor().stop(),
    view: () => supervisor().view(),
  },
  status: () => readProductionStatus(supervisor()),
  positions: readProductionPositions,
  orders: readProductionOrders,
  fills: readProductionFills,
  trades: readProductionTrades,
  latestTrade: readLatestProductionTrade,
  stake: createDatabaseStakePort(() => supervisor().view().workerRunning),
  forwardTestStatus: () => readForwardTestStatus(),
  forwardTestHistory: () => readForwardTestHistory(),
  phase4State: () => getPhase4State(),
  microLiveState: () => getMicroLiveState(),
  emergencyStop: () => emergencyStopMicroLive(),
  commissioning: createDatabaseCommissioningPort(() => supervisor().view().workerRunning),
  userScope: personalTradingControls,
  warrenOnlyRuntime:executionRuntimeRole()==='WARREN',
  warrenIndependent:createIndependentWarrenStatus({db:pool,runtimeRole:executionRuntimeRole}),
  warrenExperiments:createWarrenExperimentService({db:pool,
   isScheduled:(owner,account)=>personalTradingSession.isScheduled(owner,account),runtimeRole:executionRuntimeRole,
   valueSizingAvailable:(ownerId,accountId)=>warrenValueSizingEligible(pool,{ownerId,accountId,releaseSha:process.env.RAILWAY_GIT_COMMIT_SHA??''})}),
  warrenRuntimeBoundary:executionRuntimeRole()==='COMBINED'?undefined:warrenOwnerBoundary({db:pool,role:executionRuntimeRole(),origin:process.env.STRATA_WARREN_SERVICE_ORIGIN}),
  warrenKnownSettlement:createKnownFilledSettlementService({db:pool,now:Date.now,runtimeRole:executionRuntimeRole,
   isScheduled:(owner,account)=>personalTradingSession.isScheduled(owner,account),material:loadedMaterial,readFeeds:readWarrenRecoveryFeeds}),
  unknownAccountingRecovery: createOwnerUnknownRecoveryService({
    db: pool, now: Date.now,
    isScheduled: (owner, account) => personalTradingSession.isScheduled(owner, account),
    material: loadedMaterial, readFeeds: readOwnedKalshiFeeds,
  }),
});
