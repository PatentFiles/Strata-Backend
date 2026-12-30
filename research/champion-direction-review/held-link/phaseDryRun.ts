import {compareSimulatedRun} from "./compareSimulatedRun";
// Offline experiment only. Never imported by a server. No signer, submitter, or DB write.
import {decodePolicy} from "../../../artifacts/api-server/src/lib/v13MoneyPolicyCodec";
import type { readConfirmedDirectionInput } from "../../../artifacts/api-server/src/lib/strata/championDirectionIssuerInput";
type Committed=Awaited<ReturnType<typeof readConfirmedDirectionInput>>;
import assert from "node:assert/strict";
import {
  DIRECT_ENTRY_CASH_RISK_VERSION,
  cashRiskModelFingerprint,
  cashRiskFeeFingerprint,
} from "../../../artifacts/api-server/src/lib/v13EntryCashRisk";
import { prepareDirectPrecisionBounds } from "../../../artifacts/api-server/src/lib/directPrecisionCashBounds";
import {
  DIRECT_ROUNDING_EVIDENCE_VERSION,
  type DirectAccountRoundingEvidence,
} from "../../../artifacts/api-server/src/lib/strata/directAccountRoundingEvidence";
import { digest } from "../../../artifacts/api-server/src/lib/v13-production/types";
import type { V13VerifiedFeeEvidence } from "../../../artifacts/api-server/src/lib/v13LiveMoneyEntryPreflight";
import { CLASS_IOC_V2, type ClassExecutionCeiling } from "../../../artifacts/api-server/src/lib/v13ClassIocTerms";
import { preflightV13LiveMoneyEntry } from "../../../artifacts/api-server/src/lib/v13LiveMoneyEntryPreflight";
import { computeV13LiveMoneyPolicyHash, type V13ApprovedLiveMoneyPolicy } from "../../../artifacts/api-server/src/lib/v13LiveMoneyRisk";
import {
  ORIGINAL,
  REVERSED,
  type Mode,
  type DirectionPin,
  type LockedView,
  type OwnerSnapshot,
  previewDirection,
  selectEntry,
  assertSelectedBook,
  assertDirectionFinal,
} from "../../../artifacts/api-server/src/lib/v13-production/championDirection";
import { type DirectEvaluation, assertDirectEntryQuoteEvidence } from "../../../artifacts/api-server/src/lib/v13-production/directEntrySource";
import { controlledRunRules, policyDigest } from "../../../artifacts/api-server/src/lib/strata/directRoundingReviewEvidence";
import { bindClassCeiling } from "../../../artifacts/api-server/src/lib/strata/bindClassCeiling";
import type { MarketEvidence, Request } from "../../../artifacts/api-server/src/lib/v13-production/types";

import { V13_ENTRY_POLICY_VERSION } from '@workspace/v13-strategy';
export async function exerciseReadOnly(
    receipt:Committed, readCurrent:()=>Promise<Committed["request"]>,
    moneyRow: Record<string,unknown>, compared:"direction_origin_and_choice_match_review_only", independent:Readonly<{issuerSource:string;reviewedTree:string;sessionDigest:string;classSource:string;classCustodyId:string;custodyId:string;verificationFingerprint:string}>) {
  assert.equal(process.env.STRATA_OFFLINE_ORDERS_DISABLED,"true");
  assert.equal(compared,"direction_origin_and_choice_match_review_only");
  const x=receipt.request;
  assert.equal(x.executionAuthority,"NONE");
  assert.equal(digest(x),receipt.commitment);
  assert.deepEqual(x,await readCurrent());
  const saved=decodePolicy(moneyRow);
  assert.equal(saved.policyHash,computeV13LiveMoneyPolicyHash(saved));
  assert.equal(saved.policyHash,x.predecessor);
  assert.equal(saved.id,x.policyId);
  assert.equal(saved.approvedBy,x.owner);
  assert.equal(moneyRow.execution_account_id,x.account);
  assert.equal(moneyRow.created_by,x.owner);
  const required=(s: string|null)=>{assert.ok(s);return s};
  const feePolicyVersion=required(saved.feePolicyVersion), feeSourceUrl=required(saved.feeSourceUrl),feeFormulaVersion=required(saved.feeFormulaVersion);
  assert.equal(saved.maxEntryStakeCents,x.allInCents);
  assert.equal(saved.maxEntryAllInCents,x.allInCents);
  assert.equal(saved.capitalLimitCents,x.allInCents);
  const release=x.release,owner=x.owner,run="00000000-1111-4222-b333-444444444444";
  const syntheticDecision=digest({kind:"NON_ISSUABLE_TEST_ONLY",authority:"NONE",binding:receipt.commitment});
const evidence = (): DirectAccountRoundingEvidence => ({
  version: DIRECT_ROUNDING_EVIDENCE_VERSION,
  accountId: x.account,
  subaccount: 1,
  exchangeIndex: 2,
  executionCredentialFingerprint:x.credential,
  verificationCredentialFingerprint: "b".repeat(64),
  documentationPolicyDigest: policyDigest,
  scopeGeneration: 1,
  authorityIssuedAtMs: 1000,
  authorityExpiresAtMs: null,
  runId: run,
  releaseSha: release,
  controlEpoch:x.epoch,
  ownerDecisionDigest:syntheticDecision,
  routingRulesDigest: controlledRunRules,
  observedAtMs: 2000,
  expiresAtMs: 17000,
  balanceResponseDigest: "d".repeat(64),
  keyMetadataDigest: "e".repeat(64),
});
const grid = {
  structure: "deci_cent" as const,
  ranges: [{ start: "0.0000", end: "1.0000", step: "0.0001" }],
};
function fixture(
  price = 0.52,
  side: "YES" | "NO" = "YES",
  contracts = 9,
  policyHash = "a".repeat(64),
): V13VerifiedFeeEvidence {
  const model = {
    version: DIRECT_ENTRY_CASH_RISK_VERSION,
    roundingEvidence: evidence(),
    marketTicker: "KXBTC15M-TEST-000",
    side,
    policyHash,
    artifactDigest: "b".repeat(64),
    feeMetadataDigest: "c".repeat(64),
    seriesDigest: "d".repeat(64),
    gridDigest: digest(grid),
  };
  const b = prepareDirectPrecisionBounds(
    Array.from({ length: 9999 }, (_, i) => i + 1),
    side,
  )!(price)!;
  const cashRisk = {
    ...model,
    gridEvidence: structuredClone(grid),
    modelFingerprint: cashRiskModelFingerprint(model),
    entryCashDebitPerContractMicros: b.cash,
    entryTradeFeePerContractMicros: b.trade,
    exitLossPerContractMicros: b.exit,
  };
  const fee = {
    policyVersion:feePolicyVersion,
    sourceUrl:feeSourceUrl,
    formulaVersion:feeFormulaVersion,
    verifiedAtMs: 2000,
    fingerprint: "",
    contracts,
    limitPrice: price,
    cashRisk,
    reservedEntryFeeCents: Math.ceil((b.trade * contracts) / 10000),
    reservedExitFeeCents: Math.ceil((b.exit * contracts) / 10000),
  };
  fee.fingerprint = cashRiskFeeFingerprint(fee);
  return fee;
}


const tick = 5000,
  preset = "strata-cash-all-in-no-loss-v1",
  market = "KXBTC15M-TEST-000";
const env = {
  NODE_ENV: "production",
  RAILWAY_GIT_COMMIT_SHA: release,
  STRATA_DIRECT_PRECISION_ENABLED: "true",
  STRATA_DIRECT_PRECISION_RELEASE_SHA: release,
  STRATA_DIRECT_OWNER_RUN_SHA: release,
  STRATA_NATIVE_ZERO_RECROSS_ENABLED: "true",
  STRATA_NATIVE_ZERO_RECROSS_SHA: release,
  STRATA_LIVE_BRTI_ENABLED: "true",
  STRATA_LIVE_BRTI_SHA: release,
  STRATA_CF_BRTI_SHADOW_ENABLED: "true",
  STRATA_CF_BRTI_5HZ_SHADOW_ENABLED: "true",
  STRATA_DIRECT_CHAMPION_IOC_V2_SHA: release,
  STRATA_DIRECT_FIRST_READ_BATCH_SHA: release,
};
const proposed = (
  mode: Mode,
  dir: "UP" | "DOWN" = "UP",
  cls: "SCOUT" | "CONFIRM" = "SCOUT",
  offer = 5100,
  opposite = 5000,
  amount = 500,
) => {

  assert.equal(x.mode,mode);
  assert.equal(x.allInCents,amount);
  const account=x.account;
  // A real direction-aware policy would require distinct explicit authority.
  // This derived policy stays in process. It never replaces the approved record.
  const p={...saved,championDirectionMode:mode,championDirectionRevision:x.directionRevision};
  const ph = (p.policyHash = computeV13LiveMoneyPolicyHash(p));
  const pin: DirectionPin = {
    mode,
    ownerId: owner,
    accountId: account,
    runId: run,
    epoch:x.epoch,
    generation: 1,
    policyId: p.id,
    policyHash: ph,
    revision:x.stakeRevision,
    stakeCents: amount,
    directionRevision:x.directionRevision,
    releaseSha: release,
    credentialFingerprint:x.credential,
    ownerDecision:syntheticDecision,
    holder: "fixture-holder",
    token: "17",
  };
  const up = dir === "UP",
    buffer = (cls === "CONFIRM" ? 20 : 10) * (up ? 1 : -1);
  const y = up ? offer : opposite,
    n = up ? opposite : offer;
  const s: DirectEvaluation = {
    account_id: account,
    owner_user_id: owner,
    evaluation_source: "direct_simulation_v1",
    execution_environment: "SIMULATION",
    strategy_parameter_set_id: p.strategyParameterSetId,
    strategy_parameter_hash: p.strategyParameterHash,
    worker_pin: {
      releaseSha: release,
      holderId: pin.holder,
      fencingToken: pin.token,
      credentialFingerprint: pin.credentialFingerprint,
    },
    id: "obs-1",
    market_ticker: market,
    crossing_key: market + ":first",
    entry_policy_version: V13_ENTRY_POLICY_VERSION,
    evaluated_at: new Date(tick).toISOString(),
    original_oldest_ms: tick - 300,
    market_open_ms: 1000,
    market_close_ms: 901000,
    btc_price: 50000 + buffer,
    target: 50000,
    signed_buffer: buffer,
    velocity: up ? 26 : -26,
    previous_side: up ? "DOWN" : "UP",
    up_offer: y / 10000,
    down_offer: n / 10000,
    entry_offer: offer / 10000,
    signal: cls,
    direction: dir,
    qualifying_trigger: true,
    fresh_cross: true,
    crossing_consumed: true,
    position_was_open: false,
    feed_freshness: "current",
    btc_provider_age_ms: 100,
    btc_receive_age_ms: 75,
    market_age_ms: 300,
    direct_quote_evidence: {
      timestampAuthority: "LOCAL_RECEIPT_ONLY",
      started: tick - 50,
      headers: tick - 25,
      completed: tick - 10,
      yesBid: 10000 - n,
      noBid: 10000 - y,
      digest: "d".repeat(64),
      normalizedBookDigest: "f".repeat(64),
    },
  };
  return { s, p, pin };
};

function inspect(mode: Mode, dir: "UP" | "DOWN", cls: "SCOUT" | "CONFIRM", ask = 5000, amount = 500) {
  const { s, p, pin } = proposed(mode, dir, cls, 5100, 5000, amount);
  const start = JSON.stringify(s);
  assertDirectEntryQuoteEvidence(s, tick + 50);
  const choice = selectEntry(pin, s, tick + 50);
  const side = choice.side,
    fee = fixture(ask / 10000, side, Math.max(31, Math.ceil(amount / 10)), pin.policyHash);
  fee.verifiedAtMs = tick + 55;
  const c = bindClassCeiling(p, s.account_id, owner, s, fee.cashRisk, env);
  assert.ok(c, "synthetic class binding");
  const locked: LockedView = {
    pin,
    policy: p,
    terms: c,
    active: true,
    revoked: false,
    stakeCents: amount,
    stakeRevision:x.stakeRevision,
    presetId: preset,
    holdPolicyHash: pin.policyHash,
  };
  const price = (ask / 10000).toFixed(4);
  const book: MarketEvidence = {
    observedAtMs: tick + 55,
    bestAskDollars: price,
    bestBidDollars: "0.4600",
    asks: [{ priceDollars: price, availableContracts: "105.00" }],
    bids: [],
    fee,
  };
  assertSelectedBook(pin, locked, s, choice, book, tick + 80);
  const input = {
    policy: p,
    strategyParameterSetId: s.strategy_parameter_set_id,
    strategyParameterHash: s.strategy_parameter_hash,
    signal: s.signal,
    direction: choice.executionDirection,
    referenceOffer: s.entry_offer,
    bestAskDollars: price,
    askLevels: book.asks,
    quoteAgeMs: 25,
    nowMs: tick + 80,
    feeEvidence: fee,
    availableCashCents: amount,
    capitalRemainingCents: amount,
    openPositions: 0,
    realizedDailyLossCents: 0,
    realizedTotalLossCents: 0,
    configuredStakeCents: amount,
    noLossCap: true,
    requireCashRisk: true,
    holdPolicyHash: pin.policyHash,
    retainQualifiedReference: true,
    sealQualifiedCeiling: true,
    executionCeiling: c,
  };
  const pf = preflightV13LiveMoneyEntry(input);
  assert.ok(pf.ok, pf.ok ? "" : pf.reason);
  assert.ok(pf.cashRisk && pf.selectedFeeEvidence);
  const request: Request = {
    market,
    side,
    action: "BUY",
    contracts: pf.plan.contracts,
    limitMicros: Math.round(pf.plan.limitPrice * 1e6),
    timeInForce: "IOC",
    reduceOnly: false,
    clientOrderId: "v13p-" + run,
  };
  const proof = pf.cashRisk,
    reserved = String(pf.plannedAllInCents * 10000),
    prepared = { ...book, fee: pf.selectedFeeEvidence };
  const final = (
    o: Partial<{
      v: LockedView;
      s: DirectEvaluation;
      choice: typeof choice;
      book: MarketEvidence;
      request: Request;
      reserved: string;
      now: number;
    }> = {},
  ) =>
    assertDirectionFinal(
      pin,
      o.v ?? locked,
      o.s ?? s,
      o.choice ?? choice,
      prepared,
      o.book ?? book,
      o.request ?? request,
      proof,
      o.reserved ?? reserved,
      o.now ?? tick + 2256,
    );
  final();

  return {s,p,pin,c,choice,locked,request,proof,reserved,book,final,input};
}
  let checked=0,denied=0,phaseProofs=0,phaseDenials=0;
  assert.ok(x.mode===ORIGINAL || x.mode===REVERSED);
  for (const dir of ["UP","DOWN"] as const) for(const cls of ["SCOUT","CONFIRM"] as const) {
    const a=inspect(x.mode,dir,cls,5000,x.allInCents);
    assert.equal(a.request.side,(dir==="UP")===(x.mode===ORIGINAL)?"YES":"NO");
    assert.equal(a.c.approvedCashCents,x.allInCents);
    assert.equal(a.c.executionCeilingMicros,cls==="SCOUT"?520000:530000);
    assert.notEqual(a.pin.policyHash,x.predecessor);
    assert.ok(+a.reserved>0 && +a.reserved<=x.allInCents*10000);
    assert.deepEqual(await readCurrent(),x);
    // Independent readbacks for the three SIMULATED phase records.
    const read = async (stage:"START"|"PREPARE"|"FINAL", observedAt:number) => {
      const dbTerms = await readCurrent();
      return { stage, selection:{request:dbTerms,commitment:receipt.commitment},
        ...independent, view:structuredClone(a.locked), observedAt, expiresAt:tick+3000,
        stopped:false, revoked:false, environment:"SIMULATION" as const, executionAuthority:"NONE" as const };
    };
    const start=await read("START",tick), prep=await read("PREPARE",tick+80), end=await read("FINAL",tick+2256);
    const check=(endValue:any=end,prepValue:any=prep,startValue:any=start,at=tick+2256)=>
      compareSimulatedRun(startValue,prepValue,endValue,at);
    assert.deepEqual(check(),{scopeMatched:true,executionAuthority:"NONE",renewalVerified:false,ownerApprovalIssued:false,tradingAuthorized:false,releaseAuthorized:false});
    const mismatch = [
      {environment:"LIVE"},{executionAuthority:"LIVE"},{stage:"START"},{stopped:true},{revoked:true},
      {sessionDigest:"f".repeat(64)}, {issuerSource:"1".repeat(64)}, {reviewedTree:"3".repeat(40)},
      {classSource:"4".repeat(64)}, {classCustodyId:end.custodyId},{custodyId:end.classCustodyId},
      {verificationFingerprint:x.credential}, {observedAt:tick+2257}, {observedAt:tick+79},
      {expiresAt:tick+3001}, {selection:prep.selection},
      {selection:{request:{...x,directionRevision:x.directionRevision+1},commitment:receipt.commitment}},
      {selection:{request:{...x,selectionRevision:x.selectionRevision+1},commitment:receipt.commitment}},
      {selection:{request:{...x,stakeRevision:x.stakeRevision+1},commitment:receipt.commitment}},
      {selection:{request:{...x,allInCents:x.allInCents+1},commitment:receipt.commitment}},
      ...[{generation:18},{holder:"other"},{token:"19"},{runId:"another-run"},{credentialFingerprint:"f".repeat(64)},
        {ownerDecision:x.confirmation},{epoch:"11"},{mode:x.mode===ORIGINAL?REVERSED:ORIGINAL}].map(values=>({view:{...end.view,pin:{...a.pin,...values}}}))
    ];
    for(const m of mismatch)assert.throws(()=>check({...end,...m}));
    assert.throws(()=>check(end,{...prep,revoked:true}));
    assert.throws(()=>check(end,prep,{...start,stopped:true}));
    assert.throws(()=>check(end,prep,start,tick+3000));
    assert.equal(mismatch.length+3,31);
    phaseProofs+=1;
    phaseDenials+=mismatch.length+3;


    a.final();checked++;
    for (const change of [
      {revoked:true},{active:false},{stakeCents:x.allInCents+1},
      {stakeRevision:x.stakeRevision+1},{holdPolicyHash:x.predecessor},
      {pin:{...a.pin,token:"18"}},{pin:{...a.pin,epoch:"999"}},
      {pin:{...a.pin,directionRevision:x.directionRevision+1}},
      {pin:{...a.pin,releaseSha:"8".repeat(40)}},
      {pin:{...a.pin,mode:x.mode===ORIGINAL?REVERSED:ORIGINAL}},
    ] as const) {
      assert.throws(()=>a.final({v:{...a.locked,...change}}));denied++;
    }
    assert.throws(()=>a.final({reserved:"0"}));denied++;
    assert.throws(()=>a.final({now:tick+3001}));denied++;
    assert.throws(()=>a.final({book:{...a.book,asks:[]}}));denied++;
    assert.throws(()=>a.final({request:{...a.request,side:a.request.side==="YES"?"NO":"YES"}}));denied++;
  }
  assert.equal(phaseProofs,4);assert.equal(phaseDenials,124);console.log("PASS three stage continuity 4, refused 124");
  assert.equal(checked,4);assert.equal(denied,56);
  console.log("PASS simulated selection, fee-inclusive preflight and final",x.allInCents,x.mode,checked,"refused",denied);
}
