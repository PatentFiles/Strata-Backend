// Offline-only cross-release scope verifier. No issuer, database, route,
// signer, transaction, permission, listener, state change or transport.
// A comparison result, including a positive result, is never authority.
import { canonical, digest, requireProof } from "../../../artifacts/api-server/src/lib/v13-production/types";
import { assertScoped, type LockedView } from "../../../artifacts/api-server/src/lib/v13-production/championDirection";
import { computeV13LiveMoneyPolicyHash } from "../../../artifacts/api-server/src/lib/v13MoneyPolicyCodec";
import type { readConfirmedDirectionInput } from "../../../artifacts/api-server/src/lib/strata/championDirectionIssuerInput";

type Choice = Awaited<ReturnType<typeof readConfirmedDirectionInput>>;
type Check = Readonly<{
  stage: "START" | "PREPARE" | "FINAL";
  selection: Choice;
  sessionDigest: string;
  verificationFingerprint: string;
  issuerSource: string;
  custodyId: string;
  classSource: string;
  classCustodyId: string;
  reviewedTree: string;
  view: LockedView;
  observedAt: number;
  expiresAt: number;
  revoked: boolean;
  stopped: boolean;
  executionAuthority: "NONE";
  environment: "SIMULATION";
}>;
const fault = "direction_scope_not_independently_bound";
const exact = (ok: unknown) => requireProof(ok === true, fault);
const hash = (x: unknown) => typeof x==="string" && /^[0-9a-f]{64}$/.test(x);
const uuid = (x: unknown) => typeof x==="string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(x);

/** Only compare three separately loaded fixture states. This checker cannot
 * perform an operation, validate custody signatures or replace a locked read. */
export function compareSimulatedRun(start:Check, prepare:Check, final:Check, now:number) {
  exact(process.env.STRATA_OFFLINE_ORDERS_DISABLED==="true" && process.env.NODE_ENV==="test");
  exact(Number.isSafeInteger(now) && now>0 && start.stage==="START" &&
    prepare.stage==="PREPARE" && final.stage==="FINAL");
  exact(new Set([start.view,prepare.view,final.view]).size===3 &&
    new Set([start.selection,prepare.selection,final.selection]).size===3 &&
    new Set([start.selection.request,prepare.selection.request,final.selection.request]).size===3);
  const base = start.view.pin;
  const x=start.selection.request;
  const origin = /^class-v2-([0-9a-f]{40})-([0-9a-f]{64})$/.exec(x.policyId);
  exact(origin && origin[2]===x.classDecision && origin[1]!==x.release &&
    x.kind==="STOPPED_CHAMPION_DIRECTION_INPUT_V1" && x.executionAuthority==="NONE" &&
    hash(x.credential) && hash(x.confirmation) && hash(x.reviewId) &&
    hash(x.predecessor) && digest(x)===start.selection.commitment &&
    Number.isSafeInteger(x.stakeRevision) && x.stakeRevision>=2 &&
    Number.isSafeInteger(x.selectionRevision) && x.selectionRevision>=0 &&
    uuid(x.owner) && uuid(start.classCustodyId) && uuid(start.custodyId) &&
    start.custodyId!==start.classCustodyId && hash(start.classSource) && hash(start.issuerSource) &&
    hash(start.verificationFingerprint) && start.verificationFingerprint!==x.credential &&
    hash(start.sessionDigest) && /^[a-f0-9]{40}$/.test(start.reviewedTree));
  exact(base.policyId===x.policyId && base.policyHash!==x.predecessor &&
    base.credentialFingerprint===x.credential && base.mode===x.mode && base.directionRevision===x.directionRevision &&
    base.accountId===x.account && base.ownerId===x.owner && base.epoch===x.epoch &&
    hash(base.ownerDecision) && base.stakeCents===x.allInCents && base.revision===x.stakeRevision && base.releaseSha===x.release &&
    ![x.confirmation,x.reviewId,x.predecessor,x.classDecision,start.selection.commitment].includes(base.ownerDecision));
  let last=0;
  for(const e of [start,prepare,final]){
    exact(e.executionAuthority==="NONE" && e.environment==="SIMULATION" &&
      e.revoked===false && e.stopped===false && Number.isSafeInteger(e.observedAt) &&
      e.observedAt>0 && e.observedAt>=last && e.observedAt<=now &&
      Number.isSafeInteger(e.expiresAt) && e.expiresAt===start.expiresAt && now<e.expiresAt &&
      canonical(e.selection)===canonical(start.selection) && e.reviewedTree===start.reviewedTree &&
      e.sessionDigest===start.sessionDigest && e.issuerSource===start.issuerSource &&
      e.classSource===start.classSource && e.classCustodyId===start.classCustodyId &&
      e.custodyId===start.custodyId && e.verificationFingerprint===start.verificationFingerprint);
    last=e.observedAt;
    assertScoped(base,e.view);
    const policy=e.view.policy;
    exact("executionAccountId" in policy && policy.executionAccountId===x.account && e.view.terms.rulesDigest===start.view.terms.rulesDigest &&
      e.view.terms.cashModel===start.view.terms.cashModel && e.view.terms.signal===start.view.terms.signal &&
      e.view.terms.observedOffer===start.view.terms.observedOffer &&
      e.view.terms.executionCeilingMicros===start.view.terms.executionCeilingMicros &&
      e.view.policy.requireFullDepth===true && e.view.policy.entryTimeInForce==="IOC" &&
      computeV13LiveMoneyPolicyHash({...policy,championDirectionMode:null,championDirectionRevision:null})===x.predecessor);
  }
  return Object.freeze({scopeMatched:true, executionAuthority:"NONE" as const,
    renewalVerified:false, ownerApprovalIssued:false, tradingAuthorized:false, releaseAuthorized:false});
}

