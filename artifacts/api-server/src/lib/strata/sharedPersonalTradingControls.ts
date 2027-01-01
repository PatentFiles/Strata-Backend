import {selectWarrenPrecision} from '../warren-runtime/v1/experiments/precision';
import {executionRuntimeRole,closedRuntime} from './warrenRuntimeBoundary';
import { pool } from "@workspace/db";
import {createBotRuntimeRouter} from './botRuntimeRouting';
import {CHAMPION_RUNTIME_BOT,WARREN_RUNTIME_BOT} from './ownedRuntimeScope';
import {createStrikeOwnerSession} from '../strike/v4/ownerSession';
import {createV5FundedSession} from '../strike/v5/fundedSession';
import {createV5DataOnlyOwnerSession} from '../strike/v5/dataOnlyOwnerSession';
import {closedRuntime as closedStrikeRuntime} from './warrenRuntimeBoundary';
import {createProductionPersonalSession as createFrozenWarrenSession} from '../warren-runtime/v1/strata/personalExecutionSupervisor';
import {selectDirectPrecisionSizing} from "./directPrecisionRollout";
import {createDirectRoundingRegistry} from "./directRoundingRegistry";
import { createProductionPersonalSession } from "./personalExecutionSupervisor";
import { readPublicMetadataPrefetchConfig } from "./publicMetadataPrefetchConfig";
import { createDatabaseUserScopePort } from "./userScopeDatabase";

/**
 * One authoritative owner worker map per Railway process. Both HTTP controls
 * and server-side withdrawal maintenance MUST use this same supervisor.
 */
// Read once per process construction. Invalid advisory config keeps the legacy
// path and must not prevent the existing supervisor's recovery/protection.
const publicMetadataPrefetch = readPublicMetadataPrefetchConfig(
  process.env.STRATA_PUBLIC_METADATA_PREFETCH_ENABLED,
);
if (publicMetadataPrefetch.source === "invalid") {
  try {
    // One bounded diagnostic; never echo arbitrary environment content.
    console.warn("strata_public_metadata_prefetch_config_invalid", {enabled:false});
  } catch { /* Optional diagnostics cannot disable mandatory recovery. */ }
}
const finalPublicMetadataPrefetch=readPublicMetadataPrefetchConfig(process.env.STRATA_FINAL_PUBLIC_METADATA_PREFETCH_ENABLED);
if(finalPublicMetadataPrefetch.source==="invalid"){
  try{console.warn("strata_final_public_metadata_prefetch_config_invalid",{enabled:false});}catch{}
}
const overlapInitialMarketRead=readPublicMetadataPrefetchConfig(process.env.STRATA_OVERLAP_INITIAL_MARKET_READ_ENABLED);
const earlyDirectPublicMetadataPrefetch=readPublicMetadataPrefetchConfig(process.env.STRATA_EARLY_DIRECT_PUBLIC_METADATA_PREFETCH_ENABLED);
const finalAccountSnapshotOverlap=readPublicMetadataPrefetchConfig(process.env.STRATA_FINAL_ACCOUNT_SNAPSHOT_OVERLAP_ENABLED);
const boundedHistoryReads=readPublicMetadataPrefetchConfig(process.env.STRATA_BOUNDED_HISTORY_READS_ENABLED);
for(const [label,config] of [["strata_final_account_snapshot_overlap_config_invalid",finalAccountSnapshotOverlap],["strata_bounded_history_reads_config_invalid",boundedHistoryReads]] as const){
  if(config.source==="invalid"){try{console.warn(label,{enabled:false});}catch{}}
}
const runtimeRole=executionRuntimeRole();
const {
  startTransferredHeld: _startTransferredHeld,
  releaseHeldIncumbent: _releaseHeldIncumbent,
  heldHandoffDestinationId: _heldHandoffDestinationId,
  drainCoordinatedHeldIncumbent: _drainCoordinatedHeldIncumbent,
  acceptCoordinatedHeld: _acceptCoordinatedHeld,
  reclaimCoordinatedHeldIncumbent: _reclaimCoordinatedHeldIncumbent,
  recoverCoordinatedHeldTransfer: _recoverCoordinatedHeldTransfer,
  ...championSession
} = (runtimeRole==='WARREN'||runtimeRole==='ROUTER')?{...closedRuntime(),startTransferredHeld:undefined,releaseHeldIncumbent:undefined,heldHandoffDestinationId:undefined,drainCoordinatedHeldIncumbent:undefined,acceptCoordinatedHeld:undefined,reclaimCoordinatedHeldIncumbent:undefined,recoverCoordinatedHeldTransfer:undefined}:createProductionPersonalSession(pool, {
  expectedBotId:CHAMPION_RUNTIME_BOT,
  overlapFinalAccountSnapshot:finalAccountSnapshotOverlap.enabled,
  boundedHistoryReads:boundedHistoryReads.enabled,
  directPrecisionSizing:scope=>selectDirectPrecisionSizing(scope,(owner,account)=>createDirectRoundingRegistry(pool,owner,Date.now,true)(account)),
  publicMetadataPrefetch: publicMetadataPrefetch.enabled,
  finalPublicMetadataPrefetch:finalPublicMetadataPrefetch.enabled,
  earlyDirectPublicMetadataPrefetch:earlyDirectPublicMetadataPrefetch.enabled,
  overlapInitialMarketRead:overlapInitialMarketRead.enabled,
  bindCooperativeHeldIncumbent:process.env.STRATA_COOPERATIVE_HELD_INCUMBENT_ENABLED==="true",
});
// Independent workers, executor, protective sender, ledger implementation and
// strategy constants. Only authenticated market input and account-wide custody
// primitives remain shared. Feature configuration is separately named for Warren.
const warrenSession=(runtimeRole==='CHAMPION'||runtimeRole==='ROUTER')?closedRuntime():createFrozenWarrenSession(pool,{
 expectedBotId:WARREN_RUNTIME_BOT,
 directPrecisionSizing:scope=>selectWarrenPrecision(pool,scope),
 publicMetadataPrefetch:process.env.STRATA_WARREN_PUBLIC_METADATA_PREFETCH_ENABLED==='true',
 finalPublicMetadataPrefetch:process.env.STRATA_WARREN_FINAL_PUBLIC_METADATA_PREFETCH_ENABLED==='true',
 earlyDirectPublicMetadataPrefetch:process.env.STRATA_WARREN_EARLY_DIRECT_PUBLIC_METADATA_PREFETCH_ENABLED==='true',
 overlapInitialMarketRead:process.env.STRATA_WARREN_OVERLAP_INITIAL_MARKET_READ_ENABLED==='true',
 overlapFinalAccountSnapshot:process.env.STRATA_WARREN_FINAL_ACCOUNT_SNAPSHOT_OVERLAP_ENABLED==='true',
 boundedHistoryReads:process.env.STRATA_WARREN_BOUNDED_HISTORY_READS_ENABLED==='true',
});
const strikeSession=(runtimeRole==='CHAMPION'||runtimeRole==='ROUTER')?closedStrikeRuntime():createStrikeOwnerSession(pool);
const v5DataSession=(runtimeRole==='CHAMPION'||runtimeRole==='ROUTER')?closedStrikeRuntime():createV5DataOnlyOwnerSession(pool);
import {createGtbSession} from '../gtb/session';
export const personalTradingSession = createBotRuntimeRouter(pool,
 (runtimeRole==='WARREN'||runtimeRole==='ROUTER')?closedRuntime():championSession,
 (runtimeRole==='CHAMPION'||runtimeRole==='ROUTER')?closedRuntime():warrenSession,
 strikeSession,v5DataSession,
 (runtimeRole==='CHAMPION'||runtimeRole==='ROUTER')?closedStrikeRuntime():createV5FundedSession(pool),
 (runtimeRole==='CHAMPION'||runtimeRole==='ROUTER')?closedStrikeRuntime():createGtbSession(pool));
export const personalTradingControls = createDatabaseUserScopePort(pool, {
  session: personalTradingSession,
});
