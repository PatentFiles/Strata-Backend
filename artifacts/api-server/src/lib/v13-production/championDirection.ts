/**
 * Champion entry direction candidate. The strategy observation is historical evidence.
 * Only the buy selection changes. No issuer, live receipt loader or transport here.
 * Existing class terms authorize the price and amount only. No legacy policy may
 * acquire a second direction implicitly. Both choices need a new, scoped revision.
 */
import {
  V13_CHAMPION_PARAMETER_HASH,
  V13_CHAMPION_PARAMETER_SET,
  V13_ENTRY_POLICY_VERSION,
} from "@workspace/v13-strategy";
import { type ClassExecutionCeiling, CLASS_IOC_V2, matchesClassPolicy } from "../v13ClassIocTerms";
import { computeV13LiveMoneyPolicyHash, type V13ApprovedLiveMoneyPolicy } from "../v13LiveMoneyRisk";
import { assertChampionSourceReference } from "./sourceReference";
import { digest, requireProof, canonical, type MarketEvidence, type Request } from "./types";
import { validDirectAccountRoundingEvidence } from "../strata/directAccountRoundingEvidence";
import {
  validEntryCashRisk,
  entryCashProof,
  pinnedEntryDepthAvailable,
  samePinnedCashModel,
  type V13EntryCashProof,
} from "../v13EntryCashRisk";
import { assertDirectEntryQuoteEvidence, type DirectEvaluation } from "./directEntrySource";
export const ORIGINAL = "CHAMPION_ORIGINAL_OWNER_V1" as const;
export const REVERSED = "CHAMPION_REVERSED_OWNER_V1" as const;
export type Mode = typeof ORIGINAL | typeof REVERSED;
import { championCashTerms } from "../v13ClassIocTerms";
const cashPreset = "strata-cash-all-in-no-loss-v1";
const fail = "champion_direction_unproven";
const id = (x: unknown) => typeof x === "string" && x.length > 0 && x.length < 256 && x.trim() === x;
const hash = (x: unknown) => typeof x === "string" && /^[0-9a-f]{64}$/.test(x);
const validRevision = (x: number) => Number.isSafeInteger(x) && x >= 1;
const mode = (x: unknown) => x === ORIGINAL || x === REVERSED;
export type OwnerSnapshot = Readonly<{
  ownerId: string;
  accountId: string;
  sessionHash: string;
  auth: "aal2";
  sessionExpires: number;
  currentMode: Mode;
  directionRevision: number;
  stakeCents: number;
  selectionRevision: number;
  stakeRevision: number;
  policyHash: string;
  policyId: string;
  releaseSha: string;
  credentialFingerprint: string;
  controlEpoch: string;
  stoppedState: "STOPPED_ELIGIBLE" | "STOPPED_DISABLED";
  classDecision: string;
  signedFlatAt: number;
  availableMicros: number;
  stopped: boolean;
  released: boolean;
  armed: boolean;
  pendingStarts: number;
  openPositions: number;
  reservedMicros: number;
  unresolved: number;
  reconciled: boolean;
  recoveryRequired: boolean;
}>;
/** This takes a verified server snapshot, never HTTP body fields for scope or clocks. */
export function previewDirection(s: OwnerSnapshot, next: Mode, now: number) {
  requireProof(
    mode(next) &&
      s.auth === "aal2" &&
      id(s.ownerId) &&
      id(s.accountId) &&
      hash(s.sessionHash) &&
      Number.isSafeInteger(now) &&
      now > 0 &&
      Number.isSafeInteger(s.sessionExpires) &&
      s.sessionExpires > now &&
      mode(s.currentMode) &&
      s.currentMode !== next &&
      hash(s.policyHash) &&
      id(s.policyId) &&
      hash(s.credentialFingerprint) &&
      validRevision(s.stakeRevision) &&
      s.stakeRevision < 2147483647 &&
      championCashTerms(s.stakeCents, s.stakeCents, s.stakeCents) &&
      Number.isSafeInteger(s.directionRevision) &&
      s.directionRevision >= 0 &&
      s.directionRevision < 2147483647 &&
      Number.isSafeInteger(s.selectionRevision) &&
      s.selectionRevision >= 0 &&
      /^[a-f0-9]{40}$/.test(s.releaseSha) &&
      /^[1-9][0-9]*$/.test(s.controlEpoch) &&
      hash(s.classDecision) &&
      (s.stoppedState === "STOPPED_ELIGIBLE" || s.stoppedState === "STOPPED_DISABLED") &&
      s.stopped === true &&
      s.released === true &&
      s.armed === false &&
      s.pendingStarts === 0 &&
      s.openPositions === 0 &&
      s.reservedMicros === 0 &&
      s.unresolved === 0 &&
      s.reconciled === true &&
      s.recoveryRequired === false &&
      Number.isSafeInteger(s.signedFlatAt) &&
      s.signedFlatAt <= now &&
      now - s.signedFlatAt <= 5000 &&
      Number.isSafeInteger(s.availableMicros) &&
      s.availableMicros >= s.stakeCents * 10000,
    "direction_change_requires_stopped_owner",
  );
  const mapping = next === ORIGINAL ? "UP → YES, DOWN → NO" : "UP → NO, DOWN → YES";
  const terms = Object.freeze({
    next,
    mapping,
    stakeCents: s.stakeCents,
    allInCents: s.stakeCents,
    capitalCents: s.stakeCents,
    stakeRevision: s.stakeRevision,
    scoutTicks: 5200,
    confirmTicks: 5300,
    parameterHash: V13_CHAMPION_PARAMETER_HASH,
    hold: "HOLD_TO_SETTLEMENT_V1",
    revision: s.directionRevision + 1,
    predecessor: s.policyHash,
    classDecision: s.classDecision,
    selectionRevision: s.selectionRevision,
    selectedOn: s.releaseSha,
  });
  return Object.freeze({
    terms,
    scopeHash: digest({ terms, scope: s }),
    executionAuthority: "NONE" as const,
  });
}
export type DirectionPin = Readonly<{
  mode: Mode;
  accountId: string;
  ownerId: string;
  revision: number;
  stakeCents: number;
  directionRevision: number;
  policyHash: string;
  policyId: string;
  runId: string;
  epoch: string;
  releaseSha: string;
  generation: number;
  holder: string;
  token: string;
  credentialFingerprint: string;
  ownerDecision: string;
}>;
export type LockedView = Readonly<{
  pin: DirectionPin;
  policy: V13ApprovedLiveMoneyPolicy;
  stakeCents: number;
  stakeRevision: number;
  presetId: string;
  holdPolicyHash: string;
  terms: ClassExecutionCeiling;
  active: boolean;
  revoked: boolean;
}>;
/** Both PREPARE and FINAL call this with independently loaded current values. */
export function assertScoped(pin: DirectionPin, view: LockedView) {
  assertDirectionTerms(pin,view,view.policy);
}

// A projected direction can never take the place of the held financial
// policy. Require the exact predecessor and a direction-only projection.
// This validator returns no capability and is not a live dispatch route.
export function assertComparedScope(
  pin: DirectionPin, view: LockedView, financial: Readonly<V13ApprovedLiveMoneyPolicy>,
) {
  const p=view.policy;
  requireProof(pin.mode===REVERSED && financial!==p &&
    financial.championDirectionMode==null && financial.championDirectionRevision==null &&
    hash(financial.policyHash) && financial.policyHash!==pin.policyHash &&
    computeV13LiveMoneyPolicyHash(financial)===financial.policyHash &&
    financial.id===p.supersedesPolicyId && financial.id!==p.id &&
    p.id.startsWith("class-v2-"+pin.releaseSha+"-") &&
    p.version===financial.version+1 && Number.isSafeInteger(p.version) &&
    p.approvedAt instanceof Date && financial.approvedAt instanceof Date &&
    p.approvedAt.getTime()>=financial.approvedAt.getTime() &&
    computeV13LiveMoneyPolicyHash({...financial,id:p.id,version:p.version,
      supersedesPolicyId:financial.id,approvedAt:p.approvedAt,
      championDirectionMode:pin.mode,championDirectionRevision:pin.directionRevision})===pin.policyHash,fail);
  assertDirectionTerms(pin,view,financial);
}
function assertDirectionTerms(
  pin: DirectionPin, view: LockedView, financial: Readonly<V13ApprovedLiveMoneyPolicy>,
) {
  const p = view.policy,
    c = view.terms,
    amount = pin.stakeCents;
  requireProof(
    mode(pin.mode) &&
      view.active === true &&
      view.revoked === false &&
      canonical(pin) === canonical(view.pin) &&
      validRevision(pin.directionRevision) &&
      p.championDirectionRevision === pin.directionRevision &&
      championCashTerms(amount, amount, amount) &&
      p.championDirectionMode === pin.mode &&
      p.policyHash === pin.policyHash &&
      hash(pin.policyHash) &&
      computeV13LiveMoneyPolicyHash(p) === pin.policyHash &&
      view.holdPolicyHash === financial.policyHash &&
      p.entryLimitSource === CLASS_IOC_V2 &&
      matchesClassPolicy(c, financial) &&
      c.approvedCashCents === amount &&
      p.id === pin.policyId &&
      p.maxEntryStakeCents === amount &&
      p.capitalLimitCents === amount &&
      p.maxEntryAllInCents === amount &&
      p.maxOpenPositions === 1 &&
      p.maxDailyLossCents === amount &&
      p.maxTotalLossCents === amount &&
      view.presetId === cashPreset &&
      view.stakeCents === amount &&
      validRevision(pin.revision) &&
      view.stakeRevision === pin.revision &&
      id(pin.accountId) &&
      pin.accountId === c.accountId &&
      id(pin.ownerId) &&
      pin.ownerId === c.ownerId &&
      id(pin.runId) &&
      pin.runId === c.runId &&
      pin.epoch === c.controlEpoch &&
      /^[1-9][0-9]*$/.test(pin.epoch) &&
      pin.releaseSha === c.releaseSha &&
      /^[a-f0-9]{40}$/.test(c.releaseSha) &&
      validRevision(pin.generation) &&
      c.generation === pin.generation &&
      hash(pin.ownerDecision) &&
      c.ownerDecisionDigest === pin.ownerDecision &&
      hash(pin.credentialFingerprint) &&
      id(pin.holder) &&
      id(pin.token),
    fail,
  );
}
export function selectEntry(pin: DirectionPin, s: DirectEvaluation, now: number) {
  assertDirectEntryQuoteEvidence(s, now);
  const t = Date.parse(s.evaluated_at),
    b = s.direct_quote_evidence;
  requireProof(
    mode(pin?.mode) &&
      s.bot_strategy_id === undefined &&
      s.entry_policy_version === V13_ENTRY_POLICY_VERSION &&
      s.strategy_parameter_hash === V13_CHAMPION_PARAMETER_HASH &&
      s.strategy_parameter_set_id === V13_CHAMPION_PARAMETER_SET.id &&
      s.account_id === pin.accountId &&
      s.owner_user_id === pin.ownerId &&
      s.worker_pin?.releaseSha === pin.releaseSha &&
      s.worker_pin?.credentialFingerprint === pin.credentialFingerprint &&
      s.worker_pin?.holderId === pin.holder &&
      s.worker_pin?.fencingToken === pin.token &&
      s.qualifying_trigger === true &&
      s.fresh_cross === true &&
      s.crossing_consumed === true &&
      s.position_was_open === false &&
      s.feed_freshness === "current" &&
      s.price_retry_of === undefined &&
      Number.isSafeInteger(now) &&
      Number.isSafeInteger(t) &&
      Number.isSafeInteger(s.original_oldest_ms) &&
      s.market_close_ms - s.market_open_ms === 900000 &&
      s.market_open_ms <= s.original_oldest_ms &&
      s.original_oldest_ms <= b.started &&
      b.started <= b.headers &&
      b.headers <= b.completed &&
      b.completed <= t &&
      t <= now &&
      now < s.market_close_ms &&
      now - s.original_oldest_ms <= 5000 &&
      [s.btc_provider_age_ms, s.btc_receive_age_ms, s.market_age_ms].every(
        (a, i) => Number.isSafeInteger(a) && a >= 0 && a + now - t <= (i === 2 ? 5000 : 3000),
      ) &&
      Number.isSafeInteger(b.noBid) &&
      Number.isSafeInteger(b.yesBid) &&
      b.noBid > 0 &&
      b.yesBid > 0 &&
      b.noBid + b.yesBid < 10000 &&
      s.up_offer === (10000 - b.noBid) / 10000 &&
      s.down_offer === (10000 - b.yesBid) / 10000 &&
      Math.abs(s.signed_buffer - (s.btc_price - s.target)) < 0.00001,
    fail,
  );
  const observed = assertChampionSourceReference(s);
  requireProof(
    observed.signal === s.signal &&
      observed.direction === s.direction &&
      (s.signal === "SCOUT" || s.signal === "CONFIRM") &&
      (s.direction === "UP" || s.direction === "DOWN"),
    fail,
  );
  const buyYes = (s.direction === "UP") === (pin.mode === ORIGINAL);
  const side = buyYes ? ("YES" as const) : ("NO" as const);
  const selectedTicks = 10000 - (buyYes ? b.noBid : b.yesBid);
  const cap = s.signal === "SCOUT" ? 5200 : 5300;
  requireProof(selectedTicks > 0 && selectedTicks <= cap, "direction_selected_price_above_cap");
  return Object.freeze({
    version: 1 as const,
    mode: pin.mode,
    scope: digest(pin),
    source: digest(s),
    market: s.market_ticker,
    observed: s.direction,
    reference: s.entry_offer,
    side,
    selectedTicks,
    cap,
    signal: s.signal,
    executionDirection: buyYes ? ("UP" as const) : ("DOWN" as const),
  });
}
export type EntryChoice = ReturnType<typeof selectEntry>;
/** Class terms retain the original observation. Selected-side cash and depth are separate. */
export function assertSelectedBook(
  pin: DirectionPin,
  locked: LockedView,
  s: DirectEvaluation,
  selected: EntryChoice,
  book: MarketEvidence,
  now: number,
) {
  assertScoped(pin, locked);
  const a = book.fee.cashRisk?.roundingEvidence;
  requireProof(
    validDirectAccountRoundingEvidence(a) &&
      a.authorityExpiresAtMs === null &&
      a.accountId === pin.accountId &&
      a.releaseSha === pin.releaseSha &&
      a.runId === pin.runId &&
      a.executionCredentialFingerprint === pin.credentialFingerprint &&
      a.scopeGeneration === pin.generation &&
      a.controlEpoch === pin.epoch &&
      a.ownerDecisionDigest === pin.ownerDecision &&
      a.observedAtMs <= now &&
      now < a.expiresAtMs,
    "direction_rounding_evidence_changed",
  );
  requireProof(
    canonical(selectEntry(pin, s, now)) === canonical(selected) &&
      locked.terms.signal === s.signal &&
      locked.terms.observedOffer === s.entry_offer &&
      locked.terms.executionCeilingMicros === selected.cap * 100 &&
      Number.isSafeInteger(book.observedAtMs) &&
      book.observedAtMs >= Date.parse(s.evaluated_at) &&
      book.observedAtMs <= now &&
      now - book.observedAtMs <= locked.policy.maxQuoteAgeMs &&
      Number.isSafeInteger(book.fee.verifiedAtMs) &&
      book.fee.verifiedAtMs <= now &&
      now - book.fee.verifiedAtMs <= locked.policy.maxFeeEvidenceAgeMs &&
      validEntryCashRisk(book.fee) &&
      book.fee.cashRisk.side === selected.side &&
      book.fee.cashRisk.marketTicker === s.market_ticker &&
      book.fee.cashRisk.policyHash === pin.policyHash &&
      book.fee.cashRisk.modelFingerprint === locked.terms.cashModel,
    fail,
  );
}
export function assertDirectionFinal(
  pin: DirectionPin,
  locked: LockedView,
  s: DirectEvaluation,
  choice: EntryChoice,
  prepared: MarketEvidence,
  fresh: MarketEvidence,
  request: Request,
  proof: V13EntryCashProof,
  reserved: string,
  now: number,
) {
  assertSelectedBook(pin, locked, s, choice, fresh, now);
  const n = request.contracts;
  requireProof(
    request.action === "BUY" &&
      request.side === choice.side &&
      request.market === choice.market &&
      request.timeInForce === "IOC" &&
      request.reduceOnly === false &&
      request.postOnly === undefined &&
      request.expirationTimeMs === undefined &&
      typeof n === "number" &&
      Number.isSafeInteger(n) &&
      n >= 1 &&
      n === proof.contracts &&
      request.limitMicros === choice.cap * 100 &&
      request.limitMicros === proof.limitMicros &&
      proof.budgetCents === pin.stakeCents &&
      proof.plannedAllInCents > 0 &&
      proof.plannedAllInCents <= pin.stakeCents &&
      proof.reservedExitFeeCents === 0 &&
      proof.holdPolicyHash === pin.policyHash &&
      String(proof.plannedAllInCents * 10000) === reserved &&
      samePinnedCashModel(prepared.fee, fresh.fee) &&
      canonical(entryCashProof(prepared.fee, n, pin.stakeCents, pin.policyHash)) === canonical(proof) &&
      pinnedEntryDepthAvailable(fresh.bestAskDollars, fresh.asks, n, request.limitMicros),
    "direction_final_changed",
  );
}
// Owner review and recheck are separate. The authenticated route must resolve the owner
// and session, retain this preview on the server, and reload balances and controls under
// the account lock. Neither a digest nor a browser-selected string authorizes a run.
export function stageStoppedChoice(s: OwnerSnapshot, next: Mode, now: number) {
  const preview = previewDirection(s, next, now);
  const { signedFlatAt, ...stable } = s;
  return Object.freeze({
    preview,
    prior: s.currentMode,
    reviewedAt: now,
    signedFlatAt,
    binding: digest({ stable, terms: preview.terms, reviewedAt: now, signedFlatAt }),
    expiresAt: Math.min(s.sessionExpires, now + 60_000),
    executionAuthority: "NONE" as const,
  });
}
export type DirectionReview = ReturnType<typeof stageStoppedChoice>;
export function recheckStoppedChoice(
  saved: DirectionReview,
  locked: OwnerSnapshot,
  reply: Readonly<{ next: Mode; binding: string; acknowledged: boolean }>,
  now: number,
) {
  requireProof(
    saved.executionAuthority === "NONE" &&
      saved.preview.executionAuthority === "NONE" &&
      reply &&
      Object.keys(reply).sort().join(",") === "acknowledged,binding,next" &&
      reply.acknowledged === true &&
      reply.next === saved.preview.terms.next &&
      reply.binding === saved.binding &&
      Number.isSafeInteger(saved.reviewedAt) &&
      saved.reviewedAt <= now &&
      now < saved.expiresAt &&
      saved.expiresAt === Math.min(locked.sessionExpires, saved.reviewedAt + 60_000) &&
      saved.signedFlatAt <= locked.signedFlatAt &&
      saved.prior === locked.currentMode,
    "direction_review_changed",
  );
  const { signedFlatAt, ...stable } = locked;
  const refreshed = previewDirection(locked, reply.next, now);
  requireProof(
    canonical(refreshed.terms) === canonical(saved.preview.terms) &&
      digest({
        stable,
        terms: refreshed.terms,
        reviewedAt: saved.reviewedAt,
        signedFlatAt: saved.signedFlatAt,
      }) === saved.binding,
    "direction_review_stale",
  );
  // A separate issuer must compare-and-swap the prior revision inside the same transaction.
  // A same-stake mode change must never reuse a previous authority, grant, or run.
  return Object.freeze({
    kind: "REVIEW_ONLY" as const,
    executionAuthority: "NONE" as const,
    expectedRevision: locked.directionRevision,
    previousPolicy: locked.policyHash,
    from: locked.currentMode,
    to: reply.next,
    terms: refreshed.terms,
    reviewedBinding: saved.binding,
    latestEvidence: refreshed.scopeHash,
  });
}
