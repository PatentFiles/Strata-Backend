// Private issuer candidate. The host must verify AAL2 independently on every call,
// obtain the server-owned account, and implement Port using the restricted SQL gate.
// No client-supplied policy, build, account, source, fee, cash or role is accepted.
import { controlledRunRules, policyDigest, retainedDiagnostic } from '../../../artifacts/api-server/src/lib/strata/directRoundingReviewEvidence.ts';
import { createHash, randomUUID } from 'node:crypto';
import { computeV13LiveMoneyPolicyHash as policyHash, decodePolicy } from '../../../artifacts/api-server/src/lib/v13MoneyPolicyCodec.ts';

type Policy = Parameters<typeof policyHash>[0] & { executionAccountId:string };
type Row = Record<string,unknown>;
const hold = 'HOLD_TO_SETTLEMENT_V1';
// Only the exact all-in wallet selection is understood by the run gate. Never
// silently change a percentage preset to a different ID after confirmation.
const exactAllIn = 'strata-cash-all-in-no-loss-v1';
const fixed = 'strata-fixed-15-no-loss-cap-v1';
const approval = 'APPROVE_CHAMPION_CEILING_V2_WITH_HOLD';
const feeConsent = 'BIND_SAME_HISTORICAL_FEE_SOURCE_TO_CHAMPION_POLICY_V1';
const change = 'APPROVE_HELD_CHAMPION_CASH_ALL_IN_V1';
const baseline = 'c326a69f596a11e8f8be2620402d39a8d4823920c21cc97c93a114d862699601';
const repoId = 'repository-july-07-2026-c326a69f-v1';
const uploadedId = 'platform-upload-'+baseline;
const reviewedTerms = 'kalshi-july-07-2026-eea4ebde-v1';
const attested = 'I_APPROVE_OWNER_ATTESTED_HISTORICAL_FEE_TERMS_V1';
const sourceKind = 'OWNER_ATTESTED_HISTORICAL_BASELINE';
const version = 'DIRECT_CHAMPION_IOC_V2:SCOUT=520000:CONFIRM=530000:NATIVE_ZERO=1';
const parameters = '314e7b49f5cd9782175dbb88fb7a05bbf80bb4c5e1458d0d48a15348b35f6161';
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const digest=(v:unknown)=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v);
const uuid=(v:unknown)=>typeof v==='string'&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(v);
function check(ok:unknown):asserts ok{if(!ok)throw Error('held_stake_refused')}
function shape(value:unknown, fields:string):asserts value is Row{
 check(value&&typeof value==='object'&&Object.getPrototypeOf(value)===Object.prototype&&
       Object.keys(value).sort().join(',')===fields);
}
function cents(n:unknown):n is number{return typeof n==='number'&&Number.isSafeInteger(n)&&n>=500&&n<=2500000}
function revision(n:unknown):n is number{return typeof n==='number'&&Number.isSafeInteger(n)&&n>0&&n<2147483647}
function readWallet(body:unknown){
 shape(body,'configuredStakeCents,policyConfirmation,presetSelection,revision');
 const {configuredStakeCents:amount,policyConfirmation,presetSelection:s,revision:r}=body;
 shape(s,'capitalBudgetCents,presetId,presetRevision');
 check(policyConfirmation==='I_APPROVE_MY_OWN_STAKE_RISK_POLICY_REVISION'&&revision(r)&&cents(amount)&&
       s.capitalBudgetCents===amount&&s.presetId===exactAllIn&&s.presetRevision===1);
 return Object.freeze({amount,policyConfirmation,revision:r,selectedId:s.presetId,savedId:s.presetId,presetRevision:1,allocationPercent:100});
}
// These types are internal ports, not request schemas. The signed-cash receipt and
// publication must come from the existing reader and issuer, never the request.
export type Session=Readonly<{subject:string;aal:'aal2';sessionDigest:string;expiresMs:number;
 account:string;sha:string;custody:string;issuerDigest:string}>;
// Historical consent and live fee evidence are different authorities. The historical
// row has no issuer capture and no publication-expiry timestamp. The verified gate
// diagnostic still has its own deadline. The host must recompute retainedDigest
// from b.original_bytes and both conflict flags from the current database.
type HistoricalModel=Readonly<{
 id:string;owner:string;account:string;policyHash:string;source:string;release:string;approvedAtMs:number;
 mode:string;confirmation:string;policyVersion:string;formula:string;effectiveDate:string;
 sourceCaptureId:null;genuineSourceVerified:false;bindingVerified:boolean;
 baselineId:string;baselineKind:string;baselineDigest:string;retainedDigest:string;
 baselineDate:string;baselineFormula:string;baselineEnabled:boolean;
 upload:null|Readonly<{id:string;latestId:string;baselineId:string;terms:string;withdrawn:boolean}>;
 monitor:'never_checked'|'unchanged'|'unavailable'|'changed';knownPublicationChange:boolean;
 entryRevoked:boolean;accountCaptureConflict:boolean;platformCaptureConflict:boolean;
}>;
// Source values must be read from both verified credential rows under the
// custody binding. Preserve PostgreSQL epoch text exactly, including micros.
type Route=Readonly<{
 connection:string;provider:string;executionId:string;verificationId:string;
 executionAt:string;verificationAt:string;verification:string;
}>;
function checkRoute(r:Route,execution:string,now:number){
 shape(r,'connection,executionAt,executionId,provider,verification,verificationAt,verificationId');
 check([r.connection,r.provider,r.executionId,r.verificationId].every(uuid)&&
   r.executionId!==r.verificationId&&digest(r.verification)&&r.verification!==execution&&
   [r.executionAt,r.verificationAt].every(t=>typeof t==='string'&&/^[1-9][0-9]{8,10}\.[0-9]{6}$/.test(t)&&
     BigInt(t.replace('.',''))/1000n<=BigInt(now)));
}
export type State=Readonly<{
 now:number;owner:string;account:string;sha:string;issuerDigest:string;custody:string;custodyExpires:number;
 policy:Policy;proofDigest:string;priorChainVerified:boolean;held:{name:string;policyId:string;policyHash:string;ownerId:string;accountId:string};
 stake:{id:string;revision:number;amount:number;capital:number;presetRevision:number};
 accountRevision:string;epoch:string;fence:string;route:Route;credentialBinding:string;executionFingerprint:string;
 killSwitch:boolean;executionEnabled:boolean;accountClear:boolean;released:boolean;armRequested:boolean;
 cashMicros:string;reservedMicros:string;signedCashDigest:string;signedAt:number;flat:boolean;
 evidenceValidUntilMs:number;model:HistoricalModel;
}>;
type Selection=ReturnType<typeof readWallet>;
// Parsed from a SELECT of the account, stake, lease and approved policy after
// all writes. Never construct a successful wallet view from the request.
type WalletView=Readonly<{
 ownerUserId:string;executionAccountId:string;executionAccountExists:boolean;
 configuredStakeCents:number;riskCapitalCents:number;riskPresetId:string;riskPresetRevision:number;
 stakeRevision:number;policyApproved:boolean;policyVersion:number;policyId:string;policyHash:string;
 approvedMaxEntryStakeCents:number;approvedMaxEntryAllInCents:number;
}>;
function verifyReadback(v:WalletView,s:Session,sel:Selection,next:Policy){
 shape(v,'approvedMaxEntryAllInCents,approvedMaxEntryStakeCents,configuredStakeCents,executionAccountExists,executionAccountId,ownerUserId,policyApproved,policyHash,policyId,policyVersion,riskCapitalCents,riskPresetId,riskPresetRevision,stakeRevision');
 check(v.ownerUserId===s.subject&&v.executionAccountId===s.account&&v.executionAccountExists===true&&
   v.configuredStakeCents===sel.amount&&v.riskCapitalCents===sel.amount&&v.riskPresetId===sel.selectedId&&
   v.riskPresetRevision===sel.presetRevision&&v.stakeRevision===sel.revision+1&&
   v.policyApproved===true&&v.policyId===next.id&&v.policyHash===next.policyHash&&v.policyVersion===next.version&&
   v.approvedMaxEntryStakeCents===sel.amount&&v.approvedMaxEntryAllInCents===sel.amount);
 return Object.freeze({...v});
}
export type Transaction=Readonly<{
 // SQL must serialize against cash and policy changes. inspect() must re-derive
 // identity, account, lease, custody, worker, signed cash and publication facts.
 inspect:()=>Promise<State>;
 // The service must return proof::text in PostgreSQL JSONB serialization.
 // Recompute the same proof under lock on record() and check the hash again.
 prepare:(fields:Readonly<Row>)=>Promise<string>;
 // The unmodified JSONB result of the restricted gate. Decode the same
 // snake_case policy row as the production issuer before checking its hash.
 record:(x:Proposal)=>Promise<Readonly<{policy:Row;revision:number;decision:string;
   view:WalletView;modelId:string;retired:boolean;armInvalidated:boolean;commissioningDigest:string;
   amount:number;presetId:string;noActivePriorApprovals:boolean;priorApprovalsRevoked:number;authority:'NONE';now:number}>>;
}>;
// Only the independently authenticated signed-cash reader can refresh this
// evidence. A policy confirmation cannot itself attest a balance or a time.
export type CashRequest=Readonly<{owner:string;account:string;sha:string;nonce:string;
 priorRevision:string;priorDigest:string;requestedAt:number;deadline:number}>;
export type CashReadback=Readonly<{owner:string;account:string;sha:string;nonce:string;
 priorRevision:string;accountRevision:string;signedCashDigest:string;signedAt:number;
 cashMicros:string;reservedMicros:string;flat:boolean}>;
export type Port=Readonly<{
 refresh:(s:Session,request:CashRequest)=>Promise<CashReadback>;
 snapshot:(s:Session)=>Promise<State>;
 // Must COMMIT only on a successful callback. Roll back on any error, and
 // distinguish lost COMMIT responses. A failed challenge is never auto-replayed.
 serializable:<T>(s:Session,cb:(tx:Transaction)=>Promise<T>)=>Promise<T>;
}>;
function verify(s:Session,z:State,sel:Selection){
 const p=z.policy,st=z.stake,m=z.model,h=z.held;
 check(s.aal==='aal2'&&uuid(s.subject)&&s.subject===z.owner&&s.account===z.account&&!!z.account&&
       digest(s.sessionDigest)&&digest(s.issuerDigest)&&s.issuerDigest===z.issuerDigest&&
       /^[a-f0-9]{40}$/.test(s.sha)&&s.sha===z.sha&&uuid(s.custody)&&s.custody===z.custody&&
       Number.isSafeInteger(z.now)&&Math.abs(z.now-Date.now())<5000&&
       [s.expiresMs,z.custodyExpires,z.evidenceValidUntilMs].every(n=>Number.isSafeInteger(n)&&n>Math.max(Date.now(),z.now)));
 checkRoute(z.route,z.executionFingerprint,z.now);
 check(z.priorChainVerified===true&&z.killSwitch===true&&z.executionEnabled===false&&z.released===true&&
       z.armRequested===false&&z.flat===true&&z.accountClear===true&&digest(z.credentialBinding)&&digest(z.executionFingerprint)&&
       [z.accountRevision,z.fence,z.epoch].every(n=>typeof n==='string'&&/^[1-9][0-9]*$/.test(n)));
 check(z.reservedMicros==='0'&&typeof z.cashMicros==='string'&&/^\d+$/.test(z.cashMicros)&&
       BigInt(z.cashMicros)>=BigInt(sel.amount)*10000n&&digest(z.signedCashDigest)&&
       Number.isSafeInteger(z.signedAt)&&z.signedAt<=z.now&&z.signedAt+5000>Math.max(z.now,Date.now()));
 check(st.revision===sel.revision&&st.presetRevision===1&&
       ((st.id===fixed&&st.amount===1500&&st.capital===4500)||
        (st.id===exactAllIn&&cents(st.amount)&&st.capital===st.amount&&st.amount!==sel.amount)));
 check(p.state==='APPROVED'&&p.executionAccountId===s.account&&p.createdBy===s.subject&&p.approvedBy===s.subject&&
       p.championSelectedBy===s.subject&&p.entryLimitSource===version&&p.strategyVersion==='V1.3'&&
       p.strategyParameterSetId==='v13-champion-2-c52-confirm53'&&p.strategyParameterHash===parameters&&
       p.entryPolicyVersion==='v13-first-qualifying-cross-v2'&&p.entryTimeInForce==='IOC'&&
       p.maxOpenPositions===1&&p.requireFullDepth===true&&p.maxEntryStakeCents===st.amount&&
       p.maxEntryAllInCents===st.amount&&p.capitalLimitCents===st.capital&&p.maxDailyLossCents===st.capital&&
       p.maxTotalLossCents===st.capital&&[p.maxQuoteAgeMs,p.maxFeeEvidenceAgeMs].every(n=>Number.isInteger(n)&&n>0&&n<=5000)&&
       revision(p.version)&&p.version>=2&&p.supersedesPolicyId&&p.supersedesPolicyId!==p.id&&
       /^class-v2-[0-9a-f]{40}-[0-9a-f]{64}$/.test(p.id)&&digest(z.proofDigest)&&p.id.endsWith('-'+z.proofDigest)&&
       !!p.championSelectionReviewId&&digest(p.championSelectionEvidenceHash)&&
       p.approvedAt&&p.championSelectedAt&&p.championSelectedAt<=p.approvedAt&&p.approvedAt.getTime()<=z.now&&
       digest(p.policyHash)&&p.policyHash===policyHash(p));
 check(h.name===hold&&h.ownerId===s.subject&&h.accountId===s.account&&h.policyId===p.id&&h.policyHash===p.policyHash);
 check(p.feePolicyVersion==='owner_attested_historical_terms_v1'&&p.feeFormulaVersion==='standard-quadratic-0.07-v1'&&
       m.mode===sourceKind&&m.source===baseline&&m.policyHash===p.policyHash&&
       m.owner===s.subject&&m.account===s.account&&m.bindingVerified===true&&m.entryRevoked===false&&
       m.knownPublicationChange===false&&m.accountCaptureConflict===false&&m.platformCaptureConflict===false&&
       (m.monitor==='never_checked'||m.monitor==='unchanged'||m.monitor==='unavailable')&&
       m.genuineSourceVerified===false&&m.sourceCaptureId===null&&m.confirmation===attested&&
       m.policyVersion===p.feePolicyVersion&&m.formula===p.feeFormulaVersion&&m.effectiveDate==='2026-07-07'&&
       Number.isSafeInteger(m.approvedAtMs)&&m.approvedAtMs>0&&m.approvedAtMs<=z.now&&
       m.baselineEnabled===true&&m.baselineKind===m.mode&&m.baselineDigest===m.source&&
       m.retainedDigest===m.source&&m.baselineDate===m.effectiveDate&&m.baselineFormula===m.formula&&
       /^[a-f0-9]{40}$/.test(m.release)&&uuid(m.id)&&p.feeSourceUrl==='strata-durable-owner-fee://'+m.id);
 const u=m.upload;
 check((m.baselineId===repoId&&u===null)||(m.baselineId===uploadedId&&u&&u.baselineId===m.baselineId&&
       typeof u.id==='string'&&/^[1-9][0-9]*$/.test(u.id)&&u.id===u.latestId&&u.terms===reviewedTerms&&u.withdrawn===false));
}
// This binding represents a retained assumption, not a verified live publication.
function feeFacts(m:HistoricalModel){
 return {baseline:m.baselineId,sourceKind:m.mode,modelConfirmation:m.confirmation,modelApprovedAtMs:m.approvedAtMs,
   effectiveDate:m.effectiveDate,sourceCaptureId:m.sourceCaptureId,genuineSourceVerified:m.genuineSourceVerified,
   retainedDigest:m.retainedDigest,baselineDigest:m.baselineDigest,publicationMonitor:m.monitor,
   knownPublicationChange:m.knownPublicationChange,entryRevoked:m.entryRevoked,accountCaptureConflict:m.accountCaptureConflict,
   platformCaptureConflict:m.platformCaptureConflict,uploadId:m.upload?.id??null,supportedTerms:m.upload?.terms??null,
   publicationWithdrawn:m.upload?.withdrawn??null,marketFeeCheckRequired:true};
}
function sessionScope(s:Session){
 return hash([s.subject,s.aal,s.account,s.sessionDigest,s.expiresMs,s.sha,s.custody,s.issuerDigest]);
}
type PreviewCash=Readonly<{revision:string;signed:string;signedAt:number}>;
function context(s:Session,z:State,sel:Selection,nonce:string,issued:number,expires:number,initial:PreviewCash){
 return hash({change,approval,feeConsent,sel,nonce,issued,expires,owner:s.subject,account:s.account,
  session:s.sessionDigest,expiry:s.expiresMs,sha:z.sha,issuer:z.issuerDigest,custody:z.custody,end:z.custodyExpires,
  policy:z.policy.policyHash,prior:z.proofDigest,model:z.model.id,origin:z.model.release,source:z.model.source,
  history:feeFacts(z.model),cutoff:z.evidenceValidUntilMs,stake:z.stake.amount,preset:z.stake.id,initial,
  fence:z.fence,epoch:z.epoch,credentials:z.credentialBinding,execution:z.executionFingerprint,cash:z.cashMicros,routing:[z.route.connection,z.route.provider,z.route.executionId,z.route.verificationId,z.route.executionAt,z.route.verificationAt,z.route.verification],rules:controlledRunRules,documentation:policyDigest,diagnostic:retainedDiagnostic.receiptDigest});
}
type Proposal=Readonly<{selection:Selection;prior:State;next:Policy;owner:string;account:string;
  approval:string;feeConsent:string;change:string;previewDigest:string;sessionDigest:string;nonce:string;
  decision:string;proofText:string;issued:number;expires:number;commissioningDigest:string}>;
export function heldStakeIssuer(port:Port){
 const pending=new Map<string,{sel:Selection;nonce:string;issued:number;expires:number;initial:PreviewCash;scope:string}>();
 const none={tradingAuthorized:false,releaseAuthorized:false} as const;
 return {
  async preview(s:Session,body:unknown){
   const sel=readWallet(body),z=await port.snapshot(s);verify(s,z,sel);
   for(const [id,p] of pending)if(p.expires<=Date.now())pending.delete(id);
   check(pending.size<128);
   // Allow a person to read the terms. Neither this timer nor the signed
   // preview can authorize a write. Confirmation requires a new signed read.
   const nonce=randomUUID(),issued=z.now,expires=Math.min(issued+120000,z.evidenceValidUntilMs,s.expiresMs,z.custodyExpires);
   const initial=Object.freeze({revision:z.accountRevision,signed:z.signedCashDigest,signedAt:z.signedAt});
   const previewDigest=context(s,z,sel,nonce,issued,expires,initial);
   pending.set(previewDigest,{sel,nonce,issued,expires,initial,scope:sessionScope(s)});
   return Object.freeze({...none,previewDigest,expires,previous:z.stake.amount,...sel,allInCents:sel.amount,
    includesFees:true,capitalCents:sel.amount,hold,scoutCents:52,confirmCents:53,lossHistoryCutoff:false,
    maxOpenPositions:1,feeSource:z.model.source,feeMode:z.model.mode,feeFormula:z.policy.feeFormulaVersion,
    historicalSourceAuthenticityVerified:false,publicationKnownCurrent:false,publicationMonitor:z.model.monitor,
    marketFeeCheckRequired:true,confirmation:approval,modelConsent:feeConsent,stakeConsent:change});
  },
  async confirm(s:Session,body:unknown){
   shape(body,'confirmation,modelConsent,previewDigest,stakeConsent');
   const d=body.previewDigest;
   check(typeof d==='string'&&digest(d)&&body.confirmation===approval&&body.modelConsent===feeConsent&&body.stakeConsent===change);
   const offer=pending.get(d);check(offer&&offer.expires>Date.now());
   pending.delete(d);
   const {sel,nonce,issued,initial}=offer,requestedAt=Date.now();
   check(offer.scope===sessionScope(s)&&s.aal==='aal2'&&requestedAt>=issued&&requestedAt<offer.expires);
   const read=Object.freeze({...await port.refresh(s,Object.freeze({owner:s.subject,account:s.account,sha:s.sha,nonce,
     priorRevision:initial.revision,priorDigest:initial.signed,requestedAt,deadline:offer.expires}))});
   check(read.owner===s.subject&&read.account===s.account&&read.sha===s.sha&&read.nonce===nonce&&
      read.priorRevision===initial.revision&&read.flat===true&&read.reservedMicros==='0'&&
      Number.isSafeInteger(read.signedAt)&&read.signedAt>=requestedAt&&read.signedAt>initial.signedAt&&
      digest(read.signedCashDigest)&&read.signedCashDigest!==initial.signed&&
      (read.accountRevision===initial.revision||read.accountRevision===String(BigInt(initial.revision)+1n)));
   const expires=Math.min(offer.expires,read.signedAt+5000);
   check(Date.now()<expires);
   return port.serializable(s,async tx=>{
    const z=await tx.inspect();
    verify(s,z,sel);
    check(z.now>=requestedAt&&z.now<expires&&context(s,z,sel,nonce,issued,offer.expires,initial)===d&&
      z.accountRevision===read.accountRevision&&z.signedCashDigest===read.signedCashDigest&&
      z.signedAt===read.signedAt&&z.cashMicros===read.cashMicros&&z.reservedMicros===read.reservedMicros);
    const p=z.policy,amount=sel.amount;
    const bound={
      account:s.account,owner:s.subject,version,previous:p.id,hash:p.policyHash,sha:s.sha,
      rules:controlledRunRules,documentation:policyDigest,diagnostic:retainedDiagnostic.receiptDigest,...z.route,
      confirmedAfterMs:requestedAt,signedAtMs:z.signedAt,cashMicros:z.cashMicros,accountRevision:z.accountRevision,
      previousCashDigest:initial.signed,previousDecision:z.proofDigest,custody:s.custody,source:s.issuerDigest,nonce,aal:'aal2',action:'approve',
      confirmation:approval,modelConsent:feeConsent,stakeConsent:change,policyConfirmation:sel.policyConfirmation,previewDigest:d,sessionDigest:s.sessionDigest,
      issued:new Date(issued).toISOString(),entryCents:amount,capitalCents:amount,presetId:sel.savedId,presetRevision:sel.presetRevision,
      stakeRevision:sel.revision+1,selectedPresetId:sel.selectedId,allInCents:amount,allocationPercent:100,
      previousModel:z.model.id,successorModel:nonce,modelOrigin:z.model.release,feeDigest:baseline,
      feeVersion:p.feePolicyVersion,formula:p.feeFormulaVersion,feeMs:p.maxFeeEvidenceAgeMs,
      previousFeeMs:p.maxFeeEvidenceAgeMs,feeConsent:null,quoteMs:p.maxQuoteAgeMs,brtiMs:3000,
      champion:p.strategyParameterSetId,parameters,scoutMicros:520000,confirmMicros:530000,hold,
      observedOffer:'IMMUTABLE_QUALIFICATION',sizing:'WORST_PRICE_ALL_IN',timeInForce:'IOC',
      native:'ONE_DISTINCT_SIGNED_TERMINAL_ZERO_SAME_CLASS',epoch:z.epoch,execution:z.executionFingerprint,
      fencingToken:z.fence,cashDigest:z.signedCashDigest,...feeFacts(z.model)
    };
    const proofText=await tx.prepare(Object.freeze(bound));
    const proof=JSON.parse(proofText);
    check(proof&&typeof proof==='object'&&!Array.isArray(proof)&&Object.keys(proof).length===Object.keys(bound).length&&
          Object.entries(bound).every(([k,v])=>Object.hasOwn(proof,k)&&proof[k]===v)&&
          !Object.hasOwn(proof,'successorConsent')&&!Object.hasOwn(proof,'publicationCapture')&&Date.now()<expires);
    const decision=createHash('sha256').update(proofText).digest('hex');
    const next={...p,id:'class-v2-'+s.sha+'-'+decision,version:p.version+1,supersedesPolicyId:p.id,
     maxEntryStakeCents:amount,maxEntryAllInCents:amount,capitalLimitCents:amount,maxDailyLossCents:amount,
     maxTotalLossCents:amount,feeSourceUrl:'strata-durable-owner-fee://'+nonce,approvedAt:new Date(z.now)};
    next.policyHash=policyHash(next);
    Object.freeze(next);
    const commissioningDigest=hash({accountId:s.account,fingerprint:z.executionFingerprint,fee:baseline,policyId:next.id});
    const v=await tx.record({selection:sel,prior:z,next,owner:s.subject,account:s.account,approval,feeConsent,change,
      previewDigest:d,sessionDigest:s.sessionDigest,nonce,decision,proofText,issued,expires,commissioningDigest});
    shape(v,'amount,armInvalidated,authority,commissioningDigest,decision,modelId,noActivePriorApprovals,now,policy,presetId,priorApprovalsRevoked,retired,revision,view');
    check(v.policy&&Object.hasOwn(v.policy,'policy_hash')&&Object.hasOwn(v.policy,'execution_account_id')&&
       Object.keys(v.policy).every(k=>/^[a-z][a-z0-9_]*$/.test(k)));
    const persisted=decodePolicy(v.policy);
    check(persisted.policyHash===next.policyHash&&policyHash(persisted)===next.policyHash&&
       'executionAccountId' in persisted&&persisted.executionAccountId===s.account&&persisted.id===next.id&&
       v.revision===sel.revision+1&&v.decision===decision&&v.modelId===nonce&&
       v.retired===true&&v.armInvalidated===true&&v.commissioningDigest===commissioningDigest&&
       v.amount===amount&&v.presetId===sel.selectedId&&v.noActivePriorApprovals===true&&
       Number.isSafeInteger(v.priorApprovalsRevoked)&&v.priorApprovalsRevoked>=0&&
       v.authority==='NONE'&&Number.isSafeInteger(v.now)&&v.now>=z.now&&Math.max(Date.now(),v.now)<expires);
    const view=verifyReadback(v.view,s,sel,next);
    return Object.freeze({...none,recorded:true,view,revision:v.revision,policyHash:persisted.policyHash,amount,presetId:v.presetId});
   });
  }
 };
}
