import { pool } from "@workspace/db";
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
const {
  startTransferredHeld: _startTransferredHeld,
  releaseHeldIncumbent: _releaseHeldIncumbent,
  heldHandoffDestinationId: _heldHandoffDestinationId,
  drainCoordinatedHeldIncumbent: _drainCoordinatedHeldIncumbent,
  acceptCoordinatedHeld: _acceptCoordinatedHeld,
  reclaimCoordinatedHeldIncumbent: _reclaimCoordinatedHeldIncumbent,
  recoverCoordinatedHeldTransfer: _recoverCoordinatedHeldTransfer,
  ...ownerSession
} = createProductionPersonalSession(pool, {
  overlapFinalAccountSnapshot:finalAccountSnapshotOverlap.enabled,
  boundedHistoryReads:boundedHistoryReads.enabled,
  directPrecisionSizing:scope=>selectDirectPrecisionSizing(scope,(owner,account)=>createDirectRoundingRegistry(pool,owner,Date.now,true)(account)),
  publicMetadataPrefetch: publicMetadataPrefetch.enabled,
  finalPublicMetadataPrefetch:finalPublicMetadataPrefetch.enabled,
  earlyDirectPublicMetadataPrefetch:earlyDirectPublicMetadataPrefetch.enabled,
  overlapInitialMarketRead:overlapInitialMarketRead.enabled,
  bindCooperativeHeldIncumbent:process.env.STRATA_COOPERATIVE_HELD_INCUMBENT_ENABLED==="true",
});
export const personalTradingSession = ownerSession;
export const personalTradingControls = createDatabaseUserScopePort(pool, {
  session: personalTradingSession,
});
