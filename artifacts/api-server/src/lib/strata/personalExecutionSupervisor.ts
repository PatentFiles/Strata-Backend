import {ownedRuntimeBot,type RuntimeBotId} from './ownedRuntimeScope';
import {WARREN_BOT} from '../strategies/warrenBotIdentity';
import {recordWarrenExitRefusal} from './warrenExitDiagnostics';
import {ownerArmFence,assertOwnerArmFence,withoutOwnerArmFence} from './ownerArmContext';
import {armTransaction,type ArmDatabase} from './ownerArmStore';
import {protectiveRecoveryLivenessStage} from "./protectiveRecoveryLiveness";
import { heartbeatLeaseInTransaction } from "./transactionalWorkerHeartbeat";
import {parseDurableFeeSource,verifyDurableFeeStage} from './durableFeeConsumers';
import {DURABLE_FEE_VERSION,isDurableFeeVersion} from './durableOwnerFeePolicy';
import {createGuardedDurableFeeFetch} from './guardedDurableFeeWire';
import {requiresDirectRun,recordDirectRunClaim} from './directControlledRun';
import {flexShadowRequested,recordFlexShadowClaim} from './flexShadow';
import {combinedOwnerRelease,directPrecisionReleaseCurrent,directWorkerFeatures,directRunPinned} from './directPrecisionRollout';
import {createDirectRoundingRuntime} from './directRoundingRuntime';
import {createDirectRoundingOwnedAdapters} from './directRoundingOwnedAdapters';
import {releaseFailedStartLease} from "./failedStartLeaseCleanup";
import {createProtectiveFeeAdvisoryAttempt,beginProtectiveAdvisoryPublicRead,drainProtectiveAdvisoryPublicRead} from "./ownerFeeEmergencyExitRead";
import {boundedProtectiveMemberBudgetQuery,joinAbortableProtectiveRead,ProtectivePreparationInterrupted,type ProtectivePreparationDeadline,protectivePreparationDeadline} from "./protectivePreparationDeadline";
import {readHeldProtectiveMarketFee} from "./heldProtectiveMarketFee";
import {holdUnknownEntryRecovery,type RecoveryHoldScope} from "./unknownEntryRecoveryHold";
import {createUnknownEntryHeldFence} from "./unknownEntryHeldFence";
import {createBoundedUnknownEntryReadRunner} from "./boundedUnknownEntryReadRunner";
import {acknowledgedEntryGapResolved,acknowledgedEntryGapStillMissing,fillOrderGap,readAcknowledgedEntry,
  type AcknowledgedEntry,type FillOrderGap} from "./acknowledgedEntryHistoryGap";
import {historyMappingDiagnostic} from "./personalHistoryMappingDiagnostic";
import {retryChampionAcknowledgedSnapshot} from "./championAcknowledgedSnapshotRetry";
import {readChampionAcknowledgedSnapshotScope} from "./championAcknowledgedSnapshotScope";
import {FinalPublicMetadataPhases} from "./finalPublicMetadataPhases";
import {createFeeVerificationTiming} from "./feeVerificationTiming";
import {createOwnedFeedReadTiming,recordOwnedFeedReadTiming,createOwnedSnapshotTiming} from "./ownedFeedReadTiming";
import {readOwnedEntryMarket} from "./ownedEntryMarketRead";
import {processCommittedPublicMetadata,type MetadataPrefetchAttempt} from "./committedPublicMetadata";
import {lockStopAccount,readStopExposure} from "./stopExposure";
export {classifyStopExposureRow} from "./stopExposure";
import {reconcileOwnedProtectiveExitOutcome,ProtectiveExitOutcomeReadPending} from "./ownedProtectiveExitOutcome";
import {annotateFeeFailure} from "./feeFailureDiagnostics";
import { probeCurrentKalshiFeeApi } from "./twoSourceFeeEvidence";
import {beginExecutionStage,timedFinalFetch,type TimingObserver} from "../v13-production/stageTiming";
import {logger} from "../logger";
import {createEntryWireClockFetch} from "./entryWireClock";
import {TechnicalReleaseEntryGate,readStandingEntryGrantHistory} from "./technicalReleaseEntryGate";
import {describeOwnedEntryGateBlock} from "../v13-production/entryGateBlockAudit";
import {reconciledFlatEntryEvidence} from "./reconciledFlatEntryEvidence";
import { randomUUID } from "node:crypto";
import type { Pool } from "@workspace/db";
import { getScopedKalshiJson } from "../kalshiAccountClient";
import { verifyCurrentFeeArtifact } from "../microLiveFeeArtifact";
import { STANDARD_QUADRATIC_FEE_FORMULA_VERSION } from "../microLiveFeeArtifact";
import { OPERATOR_FEE_SOURCE_POLICY } from "./operatorFeeSourceAuthorization";
import { parseOwnerFeeSource, verifyOwnerFeeSourceStage } from "./ownerFeeSourceStage";
import { createGuardedOwnerFeeFetch } from "./guardedOwnerFeeWire";
import {parseReviewedApiSource,verifyReviewedApiFeeSourceStage,API_SOURCE_POLICY_VERSION,API_SOURCE_FORMULA_VERSION} from "./apiFeeSourceStage";
import {createGuardedReviewedApiFeeFetch} from "./guardedReviewedApiFeeWire";
import {parseV3FeeSource,verifyOwnerV3FeeAuthority,V3_FEE_POLICY_VERSION,V3_FEE_FORMULA_VERSION} from "./ownerFeeV3Authority";
import {createGuardedOwnerV3FeeFetch} from "./guardedOwnerV3FeeWire";
import {verifyOwnerStandingFee} from "./ownerStandingFeeAuthorization";
import { verifyMonetaryFeeContract } from "./monetaryFeeContract";
import { createGuardedMonetaryFeeFetch } from "./guardedMonetaryFeeWire";
import { readUnresolvedIntentMode } from "./workerUncertainOrderGate";
import {reconcileOwnedProtectiveExits} from "./ownerFeeEmergencyExitWorkerRecovery";
import { sealedFinancialProtectiveExitOrder, sealFinancialProtectiveExitRequest, postCommitProtectiveWindow,
  verifySealedExitDepthWithinWindow, ProtectiveExitBookMoved, ProtectiveExitPostCommitExpired, refreshSealedExitDepth, type PostCommitProtectiveWindow } from "./ownedProtectiveFinancialIntent";
import { reserveOwnedEmergencyExitProof } from "./ownerFeeEmergencyExitReserve";
import { dispatchReviewedProtectiveExitOnce, beginIndependentProtectiveInitialFee,drainIndependentProtectiveInitialFee } from "./ownerFeeEmergencyExitSignedDispatch";
import { verifyProtectiveExitStartupRelease } from "./protectiveExitStartupRelease";
import { verifyPersonalStartupAuthority } from "./personalStartupAuthority";
import {checkContinuousEligibility,renewContinuousTechnicalLease,hasContinuousGrantHistory,readEntryStanding} from "./continuousExecutionAuthorization";
import {deployedGitSha,requireIndependentPaperCutover} from "./deployedGitSha";
import {
  openOwnedExecutionSession,
  scheduleOwnedAccountWorker,
  type AccountDispatchState,
  type SchedulableWorker,
} from "./accountProductionSession";
import {
  ACCOUNT_WORKER_LEASE_TTL_MS,
  ACQUIRE_LEASE_SQL,
  ARM_LEASE_SQL,
  HEARTBEAT_LEASE_SQL,
  HOLD_LEASE_SQL,
  INSERT_LEASE_SQL,
  KILL_LEASE_SQL,
  RELEASE_LEASE_SQL,
} from "./accountScopedExecution";
import { dedicatedSignerFingerprint } from "./commissioning";
import {
  emptySnapshot,
  PERSONAL_KALSHI_HOST,
  PERSONAL_MARKET_METADATA_HOST,
  readOwnedKalshiFeeds,
  type OwnedKalshiRead,
} from "./personalExchangeRead";
import { canonical, type Identity, type Request } from "../v13-production/types";
import { ExactPreparedExitPending, FreshHeldExitNoLongerQualifies } from "../v13-production/executor";
import { captureDrainedHeldHistory, cooperativeHeldReleaseQualified, createCoordinatedHeldHandoff, createIncumbentHeldDrain,
  drainIncumbentHeldLease, heldHandoffScope, takeHeldHandoff, transferDrainedHeldLease,
  type CoordinatedHeldAuthorization, type CoordinatedHeldReclaimAuthorization, type HeldDrainScope,
  type CoordinatedHeldTransferRecoveryAuthorization, type HeldBootstrapAcknowledgment, type HeldTransferAcknowledgment,
  type HeldHandoffCapability, type IncumbentLease } from "./cooperativeHeldHandoff";

type LeaseAction = "STOP" | "KILL";

export interface PersonalSessionControl {
  /** Process drain only. No automatic START and no unguarded lease release. */
  quiesce?():Promise<{stopped:boolean;managingExposure:boolean}>;
  isScheduled(userId: string, accountId: string): boolean;
  /** Internal only: caller holds the exact stopped DB lease and fresh signed settlement proof. */
  retireSettledStoppedTask?(userId:string,accountId:string,fence:number):boolean;
  start(input: {
    userId: string;
    accountId: string;
    action: "START" | "ARM";
  }): Promise<{ ok: boolean; reason: string; workerStarted: boolean }>;
  stop(input: { userId: string; accountId: string; action?: LeaseAction }): Promise<{
    workerStopped: boolean;
    managingExposure?: boolean;
  }>;
  stopOwner(userId: string, action?: LeaseAction): Promise<{ workerStopped: boolean; managingExposure?: boolean }>;
}

interface RunningWorker {
  ownerUserId: string;
  worker: SchedulableWorker;
  state?: AccountDispatchState;
  disarm?: (action: LeaseAction) => Promise<{ entriesBlocked: boolean; managingExposure: boolean }>;
  heldAfterStop?:boolean;
  transferredHeldOnly?:boolean;
  finalizeWhenFlat?:()=>Promise<void>;
  incumbent?: IncumbentRelease;
  incumbentReclaimCancelled?: boolean;
}

/**
 * Production cash is authoritative only after the authenticated Kalshi
 * Subaccount 1 / Exchange Index 2 balance has been reconciled to the ledger.
 * A previously traded but fully settled account must be treated identically
 * to a never-traded account: neither may skip the cash comparison.
 *
 * This function neither modifies a balance nor changes a release decision.
 */
export function verifiedStartCash(input: {
  ledgerMicros: unknown;
  exchangeMicros: unknown;
  reservedMicros: unknown;
  reconciledAt: unknown;
  observedAtMs: number;
}): {ok:true}|{ok:false;reason:string}{
  const money=/^\d+$/;
  const ledger=typeof input.ledgerMicros==="string"?input.ledgerMicros:"";
  const exchange=typeof input.exchangeMicros==="string"?input.exchangeMicros:"";
  const reserved=typeof input.reservedMicros==="string"?input.reservedMicros:"";
  if(!money.test(ledger)||!money.test(exchange)||!money.test(reserved))
    return {ok:false,reason:"cash_evidence_unverified"};
  if(BigInt(reserved)>BigInt(ledger)||BigInt(ledger)!==BigInt(exchange))
    return {ok:false,reason:"cash_evidence_mismatch"};
  const reconciled=Date.parse(String(input.reconciledAt??""));
  const observed=input.observedAtMs;
  if(!Number.isFinite(reconciled)||!Number.isFinite(observed)||
     reconciled>observed+10_000||observed-reconciled>15*60_000)
    return {ok:false,reason:"fresh_cash_reconciliation_required"};
  return {ok:true};
}

const SIGNER_SQL = `
  -- personal-session:signer
  SELECT a.key_fingerprint, a.cash_micros::text AS cash_micros,
         a.reconciled_at, a.reserved_micros::text AS reserved_micros,
         a.commissioned, a.execution_enabled, a.kill_switch, a.blocked_reason, a.fee_artifact_digest,
         a.cash_precision_verified, a.subaccount, a.exchange_index,
         c.key_fingerprint AS credential_fingerprint,
         c.id::text AS credential_id,
         c.financial_account_id::text AS financial_account_id,
         c.provider_connection_id::text AS provider_connection_id,
         c.vault_secret_id::text AS vault_secret_id,
         s.decrypted_secret,
         p.policy_hash, p.fee_policy_version, p.fee_source_url, p.fee_formula_version, p.state AS policy_state,
         stake.configured_stake_cents, stake.risk_preset_id, p.version AS risk_policy_revision
  FROM v13_production_account a
  JOIN private.kalshi_connection_credentials c
    ON c.owner_user_id = a.owner_user_id
   AND c.financial_account_id = a.kalshi_connection_id
   AND c.key_fingerprint = a.key_fingerprint
  JOIN vault.decrypted_secrets s ON s.id = c.vault_secret_id
  LEFT JOIN v13_live_money_policy p
    ON p.id = a.policy_id AND p.execution_account_id = a.id AND p.state = 'APPROVED'
  LEFT JOIN strata_configured_stake stake ON stake.execution_account_id = a.id
  WHERE a.owner_user_id = $1::uuid
    AND a.id = $2
    AND a.owner_user_id IS NOT NULL
    AND c.role = 'restricted_execution'
    AND c.revoked_at IS NULL
    AND c.verified_at IS NOT NULL
    AND c.verification_reason = 'credential_verified'
    AND a.subaccount = 1
    AND a.exchange_index = 2
`;

import {containedProductionFetch,createIndependentProductionFetch,independentLiveRolloutAllowed,qualifyPublicIndependentLiveScope} from "../v13-production/liveEntryContainment";
import {nativeRecrossSelected} from "../v13-production/nativeTerminalZero";
import {DirectEntrySource} from "../v13-production/directEntrySource";
import {CHAMPION_BOT,readRuntimeBotChoice} from "../strategies/ownerBotCatalog";
import {publicSelfServiceRequested} from "./ownerSelfServiceEligibility";

/** Distinct from global fetch, with transitional entry containment at the last HTTP boundary. */
export async function personalProductionFetch(
  input: Parameters<typeof fetch>[0],
  init?: Parameters<typeof fetch>[1],
): Promise<Response> {
  return containedProductionFetch(input,init);
}

type OwnerStart = Parameters<PersonalSessionControl["start"]>[0];
type WorkerOpening = OwnerStart | {userId:string;accountId:string;action:"HELD_HANDOFF"};
type StartResult = Awaited<ReturnType<PersonalSessionControl["start"]>>;
type HeldStartResult = StartResult & { recoveryCapability?: HeldHandoffCapability };
type ReleaseRequest = Readonly<{ownerId: string; accountId: string; releaseSha: string}>;
type HeldCoordinator = ReturnType<typeof createCoordinatedHeldHandoff>;
type CoordinatedAcceptResult = Exclude<Awaited<ReturnType<HeldCoordinator["accept"]>>, { status: "COMMITTED" }> |
  { status: "COMMITTED"; observationId: string; start: HeldStartResult };
type ReleaseMode = "drain" | "accept" | "reclaim";
type IncumbentRelease = {
  lease: IncumbentLease;
  gate: ReturnType<typeof createIncumbentHeldDrain>;
  stopScheduling: () => void;
  release: (mayDrain: () => boolean, transport: typeof fetch) => ReturnType<typeof transferDrainedHeldLease>;
};
type OpenWorker = { ok: true; worker: SchedulableWorker; state?: AccountDispatchState;
  disarm?: RunningWorker["disarm"]; incumbent?: IncumbentRelease }
  | { ok: false; reason: string };
type CommittedHandoff = NonNullable<ReturnType<typeof takeHeldHandoff>>;
type HeldOpening = {
  handoff: CommittedHandoff;
  signal: AbortSignal;
  mayStart: () => boolean;
  unregisterRetired: (worker: SchedulableWorker) => void;
};

export function createOwnedTradingSupervisor(open: (input: OwnerStart) => Promise<OpenWorker>): PersonalSessionControl {
  return createTradingSupervisor(input => input.action === "HELD_HANDOFF"
    ? Promise.resolve({ok:false,reason:"held_bootstrap_capability_invalid"})
    : open(input)).control;
}

/** Server-internal lifecycle owner. The staging callbacks supply held admission. */
export function createTradingSupervisor(open: (input: WorkerOpening, held?: HeldOpening) => Promise<OpenWorker>,
  stopOpeningHandoff?: (userId:string,accountId:string,action:LeaseAction) => Promise<{entriesBlocked:boolean;managingExposure:boolean}>) {
  const workers = new Map<string, RunningWorker>();
  let closing=false;
  let shutdown:Promise<{stopped:boolean;managingExposure:boolean}>|null=null;
  // An opening session already owns a lifecycle operation even before its
  // worker is registered. Do not duplicate that operation or certify STOP
  // while it can still install a scheduled worker after the caller returns.
  const starts = new Map<string, {
    ownerUserId: string;
    transferredHeldOnly: boolean;
    cancelHeldOpening?: () => void;
    result: Promise<StartResult>;
  }>();
  // A new START is refused while any earlier control can still disarm its
  // account. Do not queue an automatic restart behind STOP/KILL. Counts allow
  // KILL to close local gates immediately even when another STOP is waiting.
  const stops = new Map<string, { ownerUserId: string; pending: number; fenceHandoff: boolean }>();
  const ownerStops = new Map<string, number>();
  const releases = new Map<string, { ownerId: string; cancelled: boolean; accepting: boolean }>();
  const stopAccount = async (userId: string, accountId: string, action: LeaseAction) => {
    const pending = starts.get(accountId), running = workers.get(accountId), stopping = stops.get(accountId);
    const release = releases.get(accountId);
    if ([pending, running, stopping].some(operation => operation && operation.ownerUserId !== userId) ||
        (release && release.ownerId !== userId))
      return { workerStopped: false, managingExposure: false };
    if (release) release.cancelled = true;
    if (running?.incumbent) running.incumbentReclaimCancelled = true;
    const control = stopping ?? { ownerUserId: userId, pending: 0, fenceHandoff: false };
    if (pending?.cancelHeldOpening || (release?.accepting && !running)) control.fenceHandoff = true;
    control.pending++;
    stops.set(accountId, control);
    try {
      if (control.fenceHandoff) {
        // The transferred lease exists before the factory starts. Fence it
        // now. Overlapping controls still need the fence if the factory
        // unwinds before an earlier control's durable write returns.
        pending?.cancelHeldOpening?.();
        const stopped = await stopOpeningHandoff?.(userId, accountId, action);
        return { workerStopped: stopped?.entriesBlocked === true, managingExposure: false };
      }
      if (pending) {
        try { await pending.result; }
        catch { return { workerStopped: false, managingExposure: false }; }
      }
      // Keep the existing authoritative exposure check: STOP may retain an
      // entry-held protective worker, whereas KILL must stop it completely.
      return await stopOne(workers, userId, accountId, action);
    } finally {
      control.pending--;
      if (control.pending === 0 && stops.get(accountId) === control) stops.delete(accountId);
    }
  };
  const start = async (input: WorkerOpening, take?: () => CommittedHandoff | undefined): Promise<HeldStartResult> => {
    if(closing)return {ok:false,reason:'worker_process_shutting_down',workerStarted:false};
    input = { ...input };
    const stopping = stops.get(input.accountId);
    if (stopping || ownerStops.has(input.userId) || releases.has(input.accountId)) {
      return { ok: false, reason: stopping && stopping.ownerUserId !== input.userId
        ? "foreign_execution_account" : "worker_control_in_progress", workerStarted: false };
    }
    const pending = starts.get(input.accountId);
    if (pending) {
      if (pending.ownerUserId !== input.userId)
        return { ok: false, reason: "foreign_execution_account", workerStarted: false };
      if(take || pending.transferredHeldOnly)
        return {ok:false,reason:"held_handoff_worker_control_in_progress",workerStarted:false};
      return pending.result;
    }
    const existing = workers.get(input.accountId);
    if (existing && existing.ownerUserId !== input.userId) {
      return { ok: false, reason: "foreign_execution_account", workerStarted: false };
    }
    if (existing?.worker.isScheduled()) {
      if(take || existing.transferredHeldOnly)
        return {ok:false,reason:"held_handoff_worker_already_managing",workerStarted:false};
      return { ok: true, reason: "worker_already_running", workerStarted: true };
    }
    if(existing && !existing.worker.isIdle?.() && (take || existing.transferredHeldOnly))
      return {ok:false,reason:"held_handoff_worker_control_in_progress",workerStarted:false};
    // All process-local control checks and the one-use take are synchronous
    // with starts.set below. A refused admission does not spend the capability.
    const handoff = take?.();
    if(take&&!handoff)return {ok:false,reason:"held_bootstrap_capability_invalid",workerStarted:false};
    // The control maps are temporary barriers. This signal belongs to the
    // spent capability and stays aborted even if the durable disarm fails.
    const cancellation = handoff ? new AbortController() : undefined;
    const mayStart = () => !cancellation?.signal.aborted && !closing &&
      !stops.has(input.accountId) && !ownerStops.has(input.userId);
    const unregisterRetired = (worker: SchedulableWorker) => {
      if(workers.get(input.accountId)?.worker===worker)workers.delete(input.accountId);
    };
    // Register before invoking open so STOP can cancel held admission or
    // disarm an already opened worker before its first timer can run.
    const result = Promise.resolve().then(async () => {
      let opened: OpenWorker;
      try {
        opened = await open(input, handoff && cancellation
          ? {handoff,signal:cancellation.signal,mayStart,unregisterRetired} : undefined);
      } catch (error) {
        if (!handoff) throw error;
        opened = {ok:false,reason:"held_bootstrap_unverified"};
      }
      if (handoff && !mayStart()) {
        if (opened.ok) opened.worker.stop();
        return {ok:false,reason:"held_bootstrap_cancelled",workerStarted:false};
      }
      if (!opened.ok) {
        const recovery = handoff && mayStart() ? await handoff.issueRecovery() : undefined;
        return {ok:false,reason:opened.reason,workerStarted:false,
          ...(recovery && mayStart() ? {recoveryCapability:recovery} : {})};
      }
      if(closing&&opened.state)opened.state.entriesAuthorized=false;
      if (!opened.worker.isScheduled()) {
        opened.worker.stop();
        return { ok: false, reason: "worker_not_scheduled", workerStarted: false };
      }
      const registered:RunningWorker={
        ownerUserId:input.userId,worker:opened.worker,state:opened.state,disarm:opened.disarm,
        heldAfterStop:false,transferredHeldOnly:!!handoff,incumbent:opened.incumbent,
      };
      let nextProtectedCheck=0;
      registered.finalizeWhenFlat=async()=>{
        if(workers.get(input.accountId)!==registered||!registered.heldAfterStop||closing)return;
        const time=Date.now();
        if(time<nextProtectedCheck)return;
        nextProtectedCheck=time+10_000;
        await stopAccount(input.userId,input.accountId,'STOP');
      };
      workers.set(input.accountId,registered);
      opening.cancelHeldOpening = undefined;
      return closing?{ok:false,reason:'worker_process_shutting_down',workerStarted:false}:
        { ok: true, reason: "worker_scheduled", workerStarted: true };
    });
    const opening = { ownerUserId: input.userId, transferredHeldOnly:!!handoff, result,
      cancelHeldOpening: cancellation ? () => cancellation.abort() : undefined };
    starts.set(input.accountId, opening);
    try { return await result; }
    finally { if (starts.get(input.accountId)?.result === result) starts.delete(input.accountId); }
  };
  const reserveRelease = <T>(input: ReleaseRequest, mode: ReleaseMode, refused: T,
    run: (mayContinue: () => boolean, relinquish: () => void, incumbent?: IncumbentRelease) => Promise<T>): Promise<T> => {
    const { ownerId, accountId, releaseSha } = input;
    const running = workers.get(accountId);
    if (closing || starts.has(accountId) || stops.has(accountId) || ownerStops.has(ownerId) ||
        releases.has(accountId) || !cooperativeHeldReleaseQualified(releaseSha))
      return Promise.resolve(refused);
    if (mode === "accept" ? !!running : !running?.incumbent || running.ownerUserId !== ownerId)
      return Promise.resolve(refused);
    if (mode === "drain" && !running?.worker.isScheduled()) return Promise.resolve(refused);
    if (mode === "reclaim" && (running?.incumbentReclaimCancelled || running?.worker.isScheduled() ||
        running?.worker.isIdle?.() !== true)) return Promise.resolve(refused);
    const release = { ownerId, cancelled: false, accepting: mode === "accept" };
    releases.set(accountId, release);
    const relinquish = () => { if (releases.get(accountId) === release) releases.delete(accountId); };
    return run(() => !closing && !release.cancelled && workers.get(accountId) === running,
      relinquish, running?.incumbent).finally(relinquish);
  };
  const control: PersonalSessionControl = {
    quiesce(){
      if(shutdown)return shutdown;
      closing=true;
      // Close entry gates synchronously, before any asynchronous STOP proof.
      for(const r of workers.values())if(r.state)r.state.entriesAuthorized=false;
      shutdown=(async()=>{
        const identities=new Map<string,string>();
        for(const [id,r] of workers)identities.set(id,r.ownerUserId);
        for(const [id,r] of starts)identities.set(id,r.ownerUserId);
        for(const [id,r] of releases)identities.set(id,r.ownerId);
        const running=new Set(workers.values());
        const results=await Promise.allSettled([...identities].map(async([id,owner])=>{
          const opening=starts.get(id);
          if(opening?.cancelHeldOpening){
            const fenced=await stopAccount(owner,id,'STOP');
            // The pool may still be in use by the cancelled factory.
            await opening.result;
            return fenced;
          }
          if(opening)await opening.result;
          // A pending factory can install a worker after the initial snapshot.
          // Keep its idle barrier even when fenced STOP unregisters it.
          const opened=workers.get(id);if(opened)running.add(opened);
          return stopAccount(owner,id,'STOP');
        }));
        let stopped=true,managingExposure=false;
        for(const result of results){
          if(result.status==='rejected'){stopped=false;continue;}
          if(!result.value.workerStopped)stopped=false;
          if(result.value.managingExposure){stopped=false;managingExposure=true;}
        }
        // Await pre-existing ticks before closing their database pool. An
        // uncertain dispatch remains durable; shutdown never replays it.
        if(stopped)await Promise.all([...running].map(r=>r.worker.whenIdle?.()));
        return {stopped,managingExposure};
      })();
      return shutdown;
    },
    isScheduled(userId, accountId) {
      const running = workers.get(accountId);
      return running?.ownerUserId === userId && running.worker.isScheduled();
    },
    retireSettledStoppedTask(userId,accountId,fence) {
      const r=workers.get(accountId);
      if(closing||starts.has(accountId)||stops.has(accountId)||ownerStops.has(userId)||releases.has(accountId)||
         !r||r.ownerUserId!==userId||r.heldAfterStop!==true||!r.state||
         r.state.entriesAuthorized!==false||r.state.accountKill||r.state.presentedToken!==fence||
         !r.worker.isScheduled()||r.worker.isIdle?.()!==true)return false;
      // No await during local generation check, timer retirement and unregister.
      // Keep every durable reservation, order, ledger row and lease untouched.
      r.heldAfterStop=false;
      r.worker.onTickFinished=null;
      r.worker.stop();
      if(r.worker.isScheduled())return false;
      workers.delete(accountId);
      return true;
    },
    start: input => start(input),
    async stop(input) {
      return stopAccount(input.userId, input.accountId, input.action ?? "STOP");
    },
    async stopOwner(userId, action = "STOP") {
      ownerStops.set(userId, (ownerStops.get(userId) ?? 0) + 1);
      try {
        let workerStopped = true;
        let managingExposure = false;
        const accountIds = new Set([
          ...[...workers].filter(([, running]) => running.ownerUserId === userId).map(([id]) => id),
          ...[...starts].filter(([, pending]) => pending.ownerUserId === userId).map(([id]) => id),
          ...[...stops].filter(([, stopping]) => stopping.ownerUserId === userId).map(([id]) => id),
          ...[...releases].filter(([, release]) => release.ownerId === userId).map(([id]) => id),
        ]);
        // Close all available local gates immediately, then retain the owner
        // barrier until EVERY disarm settles, including after one fails.
        const results = await Promise.allSettled([...accountIds].map(accountId =>
          stopAccount(userId, accountId, action)));
        for (const result of results) {
          if (result.status === "rejected") throw result.reason;
          if (!result.value.workerStopped) workerStopped = false;
          if (result.value.managingExposure) managingExposure = true;
        }
        return { workerStopped, managingExposure };
      } finally {
        const remaining = ownerStops.get(userId)! - 1;
        if (remaining === 0) ownerStops.delete(userId);
        else ownerStops.set(userId, remaining);
      }
    },
  };
  return {
    control,
    startTransferred: (scope: ReleaseRequest, take: () => CommittedHandoff | undefined) =>
      start({userId:scope.ownerId,accountId:scope.accountId,action:"HELD_HANDOFF"},take),
    reserveRelease,
  };
}

export function createProductionPersonalSession(
  db: Pool | { query(text: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }> },
  options: {
    /** Fixed by server composition; rechecked before signer use and lease claim. */
    expectedBotId?:RuntimeBotId;
    kalshiGet?: typeof getScopedKalshiJson;
    verifyFee?: typeof verifyCurrentFeeArtifact;
    now?: () => number;
    /** LOCAL prototype opt-in. Production construction leaves this disabled. */
    publicMetadataPrefetch?: boolean;
    finalPublicMetadataPrefetch?: boolean;
    earlyDirectPublicMetadataPrefetch?: boolean;
    overlapInitialMarketRead?: boolean;
    /** Process-only experimental scheduling switches, never execution authority. */
    overlapFinalAccountSnapshot?: boolean;
    boundedHistoryReads?: boolean;
    /** Scoped rollout selection only. Requires reviewed registry and current signed evidence. */
    directPrecisionSizing?: (scope: {ownerId:string;accountId:string;releaseSha:string})=>Promise<boolean>|boolean;
    /** Server-side binding only. Grants no command or successor authority. */
    bindCooperativeHeldIncumbent?: boolean;
    /** Offline/staging composition only. The API runtime never supplies it. */
    cooperativeHeldHandoffStaging?: {
      transport: typeof fetch;
      coordinatorPublicKey?: Parameters<typeof createCoordinatedHeldHandoff>[1];
      onTransferAcknowledged?: (ack: HeldTransferAcknowledgment) => void;
      onBootstrapAcknowledged?: (ack: HeldBootstrapAcknowledgment) => void;
    };
  } = {},
): PersonalSessionControl & {
  /** Server-only continuation of an acknowledged cooperative transfer. */
  startTransferredHeld(capability: HeldHandoffCapability): Promise<HeldStartResult>;
  releaseHeldIncumbent(input: ReleaseRequest): ReturnType<IncumbentRelease["release"]>;
  heldHandoffDestinationId?: string;
  drainCoordinatedHeldIncumbent(authorization: CoordinatedHeldAuthorization): ReturnType<HeldCoordinator["drain"]>;
  acceptCoordinatedHeld(serializedReceipt: string): Promise<CoordinatedAcceptResult>;
  reclaimCoordinatedHeldIncumbent(serializedReceipt: string,
    authorization: CoordinatedHeldReclaimAuthorization): Promise<CoordinatedAcceptResult>;
  recoverCoordinatedHeldTransfer(serializedReceipt: string,
    authorization: CoordinatedHeldTransferRecoveryAuthorization): Promise<CoordinatedAcceptResult>;
} {
  const signedGet:typeof getScopedKalshiJson = (creds, path, query = "", fetchImpl = fetch,_host,_owner,signal,_balanceObserver,protectiveQuota) =>
    getScopedKalshiJson(creds, path, query, fetchImpl, PERSONAL_KALSHI_HOST,undefined,signal,undefined,protectiveQuota);
  const verifyFee = options.verifyFee ?? verifyCurrentFeeArtifact;
  const staging = process.env.RAILWAY_ENVIRONMENT_ID || process.env.RAILWAY_SERVICE_ID || process.env.RAILWAY_PROJECT_ID
    ? undefined : options.cooperativeHeldHandoffStaging;
  const coordinated = staging?.coordinatorPublicKey && "connect" in db
    ? createCoordinatedHeldHandoff(db, staging.coordinatorPublicKey, staging.transport) : undefined;
  const supervisor = createTradingSupervisor(async (input, heldOpening) => {
    if(options.expectedBotId&&await ownedRuntimeBot(db,input.userId,input.accountId)!==options.expectedBotId)
      return {ok:false,reason:'bot_runtime_selection_changed'};
    const held = heldOpening?.handoff;
    if((input.action==="HELD_HANDOFF")!==!!held || (held && !staging))
      return {ok:false,reason:"held_bootstrap_capability_invalid"};
    const checkHeldOpening = () => {
      if (heldOpening && !heldOpening.mayStart()) throw Error("held_bootstrap_cancelled");
    };
    if(held){
      checkHeldOpening();
      await held.assertBootstrap();
      checkHeldOpening();
    }
    const transferred = held?.scope;
    const get: typeof getScopedKalshiJson = held && staging
      ? (creds, path, query, _fetch, host, owner, signal, balanceObserver, quota) =>
        signedGet(creds, path, query, staging.transport, host, owner, signal, balanceObserver, quota)
      : options.kalshiGet ?? signedGet;
    const now = held ? Date.now : options.now ?? Date.now;
    const loaded = await loadSigner(db, input.userId, input.accountId);
    if (!loaded.ok) return loaded;
    const material = parseSecret(loaded.row.decrypted_secret);
    if (!material) return { ok: false, reason: "personal_signer_unavailable" };
    const fingerprint = dedicatedSignerFingerprint(material.keyId, material.privateKey);
    if (!fingerprint || fingerprint !== text(loaded.row.key_fingerprint) || fingerprint !== text(loaded.row.credential_fingerprint)) {
      return { ok: false, reason: "credential_fingerprint_mismatch" };
    }
    // Independent worker-level guard: outstanding cashier transfers must settle
    // before a live worker can acquire a lease, even if the controller races.
    if (process.env.STRATA_MANUAL_WITHDRAWALS_ENABLED === "true" || process.env.STRATA_OWNER_CASH_TRANSFERS_V1_ENABLED === "true") {
      try {
        const withdrawals = await db.query(
          "SELECT id FROM private.strata_manual_profit_withdrawals WHERE execution_account_id=$1 AND owner_user_id=$2::uuid AND (state IN ('attempted','pending','uncertain') OR state='prepared' AND expires_at>clock_timestamp()) LIMIT 1",
          [input.accountId, input.userId],
        );
        if (withdrawals.rows.length > 0) return { ok: false, reason: "withdrawal_in_progress" };
      } catch {
        return { ok: false, reason: "withdrawal_safety_unavailable" };
      }
    }
    if (process.env.STRATA_AUTOMATIC_WITHDRAWALS_ENABLED === "true" || process.env.STRATA_OWNER_CASH_TRANSFERS_V1_ENABLED === "true") {
      try {
        const hold=await db.query(
          "SELECT state FROM private.strata_auto_withdrawal_maintenance WHERE owner_user_id=$1::uuid AND execution_account_id=$2 AND state <> 'completed' LIMIT 1",
          [input.userId,input.accountId],
        );
        if(hold.rows.length)return {ok:false,reason:"automatic_withdrawal_maintenance_active"};
      }catch{return {ok:false,reason:"automatic_maintenance_safety_unavailable"};}
    }
    // A historical commissioning marker or any other account risk hold must
    // be resolved using the authenticated owner reconciliation/repair workflow.
    // Commissioned=true and switches OFF are not sufficient to clear a hold.
    // Never create a worker lease, call Kalshi, or submit an order while held.
    if (loaded.row.blocked_reason !== null &&
        loaded.row.blocked_reason !== undefined) {
      return { ok: false, reason: "execution_account_risk_freeze_requires_reconciliation" };
    }
    if (!flag(loaded.row.commissioned)) return { ok: false, reason: "user_execution_account_not_commissioned" };
    if (flag(loaded.row.kill_switch) || !flag(loaded.row.execution_enabled)) {
      return { ok: false, reason: "account_kill_switch" };
    }
    const live = await db.query(
      "SELECT live_execution_enabled, manual_kill_switch FROM live_execution_config WHERE id = 'singleton'",
    );
    const gate = live.rows[0];
    const killOff = gate?.manual_kill_switch === false || gate?.manual_kill_switch === "f" || gate?.manual_kill_switch === "false";
    if (!gate || !killOff) return { ok: false, reason: "global_kill_switch" };
    if (!(gate.live_execution_enabled === true || gate.live_execution_enabled === "t" || gate.live_execution_enabled === "true")) {
      return { ok: false, reason: "live_execution_not_enabled" };
    }
    if (!flag(loaded.row.cash_precision_verified)) return { ok: false, reason: "cash_not_reconciled" };
    // Match ARM's read-only authorization preflight, then independently
    // reconcile signed exchange state and all remaining START requirements.
    const authority = await verifyPersonalStartupAuthority(db, input.userId);
    if (!authority.ok) return authority;
    const { startupSha, standingMode } = authority;
    const configuredStake = number(loaded.row.configured_stake_cents);
    if (configuredStake === null) return { ok: false, reason: "configured_stake_missing" };
    const digest = text(loaded.row.fee_artifact_digest);
    const policyHash = text(loaded.row.policy_hash);
    const policyVersion = text(loaded.row.fee_policy_version);
    const sourceUrl = text(loaded.row.fee_source_url);
    const formulaVersion = text(loaded.row.fee_formula_version);
    if (!digest || !policyHash || !policyVersion || !sourceUrl || !formulaVersion || loaded.row.policy_state !== "APPROVED") {
      return { ok: false, reason: "fee_evidence_missing" };
    }
    const observedAt = now();
    const identity: Identity = { subaccount: 1, exchangeIndex: 2, keyFingerprint: fingerprint };
    const leaseIds = leaseIdentity(loaded.row);
    if (transferred && (startupSha !== transferred.releaseSha || fingerprint !== transferred.keyFingerprint ||
      digest !== transferred.feeDigest || policyHash !== transferred.policyHash ||
      loaded.row.credential_id !== transferred.credentialId || loaded.row.cash_micros !== transferred.cashMicros ||
      loaded.row.reserved_micros !== transferred.reservedMicros || !leaseIds ||
      leaseIds.financialAccountId !== transferred.financialAccountId ||
      leaseIds.providerConnectionId !== transferred.providerConnectionId || leaseIds.vaultSecretId !== transferred.vaultSecretId))
      return {ok:false,reason:"held_bootstrap_scope_changed"};
    let hasPosition = false;
    if (!held) {
      const feeds = await readOwnedKalshiFeeds(material, observedAt, get, options.boundedHistoryReads===true&&(parseReviewedApiSource(sourceUrl)||parseDurableFeeSource(sourceUrl))?{mode:"bounded_history_reads_v1"}:undefined);
      if (!feeds.ok) return feeds;
      const requests = await loadRequests(db, input.accountId);
      const snapshot = emptySnapshot(identity, feeds, requests);
      if (!("identity" in snapshot)) return snapshot;
      hasPosition = snapshot.positions.length > 0;
      // A non-empty history is not permission to spend stale cash.
      const cashProof=verifiedStartCash({
        ledgerMicros:loaded.row.cash_micros,
        exchangeMicros:feeds.cashMicros,
        reservedMicros:loaded.row.reserved_micros,
        reconciledAt:loaded.row.reconciled_at,
        observedAtMs:observedAt,
      });
      if(!cashProof.ok)return cashProof;
    }
    const alternate=parseOwnerFeeSource(sourceUrl);
    const apiSource=parseReviewedApiSource(sourceUrl);
    const ownerV3Source=parseV3FeeSource(sourceUrl);
    const durableSource=parseDurableFeeSource(sourceUrl);
    if(durableSource&&(!isDurableFeeVersion(policyVersion)||formulaVersion!==STANDARD_QUADRATIC_FEE_FORMULA_VERSION))return {ok:false,reason:'durable_fee_policy_identity_invalid'};
    if(held&&!apiSource&&!durableSource)return {ok:false,reason:"held_bootstrap_fee_source_unsupported"};
    const heldFeeAtStart=transferred?await readHeldProtectiveMarketFee({ownerId:input.userId,accountId:input.accountId,
      market:transferred.market,sourceUrl,policyVersion,formulaVersion,digest}).catch(()=>null):null;
    if(held&&!heldFeeAtStart)return {ok:false,reason:"held_bootstrap_protective_fee_unverified"};
    const durableAtStart=durableSource&&!held?await verifyDurableFeeStage(input.userId,input.accountId,sourceUrl,'ENTRY'):null;
    if(durableSource&&!held&&(!durableAtStart?.ok||durableAtStart.sourceDigest!==digest))return {ok:false,reason:'durable_fee_startup_proof_unavailable'};
    if(alternate && (policyVersion!==OPERATOR_FEE_SOURCE_POLICY ||
       formulaVersion!==STANDARD_QUADRATIC_FEE_FORMULA_VERSION))
      return {ok:false,reason:"source_policy_identity_invalid"};
    if(apiSource && (policyVersion!==API_SOURCE_POLICY_VERSION ||
       formulaVersion!==API_SOURCE_FORMULA_VERSION))
      return {ok:false,reason:"api_source_policy_identity_invalid"};
    if(ownerV3Source && (policyVersion!==V3_FEE_POLICY_VERSION ||
       formulaVersion!==V3_FEE_FORMULA_VERSION))
      return {ok:false,reason:"owner_v3_fee_policy_identity_invalid"};
    const operatorAtStart=alternate?
      await verifyOwnerFeeSourceStage(input.userId,"STEP_11",sourceUrl):null;
    if(alternate && (!operatorAtStart?.ok || operatorAtStart.identity.digest!==digest))
      return {ok:false,reason:"operator_source_release_unavailable"};
    const apiAtStart=apiSource&&!held?
      await verifyReviewedApiFeeSourceStage(input.userId,"STEP_11",sourceUrl):null;
    if(apiSource && !held && (!apiAtStart?.ok || apiAtStart.identity.grantId!==apiSource.grantId))
      return {ok:false,reason:"reviewed_api_source_release_unavailable"};
    // Signed issuer-origin monetary authority is owner-only, not a reused
    // REVIEWED_API_V2 human reviewer identity. Fail closed if expired,
    // mismatched to the actual deployment, or no current official proof.
    const ownerV3AtStart=ownerV3Source?
      await verifyOwnerStandingFee(input.userId,"STEP_11",sourceUrl):null;
    if(ownerV3Source && (!ownerV3AtStart?.ok ||
       ownerV3AtStart.identity.sourceAuthorityId!==ownerV3Source ||
       ownerV3AtStart.identity.sourceDigest!==digest ||
       ownerV3AtStart.identity.sha!==startupSha))
      return {ok:false,reason:"owner_standing_fee_source_release_unavailable"};
    // The commissioning digest is a historical observation. Refresh the API
    // source for the exact target market at every readMarket and final POST.
    // The direct owner's standing policy has no human reviewer requirement,
    // but must prove authoritative monetary schedule + current Kalshi market.
    // Isolated test-injected fee verifiers never invoke the production source.
    const monetaryAtStart=!apiSource&&!alternate&&!ownerV3Source&&!durableSource&&!options.verifyFee?
      await verifyMonetaryFeeContract("STEP_11"):null;
    if(monetaryAtStart && (!monetaryAtStart.ok||
       !monetaryAtStart.monetaryFeeAuthorized||monetaryAtStart.sourceDigest!==digest))
      return {ok:false,reason:monetaryAtStart.ok?"fee_artifact_unverified":monetaryAtStart.reason};
    const artifact=heldFeeAtStart?{valid:true,digest,verifiedAt:heldFeeAtStart}:
      durableSource&&durableAtStart?.ok?{valid:true,digest,verifiedAt:durableAtStart.verifiedAtMs}:ownerV3Source&&ownerV3AtStart?.ok?
      {valid:true,digest,verifiedAt:ownerV3AtStart.identity.verifiedAtMs}:
      apiSource && apiAtStart?.ok?
      {valid:true,digest,verifiedAt:apiAtStart.identity.verifiedAtMs}:
      alternate && operatorAtStart?.ok?
      {valid:true,digest:operatorAtStart.identity.digest,
       verifiedAt:operatorAtStart.identity.verifiedAtMs}:
      monetaryAtStart?.ok?
      {valid:true,digest,
       verifiedAt:Date.parse(monetaryAtStart.verifiedAt??"")}:
      await verifyFee({ digest, policyVersion, sourceUrl, formulaVersion });
    if (!artifact.valid || artifact.digest !== digest || !artifact.verifiedAt) {
      return { ok: false, reason: "fee_evidence_missing" };
    }
    const directRolloutScope=Object.freeze({ownerId:input.userId,accountId:input.accountId,releaseSha:startupSha});
    // Existing startup already checked signed cash, current fees and the
    // standing bootstrap grant. Public admission adds verified account
    // linkage without a manually configured customer. No grant is minted.
    const publicAdmission=!held&&publicSelfServiceRequested()&&standingMode
      ?await qualifyPublicIndependentLiveScope(db,directRolloutScope):null;
    if(publicAdmission&&(publicAdmission.keyFingerprint!==fingerprint||publicAdmission.policyHash!==policyHash))
      return {ok:false,reason:"public_live_account_scope_changed"};
    const directAllowed=independentLiveRolloutAllowed(directRolloutScope,process.env,publicAdmission);
    // A known holding requires qualified direct held protection. For an
    // unbound API account, admit only authentic read-only UNKNOWN recovery.
    if(!held&&requireIndependentPaperCutover()&&!directAllowed){
      if(hasPosition)
        return {ok:false,reason:"existing_position_requires_independent_protection"};
      const unresolved=await readUnresolvedIntentMode((sql,values)=>db.query(sql,values),input.accountId);
      if(!unresolved.ok)return unresolved;
      if(unresolved.mode==="entries")return {ok:false,reason:"production_independent_entry_source_unavailable"};
    }
    const drain = !held && publicAdmission && directAllowed && (options.bindCooperativeHeldIncumbent || staging) &&
      cooperativeHeldReleaseQualified(startupSha) && "connect" in db ? createIncumbentHeldDrain() : null;
    const holderId = held?.holderId ?? drain?.holderId ?? `personal-${randomUUID()}`;
    if (!leaseIds) return { ok: false, reason: "worker_lease_unavailable" };
    // Startup performs network reads. Recheck the owner-selected engine before
    // acquiring a financial worker lease; never turn a changed selection into
    // a worker running the other bot's implementation.
    if(options.expectedBotId&&await ownedRuntimeBot(db,input.userId,input.accountId)!==options.expectedBotId)
      return {ok:false,reason:'bot_runtime_selection_changed'};
    const claimed = held ? {ok:true as const,fencingToken:held.fencingToken} : await claimWorkerLease(db, {
      ...leaseIds, ownerUserId: input.userId, executionAccountId: input.accountId,
      holderId, fingerprint, now: new Date(observedAt).toISOString(),
      staleBefore: new Date(observedAt - ACCOUNT_WORKER_LEASE_TTL_MS).toISOString(),
    });
    if (!claimed.ok) return claimed;
    const state = dispatchState(input.userId, fingerprint, claimed.fencingToken);
    if(held){state.armRequested=false;state.entriesAuthorized=false;}
    let feeVerifiedAt = artifact.verifiedAt;
    let feeCheckedAt = observedAt;
    // This short-lived technical release may be renewed while the owner worker
    // keeps reconciling. Keep its eligibility separate from the *sticky*
    // entriesAuthorized latch used for STOP, fencing, uncertain orders,
    // maintenance and protective-exit failures. A fresh, independently reviewed
    // signed release can reopen this ONE transient gate, never a terminal hold.
    const technicalRelease = new TechnicalReleaseEntryGate();
    // Emit only on a closed fence, after the no-send/unknown decision. Bound
    // duplicate stage reports per worker; logging must never change the gate.
    const protectiveDiagnosticLastAt=new Map<string,number>();
    const reportProtectiveDiagnostic=(phase:"final_fence"|"restart"|"post_read",stage:string,fault?:{operation:string;sqlState?:string})=>{
      try{
        const now=performance.now(),key=phase+":"+stage+":"+(fault?.operation??"")+":"+(fault?.sqlState??"");
        if(!Number.isFinite(now))return;
        const last=protectiveDiagnosticLastAt.get(key);
        if(last!==undefined&&now-last<60_000)return;
        protectiveDiagnosticLastAt.set(key,now);
        logger.warn({event:"protective_exit_diagnostic",phase,stage,
          ...(fault?{fenceOperation:fault.operation,sqlState:fault.sqlState}:{}),
        },"Protective exit remains unverified");
      }catch{/* reporting cannot give or revoke authority */}
    };
    let finalLedger:import("../v13-production/ledger").ProductionLedger|null=null;
    // Rollout OFF until the replacement has completed signed qualification.
    // The flag is not consent, fee authority or a release approval.
    const selectedBot=directAllowed?await readRuntimeBotChoice(db,input.userId,input.accountId,policyHash,startupSha):CHAMPION_BOT;
    const directScope={accountId:input.accountId,ownerId:input.userId,worker:{
      holderId,fencingToken:String(claimed.fencingToken),credentialFingerprint:fingerprint,releaseSha:startupSha}};
    const directSource=held && transferred
      ?DirectEntrySource.heldMarketObservation(directScope,{positionId:transferred.parentId,
        credentialId:transferred.credentialId,financialAccountId:transferred.financialAccountId,
        providerConnectionId:transferred.providerConnectionId,vaultSecretId:transferred.vaultSecretId,
        feeDigest:transferred.feeDigest,policyHash:transferred.policyHash,assertRelease:held.assertRelease})
      :directAllowed?DirectEntrySource.marketObservation(directScope,
        {policyHash,configuredStakeCents:configuredStake,policyRevision:number(loaded.row.risk_policy_revision),allocationPreset:text(loaded.row.risk_preset_id)},selectedBot):null;
    const rawOwnedTransport=directAllowed?createIndependentProductionFetch(()=>finalLedger,undefined,directRolloutScope,publicAdmission):personalProductionFetch;
    const precisionScope=Object.freeze({ownerId:input.userId,accountId:input.accountId,releaseSha:startupSha});
    // Never reopen legacy entries on cold start after a run decision. A
    // missing/mismatched grant only contains entries. Held recovery stays live.
    const runRequired=!held&&!!directSource&&await requiresDirectRun(db,precisionScope).catch(()=>true);
    const features=await directWorkerFeatures(precisionScope,selectedBot===CHAMPION_BOT,
      !held&&!!directSource&&directAllowed&&nativeRecrossSelected(startupSha),
      !held&&directAllowed?options.directPrecisionSizing:undefined);
    const holdRunEntries=runRequired&&(!features.precision||!features.recross||!directRunPinned(startupSha));
    if(holdRunEntries)state.entriesAuthorized=false;
    const assertPrecisionRelease=()=>{
      if(deployedGitSha()!==startupSha||features.combined!==combinedOwnerRelease()||!directPrecisionReleaseCurrent(startupSha)||
        runRequired&&!directRunPinned(startupSha))throw Error("direct_rounding_release_changed");
    };
    const directRounding=features.precision?createDirectRoundingRuntime(input.accountId,fingerprint,
      createDirectRoundingOwnedAdapters({query:(sql,values)=>{
        const tx=finalLedger?.currentTransaction();
        return tx?tx.query(sql,values):db.query(sql,values);
      }},input.userId)):null;
    const timingObserver:TimingObserver=event=>logger.info({event:"strata_execution_stage",...event});
    const timingContext={accountId:input.accountId,mode:"LIVE" as const};
    let finalPublicMetadata:FinalPublicMetadataPhases|null=null;
    const measuredFetch=timedFinalFetch(raw=>{
    const clockCheckedTransport=createEntryWireClockFetch(()=>{
      if(!finalLedger)throw new Error("production_final_wire_clock_missing");
      finalLedger.assertFinalWireClock();
    },raw);
    return durableSource ? createGuardedDurableFeeFetch(input.userId,input.accountId,sourceUrl,clockCheckedTransport,policyHash,fingerprint,claimed.fencingToken,holderId,digest,{borrowTransaction:()=>finalLedger?.currentTransaction()??null,wireScope:()=>finalLedger?.currentWireScopeToken()??null,consumePublicMetadata:(id,ticker)=>finalPublicMetadata?.consumeDurableWire(id,ticker)}) : apiSource ? createGuardedReviewedApiFeeFetch(input.userId,input.accountId,sourceUrl,clockCheckedTransport,policyHash,fingerprint,claimed.fencingToken,holderId,{borrowTransaction:()=>finalLedger?.currentTransaction()??null,consumePublicMetadata:(id,ticker)=>finalPublicMetadata?.consumeWire(id,ticker)}) :
      ownerV3Source ? createGuardedOwnerV3FeeFetch(input.userId,input.accountId,sourceUrl,
        clockCheckedTransport,policyHash,fingerprint,claimed.fencingToken,holderId,digest,
        {borrowTransaction:()=>finalLedger?.currentTransaction()??null}) :
      alternate ? createGuardedOwnerFeeFetch(input.userId,sourceUrl,clockCheckedTransport) :
      !options.verifyFee ? createGuardedMonetaryFeeFetch(input.userId,input.accountId,clockCheckedTransport,policyHash,
        fingerprint,claimed.fencingToken,holderId,digest,{borrowTransaction:()=>finalLedger?.currentTransaction()??null}) : clockCheckedTransport;
    },rawOwnedTransport,timingObserver,timingContext);
    let activeMetadata:MetadataPrefetchAttempt|null=null;
    let heldReadAbort:AbortSignal|null=null;
    const fillOrderFailures=new WeakMap<Error,OwnedKalshiRead|null>();
    let acknowledgedGap:{gap:FillOrderGap;entry:AcknowledgedEntry}|null=null;
    let protectivePreparationControl:AbortController|null=null;
    let protectivePreparationScope:ProtectivePreparationDeadline|null=null;
    let recoveryAbort:AbortController|null=null;
    let championAckRetryAbort:AbortController|null=null;
    const metadataScope=()=>({accountId:input.accountId,ownerId:input.userId,releaseSha:deployedGitSha(),
      holderId,fence:String(state.fencingToken),policyHash});
    let heldRecoveryScope:RecoveryHoldScope|null=null;
    let protectiveExitPending=false;
    let protectiveExitFailureLatched=false;
    let ownerDisarmRequestedLocally=false;
    let workerLeaseReportedDisarmed=false;
    const session = openOwnedExecutionSession({
      pool: db as Pool,
      ownerUserId: input.userId,
      executionAccountId: input.accountId,
      material,
      now,
      state,
      timingObserver,
      entriesOpen: () => !held&&!protectiveExitPending&&technicalRelease.mayEnter(state.entriesAuthorized, state.accountKill),
      // This is the only LIVE exit producer. The source selection comes from
      // the unchanged strategy and owned PostgreSQL position, NOT a browser.
      // The signer and lease are captured from this authenticated vault session.
      dispatchProtectiveExit: async selection => {
        if(held)await held.assertCurrentLease();
        if (process.env.STRATA_PROTECTIVE_EXIT_SIGNED_RELEASE !== "true") {
          state.entriesAuthorized = false;
          throw new Error("protective_exit_release_disabled");
        }
        if (state.accountKill || state.globalKill || state.presentedToken !== claimed.fencingToken) {
          state.entriesAuthorized = false;
          throw new Error("protective_exit_worker_lease_or_kill_changed");
        }
        const control=new AbortController();
        let advisoryPublicRead:object|undefined,initialFeeRead:object|undefined,reserveWindow:PostCommitProtectiveWindow|undefined;
        protectivePreparationControl=control;
        let diagnosticIntentId:string|undefined,diagnosticReason:unknown;
        try {
          // Fresh entries are halted as soon as an outbound EXIT intent is
          // prepared. Never initiate a second entry when exit evidence is
          // uncertain or the exchange account is being reduced.
          technicalRelease.beginReconciliation();
          // A normal exit is a transient exposure hold, not an owner STOP.
          // Only committed, fully flat reconciliation can reopen eligibility.
          // Financial preparation commits an accountable V13 SELL intent but
          // DOES NOT send an order. It independently rechecks position,
          // strategy, approved policy/fees, book, stake and exit floor.
          const initialReadDeadline=protectivePreparationDeadline(control.signal);
          protectivePreparationScope=initialReadDeadline;
          initialFeeRead=directSource&&(apiSource||durableSource)?beginIndependentProtectiveInitialFee({
            ownerId:input.userId,accountId:input.accountId,market:selection.market,
            holderId,fencingToken:claimed.fencingToken,
          },initialReadDeadline):undefined;
          const {id,request,sealFreshness} = await session.executor.prepareExitWithCommittedRequest(
            selection.positionId,selection.minimumExitMicros/1_000_000,selection.directHeldId,
            directSource&&(apiSource||durableSource)?{refreshHeldBeforeIntent:true,deadline:initialReadDeadline}:undefined,
          );
          diagnosticIntentId=id;
          protectivePreparationControl=null;
          protectivePreparationScope=null;
          // The new read still initiates independently after financial COMMIT.
          // Start read-only RESERVE history alongside depth; delay locked
          // reservation until the exact sealed IOC passes both. No new fee
          // sample, fresh timestamp, or authority is created by overlap.
          const depthPath=`/trade-api/v2/markets/${encodeURIComponent(selection.market)}/orderbook`;
          const supportsSealOverlap=!!(directSource&&(apiSource||durableSource));
          if(supportsSealOverlap&&!sealFreshness)throw new ProtectiveExitPostCommitExpired();
          const window=supportsSealOverlap&&sealFreshness?postCommitProtectiveWindow(sealFreshness,now):undefined;
          reserveWindow=window;
          const order=window?sealFinancialProtectiveExitRequest(selection,request)
            :sealedFinancialProtectiveExitOrder(selection,request,await refreshSealedExitDepth(selection.side,now,
              ()=>get(material,depthPath,"?depth=100")));
          // The separate initial/final fee sample remains bounded before
          // PREPARED. RESERVE needs its own current 3s market evidence; start
          // its one public read after COMMIT, alongside depth and history.
          if(window)advisoryPublicRead=beginProtectiveAdvisoryPublicRead({
            ownerId:input.userId,accountId:input.accountId,market:selection.market,
            holderId,fence:claimed.fencingToken,
          },window.signal);
          const lease = { holderId, fencingToken: claimed.fencingToken };
          const advisoryAttempt=directSource&&(apiSource||durableSource)
            ?createProtectiveFeeAdvisoryAttempt(input.userId,input.accountId,material,order,lease,advisoryPublicRead):undefined;
          const reservation = await reserveOwnedEmergencyExitProof(
            input.userId, input.accountId, material, order, lease, undefined, advisoryAttempt,
            window?{window,verifyDepth:()=>verifySealedExitDepthWithinWindow(order,request,now,window,
              signal=>get(material,depthPath,"?depth=100",undefined,undefined,undefined,signal))}:undefined,
          );
          if (!reservation.reservationPrepared || !reservation.reservationId) {
            throw new Error(reservation.reason);
          }
          // Marker PREPARED -> UNKNOWN must COMMIT before a one-use signed POST;
          // all transport failures require exchange GET recovery, never retry.
          const outcome = await dispatchReviewedProtectiveExitOnce({
            ownerId: input.userId, accountId: input.accountId,
            reservationId: reservation.reservationId, material, order, lease,
            ...(initialFeeRead?{initialFeeRead}:{}),
            ...(advisoryAttempt?{advisoryAttempt}:{}),
            economicEvidence:session.executor.captureEconomicProtectiveEvidence(String(order.client_order_id)),
            ...(directSource?{directHeldSource:directSource}:{}),
          });
          if(outcome.state!=='RECONCILED')diagnosticReason=outcome.reason;
          if(outcome.diagnosticStage)reportProtectiveDiagnostic("final_fence",outcome.diagnosticStage,outcome.diagnosticFault);
          if(outcome.postReadDiagnosticStage)reportProtectiveDiagnostic("post_read",outcome.postReadDiagnosticStage);
          // Preserve a known local no-send as a temporary reconciliation hold,
          // never as entry authority. Unproven integrity remains sticky.
          await reconcileOwnedProtectiveExitOutcome({
            outcome,ownerId:input.userId,accountId:input.accountId,reservationId:reservation.reservationId,
            technicalRelease,state,reconcile:()=>session.executor.reconcile(),
            reportStickyEntryHold:()=>{protectiveExitFailureLatched=true;},
          });
        } catch (error) {
          diagnosticReason=error instanceof Error?error.message:undefined;
          // Keep a recoverable same-session hold separate from operator STOP
          // or integrity failures. Only the later scoped signed flat pass can clear it.
          technicalRelease.beginReconciliation();
          if(error instanceof ProtectivePreparationInterrupted||error instanceof FreshHeldExitNoLongerQualifies){
            // No exit order or reservation was created; next reconciliation
            // owns the hold and may not reopen over a conflict.
            protectiveExitPending=true;
          }else if(error instanceof ProtectiveExitBookMoved||error instanceof ProtectiveExitOutcomeReadPending||error instanceof ExactPreparedExitPending)
            protectiveExitPending=true;
          else {
            if(state.entriesAuthorized===true)protectiveExitFailureLatched=true;
            state.entriesAuthorized = false;
          }
          throw error;
        } finally {
          // Cleanup owns only early read-only speculation. It is deliberately
          // not passed to the committed financial intent, marker, or custody
          // reconciliation. STOP/KILL can scope their abort only before COMMIT.
          control.abort();
          // Read-only scope. No financial reservation, marker, COMMIT, or
          // signed reconciliation is ever canceled by aborting this scope.
          reserveWindow?.abandonReads(new Error("protective_reserve_read_cleanup"));
          if(protectivePreparationControl===control){protectivePreparationControl=null;protectivePreparationScope=null;}
          await Promise.allSettled([drainProtectiveAdvisoryPublicRead(advisoryPublicRead),drainIndependentProtectiveInitialFee(initialFeeRead)]);
          // After the send/reconciliation path and speculative-read cleanup:
          // never delay a protective order or change its result for telemetry.
          if(directSource?.strategyId===WARREN_BOT&&diagnosticIntentId)
            await recordWarrenExitRefusal(db,{ownerId:input.userId,accountId:input.accountId,intentId:diagnosticIntentId},diagnosticReason);
        }
      },
      // Only the backend-held, authenticated vault signer can read UNKNOWN
      // protective-exit history. Browser routes never receive this callback
      // or the signer. No order submission is possible from this function.
      recoverProtectiveExits: async () => {
        const recovery=await reconcileOwnedProtectiveExits({
          ownerId:input.userId,accountId:input.accountId,material,
        },db);
        if(!recovery.ok){
          if(recovery.diagnosticStage)reportProtectiveDiagnostic("restart",recovery.diagnosticStage);
          technicalRelease.beginReconciliation();
          // During this exact recovery episode a temporary signed-history
          // failure retains the UNKNOWN and blocks the entire tick.
          if(!protectiveExitPending||recovery.reason!=="authenticated_restart_history_unproven"){
            if(state.entriesAuthorized===true)protectiveExitFailureLatched=true;
            state.entriesAuthorized=false;
          }
          const recoveryLiveness=protectiveRecoveryLivenessStage({
            enabled:process.env.STRATA_PROTECTIVE_EXIT_RECOVERY_DIAGNOSTIC_ENABLED==="true",
            sameFencedSession:!state.accountKill&&!state.globalKill&&
              state.presentedToken===claimed.fencingToken,
            recovery,
          });
          if(recoveryLiveness)reportProtectiveDiagnostic("restart",recoveryLiveness);
          // Leave the tick blocked before ordinary reconciliation or any order.
          throw new Error(recovery.reason);
        }
      },
      readSnapshot: async () => {
        const snapshotTiming=createOwnedSnapshotTiming();let snapshotCompleted=false;
        try {
        const abort=heldReadAbort;
        const checkRead=()=>{
          heldOpening?.signal.throwIfAborted();
          abort?.throwIfAborted();
          if(abort&&(state.accountKill||state.globalKill))throw Error("held_recovery_read_killed");
        };
        checkRead();
        // Fail closed throughout each snapshot; eligibility is restored only
        // after reconciliation plus a genuine fresh exact-SHA release check.
        technicalRelease.beginReconciliation();
        // A protective reservation may become PREPARED/UNKNOWN while this
        // worker is already scheduled. Gate EVERY subsequent snapshot, not
        // just START, so another entry cannot race an unresolved exit.
        // Dispatch has already committed its one-use claim. During ONLY its
        // locked final account proof, that exact DISPATCHED ENTRY is expected,
        // not a different uncertain order. UNKNOWN and protective exits never
        // receive this exemption; ordinary snapshots still count everything.
        const currentEntry=finalLedger?.currentFinalSnapshotEntry()??null;
        const proofTx=finalLedger?.currentTransaction()??null;
        const snapshotDb: { query(sql:string,params?:unknown[]):Promise<{rows:Record<string,unknown>[]}> } = {
          query:(sql,params)=>proofTx?proofTx.query(sql,params):db.query(sql,params),
        };
        snapshotTiming.mark("unresolved_intents");
        const unresolvedNow=await readUnresolvedIntentMode(
          (sql,params)=>snapshotDb.query(sql,params),input.accountId,currentEntry,
        );
        if(!unresolvedNow.ok){
          state.entriesAuthorized=false;
          throw new Error("unresolved_intent_count_unverified");
        }
        // Normal acknowledged dispatch is durably UNKNOWN until signed GET
        // reconciliation. Keep this transient gate closed, without poisoning
        // the sticky STOP/fence/failure latch for the rest of the session.
        if(unresolvedNow.mode==="recovery"){
          technicalRelease.beginReconciliation();
          // Final authority refresh must never override a different unresolved
          // intent or protective reservation observed at this wire boundary.
          if(currentEntry)throw new Error("production_other_uncertain_order");
        }
        checkRead();
        snapshotTiming.mark("heartbeat");
        const beat = await (proofTx ? heartbeatLeaseInTransaction : heartbeatLease)(snapshotDb, {
          executionAccountId: input.accountId, ownerUserId: input.userId, holderId,
          fencingToken: state.fencingToken, fingerprint, now: new Date(now()).toISOString(),
        });
        checkRead();
        if (!beat.ok || (held && beat.armRequested)) {
          state.presentedToken = -1;
          state.entriesAuthorized = false;
          throw new Error(beat.ok?"stale_worker_fence":beat.reason);
        }
        if (!beat.armRequested) {
          workerLeaseReportedDisarmed=true;
          state.entriesAuthorized = false;
        }
        // If a process died between persisting a cash maintenance hold and
        // requesting STOP, the next heartbeat still disables new entries.
        // Protective reduce-only exit management is left to the worker.
        snapshotTiming.mark("maintenance");
        if (process.env.STRATA_AUTOMATIC_WITHDRAWALS_ENABLED === "true" || process.env.STRATA_OWNER_CASH_TRANSFERS_V1_ENABLED === "true") {
          try {
            const maintenance=await snapshotDb.query(
              "SELECT state FROM private.strata_auto_withdrawal_maintenance WHERE owner_user_id=$1::uuid AND execution_account_id=$2 AND state <> 'completed' LIMIT 1",
              [input.userId,input.accountId],
            );
            if(maintenance.rows.length)state.entriesAuthorized=false;
          }catch{state.entriesAuthorized=false;}
        }
        // Separate bounded diagnostics only; original signed-read clock/proof remain untouched.
        const scopedGet:typeof getScopedKalshiJson=async(creds,path,query,fetchImpl,host,owner,signal)=>{
          checkRead();const result=await get(creds,path,query,fetchImpl,host,owner,abort&&signal?AbortSignal.any([abort,signal]):abort??signal);checkRead();return result;
        };
        snapshotTiming.mark("signed_feeds");
        const feedTiming=createOwnedFeedReadTiming(scopedGet,recordOwnedFeedReadTiming);
        let latest: Awaited<ReturnType<typeof readOwnedKalshiFeeds>>;
        try { latest = await readOwnedKalshiFeeds(material, now(), feedTiming.get, (held||options.boundedHistoryReads===true)&&(apiSource||durableSource)&&!heldRecoveryScope&&!abort&&(!proofTx||currentEntry!==null)?{mode:"bounded_history_reads_v1",signal:heldOpening?.signal}:undefined); }
        finally { feedTiming.finish(); }
        heldOpening?.signal.throwIfAborted();
        if (!latest.ok) throw new Error(latest.reason);
        snapshotTiming.mark("load_requests");
        const requests=await loadRequests(snapshotDb, input.accountId);
        heldOpening?.signal.throwIfAborted();
        snapshotTiming.mark("snapshot_mapping");
        let proven = emptySnapshot(identity, latest, requests);
        const initialFillOrderFailure=!("identity" in proven)&&historyMappingDiagnostic(proven)?.stage==="fill_order";
        const championRetryCurrent=()=>selectedBot===CHAMPION_BOT&&directAllowed&&!!directSource&&
          !!(apiSource||durableSource)&&!holdRunEntries&&!held&&!proofTx&&
          !finalLedger?.currentTransaction()&&!finalLedger?.currentWireScopeToken()&&!heldRecoveryScope&&!abort&&
          state.armRequested===true&&state.entriesAuthorized!==false&&!ownerDisarmRequestedLocally&&
          !workerLeaseReportedDisarmed&&!protectiveExitFailureLatched&&!protectiveExitPending&&
          !state.accountKill&&!state.globalKill&&state.presentedToken===claimed.fencingToken&&
          state.fencingToken===claimed.fencingToken&&deployedGitSha()===startupSha;
        if(initialFillOrderFailure&&!championAckRetryAbort&&championRetryCurrent()){
          const controller=new AbortController();
          championAckRetryAbort=controller;
          try{
            const retry=await retryChampionAcknowledgedSnapshot({initial:latest,identity,requests,now,
              externalSignal:controller.signal,map:emptySnapshot,
              isFillOrderError:r=>historyMappingDiagnostic(r)?.stage==="fill_order",
              authorize:async (gap,signal)=>{
                signal.throwIfAborted();
                if(!championRetryCurrent())return null;
                const ack=await readChampionAcknowledgedSnapshotScope(db,{ownerId:input.userId,accountId:input.accountId,
                  holderId,fencingToken:String(claimed.fencingToken),keyFingerprint:fingerprint,policyHash,...leaseIds},gap,signal);
                return championRetryCurrent()?ack:null;
              },
              read:async signal=>{
                const retryGet:typeof getScopedKalshiJson=async(creds,path,query,fetchImpl,host,owner,inner)=>{
                  const guard=inner?AbortSignal.any([signal,inner]):signal;
                  guard.throwIfAborted();
                  if(!championRetryCurrent())throw Error("champion_ack_retry_scope_changed");
                  const out=await scopedGet(creds,path,query,fetchImpl,host,owner,guard);
                  guard.throwIfAborted();
                  if(!championRetryCurrent())throw Error("champion_ack_retry_scope_changed");
                  return out;
                };
                return readOwnedKalshiFeeds(material,now(),retryGet,{mode:"bounded_history_reads_v1",signal,admission:"per_request_recovery_v1"});
              }});
            if(retry.ok&&championRetryCurrent()){
              proven=retry.snapshot;
              logger.info({event:"champion_acknowledged_history_visibility_recovered",accountId:input.accountId,
                attempts:retry.attempts,ordersSubmitted:0,leaseRearmed:false});
            }else if(!retry.ok&&retry.transportAbandoned){
              // A timed-out GET can still unwind. Do not overlap it with held
              // fallback or let stale lease evidence reopen entries.
              state.entriesAuthorized=false;state.presentedToken=-1;
              throw Error("stale_worker_fence");
            }
          }finally{if(championAckRetryAbort===controller)championAckRetryAbort=null;}
        }
        if (!("identity" in proven)) {
          const error=new Error(proven.reason);
          if(initialFillOrderFailure)
            fillOrderFailures.set(error,held||proofTx?null:latest);
          throw error;
        }
        if(abort&&acknowledgedGap&&!acknowledgedEntryGapResolved(latest,proven,acknowledgedGap.gap,acknowledgedGap.entry))
          throw Error("acknowledged_entry_history_gap_unverified");
        // Authority remains closed here. Only committed ledger reconciliation
        // or the final transactional account proof can reopen it.
        // Refresh out of band after exposure proof, never delay protective reconciliation.
        if(directRounding&&!proofTx)void directRounding.refresh();
        snapshotCompleted=true;
        return proven;
        } finally {snapshotTiming.finish(snapshotCompleted);}
      },
      readMarket: async (market,side,context,purpose)=>{
        const borrowed=finalLedger?.currentTransaction()??undefined;
        const deadline=!borrowed&&purpose==="EXIT"&&(apiSource||durableSource)
          ?protectivePreparationScope??protectivePreparationDeadline():undefined;
        deadline?.check();
        try{
        const evidence=await readOwnedEntryMarket({
        ...(directRounding&&purpose!=="EXIT"&&!heldRecoveryScope?{readDirectRounding:()=>{
          assertPrecisionRelease();
          return directRounding.read(finalLedger?.currentWireScopeToken()??undefined);
        }}:{}),
        market,side,context,purpose:heldRecoveryScope?"EXIT":purpose,now,apiSource:!!apiSource,durableSource:!!durableSource,activeMetadata,metadataScope,finalPublicMetadata:()=>finalPublicMetadata?.consumeFinalMarket(market),finalDurableMetadata:()=>finalPublicMetadata?.consumeDurableFinalMarket(market),
        verifyFee:async(clock,readMetadata,captureMetadata,prepareMetadata,finalMetadata)=>{
              const feeTiming=beginExecutionStage(timingObserver,"fee_verification",timingContext);
              const feeReads=createFeeVerificationTiming();
              try {
              // Normal owned EXITs use the same established read-only fee
              // proof as recovery, never the reviewed/durable ENTRY scope.
              if(heldRecoveryScope||(purpose==="EXIT"&&(apiSource||durableSource))){
                const verifiedAt=await readHeldProtectiveMarketFee({ownerId:input.userId,accountId:input.accountId,
                  market,sourceUrl,policyVersion,formulaVersion,digest},{deadline},borrowed);
                deadline?.check();
                feeVerifiedAt=verifiedAt;feeCheckedAt=clock;
              }else if(apiSource){
                const checked=await verifyReviewedApiFeeSourceStage(input.userId,"ORDER_ENTRY",
                  sourceUrl,market,{db:finalLedger?.currentTransaction()??undefined,probe:(fetchImpl,clock,ticker)=>
                    feeReads.probe(()=>probeCurrentKalshiFeeApi(fetchImpl,clock,ticker,readMetadata,captureMetadata))});
                if(!checked.ok||checked.identity.marketTicker!==market)
                  throw annotateFeeFailure(new Error("api_fee_exact_market_source_unavailable"),
                    {phase:"authorization",reason:"api_fee_order_market_mismatch"},checked);
                feeVerifiedAt=checked.identity.verifiedAtMs;
                feeCheckedAt=clock;
              }else if(alternate){
                const checked=await verifyOwnerFeeSourceStage(input.userId,"ORDER_ENTRY",
                  sourceUrl,market);
                if(!checked.ok || checked.identity.digest!==digest)
                  throw new Error("owner_operator_fee_source_unavailable");
                feeVerifiedAt=checked.identity.verifiedAtMs;
                feeCheckedAt=clock;
              }else if(durableSource){
                const checked=await verifyDurableFeeStage(input.userId,input.accountId,sourceUrl,'ENTRY',market,prepareMetadata,finalLedger?.currentTransaction()??undefined,finalMetadata);
                if(!checked.ok||checked.sourceDigest!==digest||checked.marketTicker!==market)throw Error('durable_fee_market_unavailable');
                feeVerifiedAt=checked.verifiedAtMs;feeCheckedAt=clock;
              }else if(ownerV3Source){
                const checked=await verifyOwnerStandingFee(input.userId,"ORDER_ENTRY",
                  sourceUrl,market);
                if(!checked.ok||checked.identity.sourceAuthorityId!==ownerV3Source||
                   checked.identity.marketTicker!==market||
                   checked.identity.sourceDigest!==digest||
                   checked.identity.sha!==startupSha)
                  throw new Error("owner_standing_current_market_fee_authority_unavailable");
                feeVerifiedAt=checked.identity.verifiedAtMs;
                feeCheckedAt=clock;
              }else if(!options.verifyFee){
                const monetary=await verifyMonetaryFeeContract("ORDER_ENTRY",market);
                if(!monetary.ok||!monetary.monetaryFeeAuthorized||
                   monetary.marketTicker!==market||monetary.sourceDigest!==digest)
                  throw Error("monetary_fee_exact_market_unverified");
                feeVerifiedAt=Date.parse(monetary.verifiedAt??"");
                feeCheckedAt=clock;
              }else if (clock - feeCheckedAt > 10_000) {
                const refreshed = await verifyFee({ digest, policyVersion, sourceUrl, formulaVersion });
                if (!refreshed.valid || refreshed.digest !== digest || !refreshed.verifiedAt)
                  throw new Error("fee_evidence_missing");
                feeVerifiedAt = refreshed.verifiedAt;
                feeCheckedAt = clock;
              }
              feeTiming("completed",{feeVerificationReads:feeReads.snapshot()});
              return feeVerifiedAt;
              }catch(error){feeTiming("rejected",{error,feeVerificationReads:feeReads.snapshot()});throw error;}

        },
        readBook:()=>{
          const signed=()=>get(material,`/trade-api/v2/markets/${encodeURIComponent(market)}/orderbook`,"?depth=100",
            undefined,undefined,undefined,deadline?.signal,undefined,deadline&&"connect" in db?boundedProtectiveMemberBudgetQuery(deadline,db):undefined);
          // Do not detach the quota debit. Its dedicated DB port already
          // refuses unresolved or late COMMIT before any signed venue GET.
          return signed();
        },
        readPublic:path=>deadline?joinAbortableProtectiveRead(deadline.signal,()=>publicKalshiObject(path,deadline.signal)):publicKalshiObject(path),configuredStakeCents:configuredStake,
        policyVersion,sourceUrl,formulaVersion,artifactDigest:digest,policyHash,
      });
        deadline?.check();
        return evidence;
        }catch(error){deadline?.check();throw error;}
      },
      fetchImpl: measuredFetch,
    });
    session.worker.readEntryGateBlockReason=()=>describeOwnedEntryGateBlock({
      state,ownerDisarmRequestedLocally,workerLeaseReportedDisarmed,protectiveExitFailureLatched,protectiveExitPending,
      technicalHold:technicalRelease.diagnosticHold(),
    });
    if (drain) session.worker.runLifecycle = drain.run;
    if(directSource)session.executor.bindIndependentLiveSource(directSource);
    else { session.executor.containLiveEntries(); if(requireIndependentPaperCutover())state.entriesAuthorized=false; }
    if(holdRunEntries)session.executor.containLiveEntries();
    finalLedger=session.executor.ledger;
    // Keep the exact selector and signed receipt on the entry fence used by
    // both the raw HTTP boundary and consumption of the one-use permit.
    if(directRounding)finalLedger.bindDirectPrecisionWire(token=>{
      assertPrecisionRelease();
      directRounding.assertWire(token);
    });
    if(held && transferred && heldOpening){
      session.executor.containLiveEntries();
      session.executor.heldReconcile=(snapshot,revision)=>held.reconcile(session.executor.ledger,snapshot,revision);
      heldOpening.signal.addEventListener("abort", () => session.worker.stop(), { once: true });
      try{
        checkHeldOpening();
        const admission = await held.prove(material, get, heldOpening.signal, heldOpening.mayStart);
        checkHeldOpening();
        await withoutOwnerArmFence(()=>session.worker.startHeldOnly({
          accountId:transferred.accountId,positionId:transferred.parentId,market:transferred.market,
          side:transferred.side,initialQuantityHundredths:transferred.quantityHundredths,
          ...admission,
          assertCurrentLease:held.assertCurrentLease,
          reconcileFlatAndRetire:async()=>{
            await held.retire(await session.exchange.snapshot(identity,now()));
            session.worker.stop();
            heldOpening.unregisterRetired(session.worker);
          },
        }));
        checkHeldOpening();
      }catch(error){
        session.worker.stop();
        return {ok:false,reason:error instanceof Error&&/^[a-z0-9_]+$/.test(error.message)
          ?error.message:"held_bootstrap_unverified"};
      }
      return {ok:true,worker:session.worker,state,
        disarm:action=>{
          protectivePreparationControl?.abort(new ProtectivePreparationInterrupted(action==="KILL"?"kill":"stop"));
          return disarmWorkerLease(db,input.userId,input.accountId,action,new Date(now()).toISOString());
        }};
    }
    session.executor.overlapFinalAccountSnapshot=!!(apiSource||durableSource)&&options.overlapFinalAccountSnapshot===true;
    // Read-only public bytes may be fetched earlier. Consumption still requires the committed intent.
    session.executor.earlyDirectPublicMetadataPrefetch=Boolean(directSource)&&options.earlyDirectPublicMetadataPrefetch===true;
    session.executor.overlapInitialMarketRead=Boolean(directSource)&&!!(apiSource||durableSource)&&options.overlapInitialMarketRead===true;
    const finalMetadataEligible = !directSource || session.executor.overlapFinalAccountSnapshot;
    if((apiSource||durableSource)&&options.finalPublicMetadataPrefetch===true&&finalMetadataEligible){
      finalPublicMetadata=new FinalPublicMetadataPhases(processCommittedPublicMetadata,metadataScope,
        ()=>state.armRequested===true&&state.entriesAuthorized!==false&&!state.accountKill&&!state.globalKill&&state.presentedToken===state.fencingToken,
        ()=>{activeMetadata?.discard();activeMetadata=null;});
      session.executor.finalPublicMetadata=finalPublicMetadata;
    }
    if((apiSource||durableSource)&&options.publicMetadataPrefetch===true){
      const startPublic:NonNullable<typeof session.executor.prefetchCommittedPublicMetadata>=hint=>{
        if(activeMetadata||state.armRequested!==true||state.entriesAuthorized===false||
          state.accountKill||state.globalKill||state.presentedToken!==state.fencingToken)return null;
        const attempt=processCommittedPublicMetadata.start(metadataScope(),hint);
        if(!attempt)return null;
        activeMetadata=attempt;
        return {source:attempt.source,drained:attempt.drained,pause:attempt.pause,discard(reason){
          attempt.discard(reason);
          void attempt.drained.then(()=>{if(activeMetadata===attempt)activeMetadata=null;});
        }};
      };
      if(directSource){
        session.executor.prefetchDirectPublicMetadata=hint=>directSource.ownsCommittedMetadata(hint)?startPublic(hint):null;
      }else session.executor.prefetchCommittedPublicMetadata=startPublic;
    }
    // Same owning session only. A proven fill-before-order gap is recovered by default.
    // Other mapping failures remain opt-in. Process loss never reconstitutes this
    // mode: claimWorkerLease still refuses an already-owned lease. KILL remains
    // a full halt, and no recovery callback can submit an order itself.
    let recoveryAttempted=false;
    session.worker.heldRecoveryActive=()=>heldRecoveryScope!==null;
    session.worker.recoverUnreconciledEntry=async error=>{
      if(recoveryAttempted||
        !(error instanceof Error)||error.message!=="personal_exchange_history_unreconciled")return false;
      const initialGapRead=fillOrderFailures.get(error);
      const gap=initialGapRead?fillOrderGap(initialGapRead):null;
      // A complete signed scan and one orphan order ID are only admission to
      // existing bounded recovery. The durable acknowledgment, exact worker
      // fence, owner and immutable fill evidence must still verify below.
      if(!gap&&process.env.STRATA_UNKNOWN_ENTRY_PROTECTIVE_RECOVERY_ENABLED!=="true")return false;
      // An explicitly configured canary may exercise only its exact account.
      // This optional scope never broadens owner or exact-worker authority.
      const recoveryCanaryAccount=process.env.STRATA_UNKNOWN_ENTRY_PROTECTIVE_RECOVERY_CANARY_ACCOUNT;
      if(recoveryCanaryAccount!==undefined&&recoveryCanaryAccount!==input.accountId)return false;
      recoveryAttempted=true;
      const episodeDeadline=now()+15000;
      // Sticky local entry hold closes before ANY await. Public prefetch cannot
      // reopen this latch. The persistent exact-worker STOP hold follows.
      state.entriesAuthorized=false;
      state.armRequested=false;
      technicalRelease.beginReconciliation();
      activeMetadata?.discard();activeMetadata=null;finalPublicMetadata?.discardAll();
      if(initialGapRead===null)return false;
      const target=await db.query(`SELECT id FROM public.v13_production_intent
        WHERE account_id=$1 AND kind='ENTRY' AND state='UNKNOWN' AND terminal=false
        AND dispatch_at IS NOT NULL AND EXISTS (SELECT 1 FROM public.v13_production_observation o
          WHERE o.account_id=$1 AND o.kind='POST_ATTEMPT' AND o.payload->>'id'=v13_production_intent.id
          AND o.payload->>'outcome'='GET_RECONCILIATION_REQUIRED') ORDER BY created_at,id LIMIT 2`,[input.accountId]);
      if(target.rows.length!==1||typeof target.rows[0].id!=="string")return false;
      const scope:RecoveryHoldScope=Object.freeze({ownerId:input.userId,accountId:input.accountId,
        intentId:target.rows[0].id,holderId,fencingToken:String(claimed.fencingToken),
        keyFingerprint:fingerprint,policyHash,...leaseIds});
      if(!("connect" in db))return false;
      const hold=await holdUnknownEntryRecovery(db as Pool,scope);
      if(!hold.held||hold.uncertain)return false;
      if(initialGapRead&&!gap)return false;
      heldRecoveryScope=scope;
      const fence=createUnknownEntryHeldFence(scope);
      // Every later reconciliation (including protective outcome handling) uses
      // native held-ledger accounting. Presence suppresses afterReconcile and
      // thus technical renewal/entry reopening for the remainder of this session.
      session.executor.heldReconcile=(snapshot,revision)=>session.executor.ledger.reconcileHeld(
        snapshot,revision,{...fence,now,deadlineMs:now()+15000});
      recoveryAbort=new AbortController();
      const recover=createBoundedUnknownEntryReadRunner({now,deadlineMs:episodeDeadline,externalSignal:recoveryAbort.signal,
        retryReadFailure:error=>{
          if(!(error instanceof Error))return !gap;
          const read=fillOrderFailures.get(error);
          return acknowledgedGap
            ? !!read&&acknowledgedEntryGapStillMissing(read,acknowledgedGap.gap,acknowledgedGap.entry)
            : read===undefined;
        },
        authorizeRead:async signal=>{
          signal.throwIfAborted();
          if(state.accountKill||state.globalKill||state.presentedToken!==claimed.fencingToken)
            throw Error("held_recovery_local_fence_changed");
          const rows=await db.query(`SELECT a.id FROM public.v13_production_account a
            JOIN private.kalshi_account_worker_lease w ON w.execution_account_id=a.id AND w.owner_user_id=a.owner_user_id
            JOIN private.kalshi_connection_credentials c ON c.owner_user_id=a.owner_user_id AND c.financial_account_id=a.kalshi_connection_id
            JOIN public.v13_live_money_policy p ON p.id=a.policy_id AND p.execution_account_id=a.id
            JOIN public.live_execution_config g ON g.id='singleton'
            WHERE a.id=$1 AND a.owner_user_id=$2::uuid AND a.kill_switch=false AND a.execution_enabled=true
              AND a.key_fingerprint=$3 AND w.state='owned' AND w.account_kill=false AND w.arm_requested=false
              AND w.holder_id=$4 AND w.fencing_token=$5::bigint AND w.credential_fingerprint=$3
              AND c.key_fingerprint=$3 AND c.revoked_at IS NULL AND c.role='restricted_execution'
              AND c.verified_at IS NOT NULL AND c.verification_reason='credential_verified'
              AND c.provider_connection_id=$6::uuid AND c.vault_secret_id=$7::uuid
              AND p.policy_hash=$8 AND p.state='APPROVED'
              AND g.live_execution_enabled=true AND g.manual_kill_switch=false`,
            [scope.accountId,scope.ownerId,scope.keyFingerprint,scope.holderId,scope.fencingToken,
              scope.providerConnectionId,scope.vaultSecretId,scope.policyHash]);
          signal.throwIfAborted();
          if(rows.rows.length!==1)throw Error("held_recovery_read_scope_changed");
          if(gap&&initialGapRead){
            const entry=await readAcknowledgedEntry(db,scope,gap);
            signal.throwIfAborted();
            if(!entry||!acknowledgedEntryGapStillMissing(initialGapRead,gap,entry)||
              (acknowledgedGap&&canonical(entry)!==canonical(acknowledgedGap.entry)))
              throw Error("acknowledged_entry_history_gap_unverified");
            acknowledgedGap={gap,entry};
          }
        },
        read:async signal=>{
          heldReadAbort=signal;
          try{
            signal.throwIfAborted();
            const {account,earliest}=await session.executor.ledger.readReconcileAccount();
            signal.throwIfAborted();
            const snapshot=await session.exchange.snapshot(identity,earliest?new Date(earliest).getTime():now());
            signal.throwIfAborted();return {snapshot,revision:account.revision};
          }finally{if(heldReadAbort===signal)heldReadAbort=null;}
        },
      });
      const result=await recover();
      if(!result.ok)return false;
      // Never retry ledger failure or an uncertain COMMIT. The held receipt is
      // returned only after native commit and all freshness/fence guards pass.
      await session.executor.ledger.reconcileHeld(result.snapshot.snapshot,result.snapshot.revision,
        {...fence,now,deadlineMs:episodeDeadline,lock:async(tx,account)=>{
          await fence.lock(tx,account);
          if(acknowledgedGap){
            const current=await readAcknowledgedEntry(tx,scope,acknowledgedGap.gap);
            if(!current||canonical(current)!==canonical(acknowledgedGap.entry))
              throw Error("acknowledged_entry_history_gap_unverified");
          }
        }});
      const pending=await readUnresolvedIntentMode((sql,params)=>db.query(sql,params),input.accountId);
      if(!pending.ok||pending.mode!=="entries")return false;
      return true;
    };
    session.executor.afterReconcile=async (snapshot,subtimings,scheduling)=>{
      const sha=deployedGitSha();
      const scoped=/^[a-f0-9]{40}$/.test(sha);
      subtimings?.mark("grant_history");
      // Financial reconciliation already committed. A read-only selector
      // failure closes entries but must not strand verified held exposure.
      // Never fall back to legacy or suppress renewal/commit/fence errors.
      const hasGrant=scoped?await readStandingEntryGrantHistory(technicalRelease,
        ()=>hasContinuousGrantHistory(db,input.userId,sha)):false;
      if(hasGrant===null)return;
      let eligible=false;
      let technicalRenewal: "deferred" | "settled" | undefined;
      if(hasGrant){
        if(!("connect" in db))throw new Error("standing_transactional_database_required");
        subtimings?.mark("technical_lease");
        const renewed=await renewContinuousTechnicalLease({
          ownerId:input.userId,accountId:input.accountId,releaseSha:sha,policyHash,
          observedAtMs:snapshot.observedAtMs,cashMicros:snapshot.cashMicros,
          fencingToken:String(state.fencingToken),authenticated:snapshot.authenticated,
          complete:snapshot.complete,unexplainedCashActivity:snapshot.unexplainedCashActivity,
          providerEvidence:snapshot,
          allowEarlyRotationDeferral:scheduling?.origin==="committed_signal"&&scheduling.allowEarlyTechnicalLeaseReuse===true,
        },{db,now});
        if(renewed.ok){technicalRenewal=renewed.earlyRotationDeferred?"deferred":"settled";subtimings?.mark("continuous_eligibility");eligible=await checkContinuousEligibility(db,input.userId,sha);}
      }else {subtimings?.mark("legacy_protective_release");eligible=(await verifyProtectiveExitStartupRelease(db,input.userId)).ok;}
      subtimings?.mark("flat_entry_evidence");
      const flatDiagnostic={reason:"signed_flat_proof_not_confirmed"};
      const flat=await reconciledFlatEntryEvidence(db,{
        accountId:input.accountId,ownerId:input.userId,snapshot,nowMs:now(),
        reportBlockReason:reason=>{flatDiagnostic.reason=reason;},
        ...(protectiveExitPending?{fence:{holderId,fencingToken:String(claimed.fencingToken),fingerprint}}:{}),
      });
      if(protectiveExitPending&&eligible&&flat&&state.entriesAuthorized===true&&
         state.armRequested===true&&!state.globalKill&&!state.accountKill&&state.presentedToken===claimed.fencingToken)
        protectiveExitPending=false;
      technicalRelease.completeReconciliation(eligible&&flat,
        // Expose a failed account proof instead of masking it as a release issue.
        // Admission is still exactly eligible && flat.
        !flat?flatDiagnostic.reason:"technical_release_not_current");
      return technicalRenewal?{technicalRenewal}:undefined;
    };
    session.executor.authorizeFinalEntry=async tx=>{
      if(protectiveExitPending)throw Error("production_protective_exit_reconciliation_pending");
      const sha=deployedGitSha();
      const standing=/^[a-f0-9]{40}$/.test(sha)
        ?await readEntryStanding(tx,input.userId,input.accountId,sha):null;
      const eligible=standing?.enrolled?standing.allowed
        :(await verifyProtectiveExitStartupRelease(tx,input.userId)).ok;
      technicalRelease.completeReconciliation(eligible);
      if(!eligible)throw new Error("production_entry_release_not_current");
    };
    if(!holdRunEntries&&features.recross&&directSource&&nativeRecrossSelected(startupSha)){
      session.executor.bindNativeTerminalZero(startupSha,policyHash,()=>
        (!runRequired||directRunPinned(startupSha))&&
        features.combined===combinedOwnerRelease()&&(!features.combined||directPrecisionReleaseCurrent(startupSha))&&
        deployedGitSha()===startupSha&&technicalRelease.mayEnter(state.entriesAuthorized,state.accountKill)&&
        state.armRequested===true&&!state.globalKill&&state.presentedToken===state.fencingToken&&!ownerDisarmRequestedLocally&&
        !workerLeaseReportedDisarmed&&!protectiveExitFailureLatched&&!protectiveExitPending&&
        independentLiveRolloutAllowed(directRolloutScope,process.env,publicAdmission));
    }
    const unresolved = await readUnresolvedIntentMode(
      (sql, params) => db.query(sql, params), input.accountId,
    );
    if (!unresolved.ok) {
      state.entriesAuthorized = false;
      state.presentedToken = -1;
      try {
        await releaseFailedStartLease(db, {executionAccountId:input.accountId,ownerUserId:input.userId,
          holderId,fencingToken:claimed.fencingToken,now:new Date(now()).toISOString()});
      } finally {
        session.worker.stop();
      }
      return {ok:false,reason:unresolved.reason};
    }
    const recovery = unresolved.mode === "recovery";
    if (recovery) state.entriesAuthorized = false;
    // Request cancellation applies to admission, not to the recurring worker's
    // async context. Its existing lease/STOP/KILL fences own subsequent ticks.
    const scheduled = await withoutOwnerArmFence(()=>scheduleOwnedAccountWorker(session, unresolved.mode));
    if (!scheduled.workerStarted) {
      state.entriesAuthorized = false;
      state.presentedToken = -1;
      await releaseFailedStartLease(db, {executionAccountId:input.accountId,ownerUserId:input.userId,
          holderId,fencingToken:claimed.fencingToken,now:new Date(now()).toISOString()});
      session.worker.stop();
      return { ok: false, reason: scheduled.reason };
    }
    const incumbentLease = { ownerId: input.userId, accountId: input.accountId, releaseSha: startupSha,
      fencingToken: claimed.fencingToken };
    const stopScheduling = () => {
      state.entriesAuthorized = false;
      session.worker.stop();
    };
    return {
      ok: true,
      worker: session.worker,
      state,
      incumbent: drain ? {
        lease: incumbentLease, gate: drain, stopScheduling,
        async release(mayDrain, transport) {
          try {
            const receipt = await drainIncumbentHeldLease(db as Pool, drain, incumbentLease, mayDrain, stopScheduling);
            if(!mayDrain())return {status:"REFUSED"};
            const evidence = await captureDrainedHeldHistory(receipt, material, transport);
            if(!mayDrain())return {status:"REFUSED"};
            return await transferDrainedHeldLease(db as Pool, receipt, evidence, mayDrain);
          } catch {
            return {status:"REFUSED"};
          }
        },
      } : undefined,
      disarm: (action) => {protectivePreparationControl?.abort(new ProtectivePreparationInterrupted(action==="KILL"?"kill":"stop"));if(action==="STOP")ownerDisarmRequestedLocally=true;championAckRetryAbort?.abort();if(action==="KILL")recoveryAbort?.abort();finalPublicMetadata?.discardAll();return disarmWorkerLease(db, input.userId, input.accountId, action, new Date(now()).toISOString());},
    };
  },(owner,account,action)=>disarmWorkerLease(db,owner,account,action,new Date().toISOString()));
  const {startTransferred,control,reserveRelease}=supervisor;
  const refused = { status: "REFUSED" } as const;
  const loadCoordinatedSigner = async (scope: HeldDrainScope) => {
    const loaded = await loadSigner(db, scope.ownerId, scope.accountId);
    if (!loaded.ok || loaded.row.credential_id !== scope.credentialId ||
        loaded.row.financial_account_id !== scope.financialAccountId ||
        loaded.row.provider_connection_id !== scope.providerConnectionId ||
        loaded.row.vault_secret_id !== scope.vaultSecretId) throw Error("held_coordinated_signer_unavailable");
    const signer = parseSecret(loaded.row.decrypted_secret);
    if (!signer) throw Error("held_coordinated_signer_unavailable");
    return signer;
  };
  const openCoordinatedHeld = async (request: ReleaseRequest, result: Awaited<ReturnType<HeldCoordinator["accept"]>>,
      mayContinue: () => boolean, relinquish: () => void): Promise<CoordinatedAcceptResult> => {
    if (result.status !== "COMMITTED") return result;
    if (!mayContinue()) return { status: "COMMITTED_CANCELLED", observationId: result.observationId };
    // Replace the coordination barrier with the opening barrier in the same turn.
    try {
      relinquish();
      const start = await startTransferred(request, () => coordinated?.take(result.capability));
      return { status: "COMMITTED", observationId: result.observationId, start };
    } catch {
      return { status: "COMMITTED_CANCELLED", observationId: result.observationId };
    }
  };
  return {...control,
    async startTransferredHeld(capability){
      const coordinatedScope = coordinated?.scope(capability);
      const scope = staging && (coordinatedScope ?? heldHandoffScope(db, capability));
      if(!scope)return {ok:false,reason:"held_bootstrap_capability_invalid",workerStarted:false};
      if(!cooperativeHeldReleaseQualified(scope.releaseSha))
        return {ok:false,reason:"held_bootstrap_release_unqualified",workerStarted:false};
      return startTransferred(scope, () => coordinatedScope ? coordinated?.take(capability) : takeHeldHandoff(db,capability));
    },
    releaseHeldIncumbent(input) {
      if(!staging)return Promise.resolve(refused);
      return reserveRelease<Awaited<ReturnType<IncumbentRelease["release"]>>>(input, "drain", refused,
        (mayDrain, _relinquish, incumbent) => incumbent?.lease.releaseSha === input.releaseSha
          ? incumbent.release(mayDrain, staging.transport) : Promise.resolve(refused));
    },
    heldHandoffDestinationId: coordinated?.destinationId,
    async drainCoordinatedHeldIncumbent(authorization) {
      if(!coordinated)return refused;
      try {
        const pinned = coordinated.authorize(authorization);
        return await reserveRelease<Awaited<ReturnType<HeldCoordinator["drain"]>>>(pinned.request, "drain", refused,
          (mayDrain, _relinquish, incumbent) => incumbent
            ? coordinated.drain(pinned, incumbent.gate, incumbent.lease, mayDrain, incumbent.stopScheduling)
            : Promise.resolve(refused));
      } catch { return refused; }
    },
    async acceptCoordinatedHeld(serializedReceipt) {
      if(!coordinated)return refused;
      try {
        const request = coordinated.inspect(serializedReceipt);
        return await reserveRelease<CoordinatedAcceptResult>(request, "accept", refused,
          async (mayTransfer, relinquish) => openCoordinatedHeld(request,
            await coordinated.accept(serializedReceipt, loadCoordinatedSigner, mayTransfer,
              staging?.onTransferAcknowledged, staging?.onBootstrapAcknowledged),
            mayTransfer, relinquish));
      } catch { return refused; }
    },
    async reclaimCoordinatedHeldIncumbent(serializedReceipt, authorization) {
      if (!coordinated) return refused;
      try {
        const pinned = structuredClone(authorization);
        const request = coordinated.inspectReclaim(serializedReceipt, pinned);
        return await reserveRelease<CoordinatedAcceptResult>(request, "reclaim", refused,
          async (mayReclaim, relinquish, incumbent) => incumbent
            ? openCoordinatedHeld(request, await coordinated.reclaim(serializedReceipt, pinned, incumbent.gate,
              loadCoordinatedSigner, mayReclaim), mayReclaim, relinquish)
            : refused);
      } catch { return refused; }
    },
    async recoverCoordinatedHeldTransfer(serializedReceipt, authorization) {
      if (!coordinated) return refused;
      try {
        const pinned = structuredClone(authorization);
        const request = coordinated.inspectTransferRecovery(serializedReceipt, pinned);
        return await reserveRelease<CoordinatedAcceptResult>(request, "accept", refused,
          async (mayRecover, relinquish) => openCoordinatedHeld(request,
            await coordinated.recoverTransfer(serializedReceipt, pinned, loadCoordinatedSigner, mayRecover), mayRecover, relinquish));
      } catch { return refused; }
    },
  };
}

export function productionPersonalSession(): PersonalSessionControl {
  return createOwnedTradingSupervisor(async () => ({ ok: false, reason: "personal_signer_unavailable" }));
}

function dispatchState(ownerUserId: string, fingerprint: string, fencingToken: number): AccountDispatchState {
  return {
    leaseState: "owned",
    armRequested: true,
    accountKill: false,
    globalKill: false,
    entriesAuthorized: true,
    fencingToken,
    presentedToken: fencingToken,
    workerActuallyScheduled: true,
    authenticatedUserId: ownerUserId,
    ownerUserId,
    credentialFingerprint: fingerprint,
    presentedFingerprint: fingerprint,
    uncertainOrderCount: 0,
    duplicateClientOrder: false,
    liveExecutionEnabled: true,
  };
}

async function loadSigner(
  db: { query(text: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }> },
  userId: string,
  accountId: string,
): Promise<{ ok: true; row: Record<string, unknown> } | { ok: false; reason: string }> {
  try {
    const found = await db.query(SIGNER_SQL, [userId, accountId]);
    if (found.rows.length !== 1) return { ok: false, reason: "personal_signer_unavailable" };
    return { ok: true, row: found.rows[0] ?? {} };
  } catch {
    return { ok: false, reason: "personal_signer_unavailable" };
  }
}

function parseSecret(secret: unknown): { keyId: string; privateKey: string } | null {
  if (typeof secret !== "string" || !secret) return null;
  try {
    const parsed = JSON.parse(secret) as Record<string, unknown>;
    const keyId = parsed.api_key_id;
    const privateKey = parsed.private_key;
    if (typeof keyId !== "string" || typeof privateKey !== "string" || !keyId || !privateKey) return null;
    return { keyId, privateKey };
  } catch {
    return null;
  }
}

async function stopOne(
  workers: Map<string, RunningWorker>,
  userId: string,
  accountId: string,
  action: LeaseAction,
): Promise<{ workerStopped: boolean; managingExposure: boolean }> {
  const running = workers.get(accountId);
  if (!running) return { workerStopped: true, managingExposure: false };
  if (running.ownerUserId !== userId) return { workerStopped: false, managingExposure: false };
  if (running.state) {
    running.state.entriesAuthorized = false;
    if (action === "KILL") {
      running.state.accountKill = true;
      running.state.armRequested = false;
      running.state.presentedToken = -1;
    }
  }
  const authority = running.disarm
    ? await running.disarm(action)
    : { entriesBlocked: !running.state, managingExposure: false };
  if (!authority.entriesBlocked) return { workerStopped: false, managingExposure: false };
  // A delayed STOP receipt cannot claim protective management after a newer
  // KILL already halted or unregistered this worker.
  const keepManaging = action === "STOP" && authority.managingExposure &&
    running.state?.accountKill !== true && running.worker.isScheduled() && workers.get(accountId) === running;
  if(keepManaging){
    running.heldAfterStop=true;
    if(running.worker.onTickFinished!==undefined)
      running.worker.onTickFinished=running.transferredHeldOnly?null:running.finalizeWhenFlat??null;
  }else{
    running.heldAfterStop=false;
    if(running.worker.onTickFinished!==undefined)running.worker.onTickFinished=null;
    running.worker.stop();
  }
  if (running.worker.isScheduled() && !keepManaging) return { workerStopped: false, managingExposure: false };
  const registered = workers.get(accountId);
  // Defense in depth: stale cleanup can never erase a different generation,
  // even if a future lifecycle path accidentally bypasses the start barrier.
  if (registered && registered !== running)
    return { workerStopped: false, managingExposure: false };
  if (!keepManaging && registered === running) workers.delete(accountId);
  return { workerStopped: true, managingExposure: keepManaging };
}

async function loadRequests(
  db: { query(text: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }> },
  accountId: string,
): Promise<Request[]> {
  const found = await db.query(
    "SELECT request FROM v13_production_intent WHERE account_id = $1",
    [accountId],
  );
  return found.rows.flatMap((row) => {
    const request = typeof row.request === "string" ? JSON.parse(row.request) as Request : row.request as Request;
    return request && typeof request === "object" ? [request] : [];
  });
}

function leaseIdentity(row: Record<string, unknown>): {
  financialAccountId: string; providerConnectionId: string; vaultSecretId: string;
} | null {
  const financialAccountId = text(row.financial_account_id);
  const providerConnectionId = text(row.provider_connection_id);
  const vaultSecretId = text(row.vault_secret_id);
  if (!financialAccountId || !providerConnectionId || !vaultSecretId) return null;
  return { financialAccountId, providerConnectionId, vaultSecretId };
}

/** A prepared START must atomically validate its cancellation epoch and
 * acquire the worker fence. STOP/KILL before this transaction wins; STOP/KILL
 * after it still uses the existing supervisor/lease fencing path. */
export async function claimWorkerLease(
  db: Parameters<typeof claimWorkerLeaseUnfenced>[0],
  input: Parameters<typeof claimWorkerLeaseUnfenced>[1],
): ReturnType<typeof claimWorkerLeaseUnfenced> {
  const fence=ownerArmFence();
  if(!fence&&flexShadowRequested())return {ok:false,reason:'flex_shadow_start_required'};
  if(!fence)return claimWorkerLeaseUnfenced(db,input);
  if(fence.phase!=='STARTING'||fence.ownerId!==input.ownerUserId||fence.accountId!==input.executionAccountId)
    return {ok:false,reason:'owner_start_scope_changed'};
  if(typeof (db as Partial<ArmDatabase>).connect!=='function')
    return {ok:false,reason:'owner_start_transaction_unavailable'};
  try {
    return await armTransaction(db as ArmDatabase,async tx=>{
      await assertOwnerArmFence(tx,input.ownerUserId);
      const result=await claimWorkerLeaseUnfenced(tx,input);
      if(!result.ok)throw Error(result.reason);
      await recordDirectRunClaim(tx,fence,input.holderId,result.fencingToken);
      if(flexShadowRequested()||fence.flexShadow!==undefined)
        await recordFlexShadowClaim(tx,fence,input.holderId,result.fencingToken);
      return result;
    });
  }catch{return {ok:false,reason:'owner_start_interrupted_or_lease_unavailable'};}
}

async function claimWorkerLeaseUnfenced(
  db: { query(text: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }> },
  input: {
    ownerUserId: string; executionAccountId: string; holderId: string; fingerprint: string;
    financialAccountId: string; providerConnectionId: string; vaultSecretId: string;
    now: string; staleBefore: string;
  },
): Promise<{ ok: true; fencingToken: number } | { ok: false; reason: string }> {
  try {
    const present = await db.query("SELECT to_regclass('private.kalshi_account_worker_lease') AS name");
    if (!present.rows[0]?.name) return { ok: false, reason: "worker_lease_unavailable" };
    const current = await db.query(
      `SELECT state, account_kill FROM private.kalshi_account_worker_lease WHERE execution_account_id = $1`,
      [input.executionAccountId],
    );
    if (current.rows[0]?.state === "killed" || current.rows[0]?.account_kill === true) {
      return { ok: false, reason: "account_kill_switch" };
    }
    if (current.rows.length === 0) {
      await db.query(INSERT_LEASE_SQL, [
        input.executionAccountId, input.ownerUserId, input.financialAccountId, input.providerConnectionId,
        input.holderId, 1, "released", input.now, input.now, false, false, input.fingerprint, input.vaultSecretId,
      ]);
    }
    if (current.rows[0]?.state === "owned") {
      // Never turn on an old worker's arm_requested flag or steal the token
      // because its heartbeat is stale. Owner must explicitly reconcile and
      // fence it using a signed flat-exchange recovery first.
      return {ok:false,reason:"owned_worker_lease_requires_fenced_recovery"};
    } else {
      const armed = await db.query(ARM_LEASE_SQL, [
        input.executionAccountId, input.ownerUserId, input.fingerprint, input.vaultSecretId, input.now,
        input.providerConnectionId, input.financialAccountId,
      ]);
      if (armed.rows.length !== 1) return { ok: false, reason: "worker_lease_unavailable" };
    }
    const acquired = await db.query(ACQUIRE_LEASE_SQL, [
      input.executionAccountId, input.holderId, input.now, input.fingerprint, input.vaultSecretId,
      input.providerConnectionId, input.financialAccountId, input.ownerUserId, input.staleBefore,
    ]);
    if (acquired.rows.length !== 1) return { ok: false, reason: "worker_lease_held" };
    const fencingToken = Number(acquired.rows[0]?.fencing_token);
    if (!Number.isSafeInteger(fencingToken) || fencingToken < 1) return { ok: false, reason: "worker_lease_unavailable" };
    return { ok: true, fencingToken };
  } catch {
    return { ok: false, reason: "worker_lease_unavailable" };
  }
}

export async function heartbeatLease(
  db: { query(text: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }> },
  input: {
    executionAccountId: string; ownerUserId: string; holderId: string;
    fencingToken: number; fingerprint: string; now: string;
  },
): Promise<{ ok: true; armRequested: boolean } | { ok: false; reason: string }> {
  try {
    const beat = await db.query(HEARTBEAT_LEASE_SQL, [
      input.executionAccountId, input.ownerUserId, input.now, input.holderId,
      input.fencingToken, input.fingerprint,
    ]);
    if (beat.rows.length !== 1) return { ok: false, reason: "stale_worker_fence" };
    const lease = await db.query(
      `SELECT arm_requested, account_kill, state FROM private.kalshi_account_worker_lease
       WHERE execution_account_id = $1 AND holder_id = $2 AND fencing_token = $3`,
      [input.executionAccountId, input.holderId, input.fencingToken],
    );
    const row = lease.rows[0];
    if (!row || row.state !== "owned" || row.account_kill === true) return { ok: false, reason: "stale_worker_fence" };
    return { ok: true, armRequested: row.arm_requested === true || row.arm_requested === "t" || row.arm_requested === "true" };
  } catch {
    return { ok: false, reason: "stale_worker_fence" };
  }
}

/** STOP retains position/UNKNOWN management. Missing or malformed DB evidence is
 * never interpreted as a flat account and can NEVER release the worker lease.
 * KILL is deliberately a full halt (not an automatic guaranteed liquidation).
 */
export async function disarmWorkerLease(
  db: { query(text: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }> },
  ownerUserId: string,
  executionAccountId: string,
  action: LeaseAction,
  now: string,
): Promise<{ entriesBlocked: boolean; managingExposure: boolean }> {
  try {
    if (action === "KILL") {
      const killed = await db.query(KILL_LEASE_SQL, [executionAccountId, ownerUserId, now]);
      return { entriesBlocked: killed.rows.length === 1, managingExposure: false };
    }
    // A query-only port cannot guarantee a single transaction/connection.
    // Refuse rather than issue BEGIN through a pool or release from stale reads.
    if (!("connect" in db) || typeof db.connect !== "function")
      return {entriesBlocked:false,managingExposure:false};
    const client=await (db as Pool).connect();
    let discard:Error|undefined;
    try {
      await client.query("BEGIN");
      await client.query("SET TRANSACTION ISOLATION LEVEL READ COMMITTED");
      await client.query("SET LOCAL lock_timeout='750ms'");
      await client.query("SET LOCAL statement_timeout='5000ms'");
      await lockStopAccount(client,ownerUserId,executionAccountId);
      const managingExposure=await readStopExposure(client,executionAccountId);
      const updated=managingExposure
        ? await client.query(HOLD_LEASE_SQL,[executionAccountId,ownerUserId])
        : await releaseWorkerLease(client,ownerUserId,executionAccountId,false,now);
      if(updated.rows.length!==1)throw Error("stop_lease_commit_unverified");
      const committed=await client.query("COMMIT");
      if(committed.command!=="COMMIT")throw Error("stop_lease_commit_unverified");
      return {entriesBlocked:true,managingExposure};
    } catch(error) {
      try {await client.query("ROLLBACK");}catch(rollbackError){discard=rollbackError instanceof Error?rollbackError:new Error("stop_rollback_failed");}
      throw error;
    } finally {client.release(discard);}
  } catch {
    return { entriesBlocked: false, managingExposure: false };
  }
}
async function releaseWorkerLease(
  db: { query(text: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }> },
  ownerUserId: string,
  executionAccountId: string,
  _unused: boolean,
  now: string,
): Promise<{ rows: Array<Record<string, unknown>> }> {
  return db.query(RELEASE_LEASE_SQL, [executionAccountId, ownerUserId, now]);
}

async function publicKalshiObject(path: string,external?:AbortSignal): Promise<unknown> {
  external?.throwIfAborted();
  let response: Response;
  try {
    response = await fetch(`${PERSONAL_MARKET_METADATA_HOST}${path}`, {
      method: "GET", redirect: "error", cache: "no-store",
      headers: { Accept: "application/json" },
      signal: external?AbortSignal.any([external,AbortSignal.timeout(8_000)]):AbortSignal.timeout(8_000),
    });
  } catch {
    throw new Error("production_market_metadata_unavailable");
  }
  if (response.status !== 200 ||
      response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json" ||
      (response.url && response.url !== `${PERSONAL_MARKET_METADATA_HOST}${path}`)) {
    throw new Error("production_market_metadata_unavailable");
  }
  const length = Number(response.headers.get("content-length") ?? "0");
  if (!Number.isSafeInteger(length) || length > 256_000) throw new Error("production_market_metadata_unavailable");
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length < 2 || bytes.length > 256_000) throw new Error("production_market_metadata_unavailable");
  try { return JSON.parse(new TextDecoder().decode(bytes)) as unknown; }
  catch { throw new Error("production_market_metadata_unavailable"); }
}

function number(value: unknown): number | null {
  const parsed = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
  return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : null;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function flag(value: unknown): boolean {
  return value === true || value === "t" || value === "true";
}
