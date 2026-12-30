// Unmounted, read-only V2 terms preview. No policy or fee model is created.
// A preview is never accepted by the V2 decision, saved-terms or run contracts.
import { createHash, randomUUID } from 'node:crypto';
import { BUILD_PROVENANCE } from '../lib/buildProvenance';
import { digest } from '../lib/v13-production/types';
import { CLASS_IOC_V2, CLASS_SET, CLASS_HASH } from '../lib/v13ClassIocTerms';
import { V13_CHAMPION_PARAMETER_SET, V13_CHAMPION_PARAMETER_HASH, V13_ENTRY_POLICY_VERSION } from '@workspace/v13-strategy';
import { makeCashAllInAllocationPreset } from '../lib/strata/sharedPresets';
import { resolveStrictPresetStake } from '../lib/strata/strictPresetStake';
import { V13_MAX_ENTRY_STAKE_CENTS, V13_MIN_ENTRY_STAKE_CENTS } from '../lib/v13LiveMoneyRisk';
import { approvedFromRow } from '../lib/strata/approvedPolicyRow';
import { computeV13LiveMoneyPolicyHash } from '../lib/v13MoneyPolicyCodec';
import { authenticatedArmSession } from '../lib/strata/supabaseAuth';
import { deployedGitSha } from '../lib/strata/deployedGitSha';
import { controlledRunRules, isAccount, isUser, isDigest, matchesDiagnostic, policyDigest,
  retainedDiagnostic, type Diagnostic } from '../lib/strata/directRoundingReviewEvidence';
import { durableReleaseMatch } from '../lib/strata/durableFeeReleaseBinding';
import { historicalBaselineEnabled, HISTORICAL_BASELINE_ID, HISTORICAL_BASELINE_SHA256, HISTORICAL_FEE_VERSION,
  HISTORICAL_MODEL_CONFIRM, HISTORICAL_SOURCE_KIND } from '../lib/strata/historicalOwnerFeeBaseline';
type Data=Record<string,unknown>;
type ReadOnlySnapshot={query(sql:string,args:unknown[]): Promise<{rows:Data[]}>};
type Trust=Readonly<{custody:string; revision:string; tree:string; backendDigest:string;
  issuerDigest:string; authIssuer:string}>;
const reject=():never=>{throw Error('held_terms_unverified')};
const date=(t:unknown)=>t instanceof Date?t.getTime():NaN;
const sha=(s:string|Buffer)=>createHash('sha256').update(s).digest('hex');
const variant='DIRECT_CHAMPION_FLEX_ALL_IN_V1';
const hold='HOLD_TO_SETTLEMENT_V1';
const legacyContract='PREVIEW_ONLY_HELD_CHAMPION_V3';
const cashContract='PREVIEW_ONLY_HELD_CHAMPION_CASH_V4';
const cashPreset=makeCashAllInAllocationPreset(100);
const preset='strata-fixed-15-no-loss-cap-v1';
const key=/^[0-9a-f]{40}$/;
const positive=(n:unknown)=>typeof n==='number'&&Number.isSafeInteger(n)&&n>0;

// Restricted server-side preview only. No advisory lock, write, callable
// security definer or listener. Any future issuance must repeat a complete
// authoritative read under the account-first locks in a distinct transaction.
const inspect=(review:boolean)=>`
 SELECT to_jsonb(p) policy,r.evidence::text proof,r.decision,r.previous_hash,
   r.release_sha origin,r.confirmed_at,s.revision::text revision,
   a.owner_control_epoch::text epoch,w.fencing_token::text fence,a.revision::text account_revision,
   a.cash_micros::text cash,a.evidence_digest cash_digest,a.reconciled_at,
   a.execution_enabled enabled,a.kill_switch killed,
   c.valid_until,c.service_binding binding,c.execution_fingerprint signer,
   c.verification_fingerprint verifier,old.id prior_slot,
   old.service_binding->>'issuerSourceDigest' prior_source,
   e.id exec_id,v.id verify_id,extract(epoch FROM e.verified_at)::text exec_at,
   extract(epoch FROM v.verified_at)::text verify_at,w.financial_account_id financial,
   w.provider_connection_id provider, m.model_id model,m.release_commit_sha model_origin,
   b.original_bytes bytes,latest.capture_id::text capture,latest.captured_at,latest.expires_at,clock_timestamp() observed
 FROM public.v13_production_account a
 JOIN public.strata_configured_stake s ON s.execution_account_id=a.id
 JOIN public.v13_live_money_policy p ON p.execution_account_id=a.id AND p.id=a.policy_id
 JOIN private.strata_class_review_v2 r ON r.policy_id=p.id AND r.owner_id=a.owner_user_id
   AND r.account_id=a.id AND r.policy_hash=p.policy_hash AND r.confirmed_at=p.approved_at
   AND r.predecessor=p.supersedes_policy_id AND r.decision=encode(sha256(convert_to(r.evidence::text,'UTF8')),'hex')
 JOIN private.strata_current_class_v2 live ON live.policy_id=r.policy_id AND live.decision=r.decision
 JOIN private.kalshi_account_worker_lease w ON w.execution_account_id=a.id AND w.owner_user_id=a.owner_user_id
   AND w.financial_account_id=a.kalshi_connection_id AND w.credential_fingerprint=a.key_fingerprint
   AND w.state='released' AND NOT w.arm_requested AND NOT w.account_kill AND w.fencing_token>0
 JOIN private.strata_direct_review_custody_v1 c ON c.account_id=a.id AND c.owner_user_id=a.owner_user_id
   AND c.financial_account_id=w.financial_account_id AND c.provider_connection_id=w.provider_connection_id
   AND c.execution_fingerprint=w.credential_fingerprint AND c.id=$10 AND c.revoked_at IS NULL
   AND isfinite(c.configured_at) AND isfinite(c.valid_until) AND c.configured_at<=clock_timestamp()
   AND c.valid_until>clock_timestamp()
 JOIN private.strata_direct_review_custody_v1 old ON old.id::text=r.evidence->>'custody'
   AND old.account_id=a.id AND old.owner_user_id=a.owner_user_id AND old.id<>c.id
   AND old.execution_fingerprint=c.execution_fingerprint AND old.verification_fingerprint=c.verification_fingerprint
   AND old.financial_account_id=c.financial_account_id AND old.provider_connection_id=c.provider_connection_id
   AND old.configured_at<=r.confirmed_at AND r.confirmed_at<old.valid_until
   AND old.valid_until<=old.revoked_at AND old.revoked_at=c.configured_at
   AND old.service_binding->>'issuerRevision'=r.release_sha
   AND old.service_binding-ARRAY['issuerRevision','issuerSourceDigest']=c.service_binding-ARRAY['issuerRevision','issuerSourceDigest']
 JOIN private.kalshi_connection_credentials e ON e.owner_user_id=a.owner_user_id AND e.role='restricted_execution'
   AND e.financial_account_id=w.financial_account_id AND e.provider_connection_id=w.provider_connection_id
   AND e.key_fingerprint=c.execution_fingerprint AND e.verified_at<=r.confirmed_at
   AND e.revoked_at IS NULL AND e.verification_reason='credential_verified'
 JOIN private.kalshi_connection_credentials v ON v.owner_user_id=a.owner_user_id AND v.role='verification'
   AND v.financial_account_id=e.financial_account_id AND v.provider_connection_id=e.provider_connection_id
   AND v.key_fingerprint=c.verification_fingerprint AND v.verified_at<=r.confirmed_at
   AND v.revoked_at IS NULL AND v.verification_reason='credential_verified'
 JOIN private.strata_durable_owner_fee_model m ON m.owner_user_id=a.owner_user_id AND m.execution_account_id=a.id
   AND m.approved_policy_hash=p.policy_hash AND p.fee_source_url='strata-durable-owner-fee://'||m.model_id::text
   AND m.source_capture_id IS NULL AND NOT m.genuine_source_verified AND m.policy_version=p.fee_policy_version
   AND m.formula_version=p.fee_formula_version AND m.official_source_digest=a.fee_artifact_digest
   AND ${durableReleaseMatch('$3')}
   AND m.source_kind=$4 AND m.confirmation=$5 AND m.approved_at<=clock_timestamp()
 JOIN private.strata_durable_owner_fee_model prior ON prior.model_id::text=r.evidence->>'previousModel'
   AND prior.owner_user_id=a.owner_user_id AND prior.execution_account_id=a.id
   AND prior.approved_policy_hash=r.previous_hash AND prior.release_commit_sha=m.release_commit_sha
   AND prior.model_id<>m.model_id AND prior.approved_at<=r.confirmed_at
   AND prior.source_capture_id IS NULL AND NOT prior.genuine_source_verified
   AND prior.source_kind=m.source_kind AND prior.confirmation=m.confirmation
   AND prior.policy_version=m.policy_version AND prior.formula_version=m.formula_version
   AND prior.effective_date=m.effective_date AND prior.historical_baseline_id=m.historical_baseline_id
   AND prior.official_source_digest=m.official_source_digest
 JOIN private.strata_durable_owner_fee_state retired ON retired.model_id=prior.model_id
   AND retired.entry_revoked
 JOIN private.strata_durable_owner_fee_state ds ON ds.model_id=m.model_id
   AND NOT ds.entry_revoked AND NOT ds.known_publication_change AND ds.monitor_state='unchanged'
 JOIN private.strata_durable_historical_baseline b ON b.baseline_id=m.historical_baseline_id
   AND b.content_sha256=m.official_source_digest AND b.effective_date=m.effective_date
   AND b.effective_date='2026-07-07' AND b.formula_version=m.formula_version
   AND b.source_kind=m.source_kind AND b.baseline_id=$6 AND b.content_sha256=$7
 JOIN LATERAL (
   SELECT x.capture_id,x.captured_at,x.expires_at,x.content_sha256,x.original_bytes,x.canonical_url,
          x.policy_version,x.effective_date,x.byte_length,x.source_kind
   FROM private.strata_railway_official_fee_capture_v5 x
   WHERE x.execution_account_id=a.id ORDER BY x.captured_at DESC,x.capture_id DESC LIMIT 1
 ) latest ON latest.captured_at<=clock_timestamp() AND latest.expires_at>clock_timestamp()
   AND latest.captured_at<=latest.expires_at AND latest.expires_at<=latest.captured_at+interval '55 minutes'
   AND latest.content_sha256=b.content_sha256 AND latest.original_bytes=b.original_bytes
   AND latest.effective_date=b.effective_date AND latest.byte_length=octet_length(latest.original_bytes)
   AND latest.source_kind='railway_canonical_https_direct'
   AND latest.canonical_url='https://kalshi.com/docs/kalshi-fee-schedule.pdf'
   AND latest.policy_version='issuer_pdf_55m_signed_api_recheck_v2'
   AND EXISTS(SELECT FROM private.strata_durable_fee_publication_observation o
     WHERE o.model_id=m.model_id AND o.source_capture_id=latest.capture_id AND o.result='unchanged'
       AND o.source_digest=latest.content_sha256)
 WHERE current_setting('transaction_read_only')='${review?'off':'on'}'
   AND current_setting('transaction_isolation')='${review?'read committed':'serializable'}'
   ${review?`AND session_user='fixture_setup' AND current_user=session_user AND current_database()='postgres'
   AND inet_server_addr() IS NULL AND inet_client_addr() IS NULL AND current_setting('listen_addresses')=''
   AND current_setting('unix_socket_directories') ~ '^/private/tmp/flex611[.][A-Za-z0-9]{8}$'
   AND current_setting('server_version_num')::int/10000=17`:''}
   AND current_setting('session_replication_role')='origin' AND current_setting('row_security')='on'
   AND a.id=$1 AND a.owner_user_id=$2 AND a.subaccount=1 AND a.exchange_index=2
   AND a.blocked_reason IS NULL AND a.reserved_micros=0 AND a.commissioned AND a.cash_precision_verified
   AND a.owner_held_policy=jsonb_build_object('name','HOLD_TO_SETTLEMENT_V1','ownerId',a.owner_user_id,
     'accountId',a.id,'policyId',p.id,'policyHash',p.policy_hash)
   AND a.owner_control_epoch>0 AND s.revision=$8 AND s.risk_preset_id=$9
   AND s.risk_preset_revision=1 AND s.configured_stake_cents=1500 AND s.risk_capital_cents=4500
   AND EXISTS(SELECT FROM private.strata_runtime_auth_user_v1 u WHERE u.id=a.owner_user_id
     AND u.email_confirmed_at IS NOT NULL AND (u.banned_until IS NULL OR u.banned_until<=clock_timestamp()))
   AND (SELECT count(*) FROM private.kalshi_connection_credentials k WHERE k.owner_user_id=a.owner_user_id
    AND k.financial_account_id=w.financial_account_id AND k.revoked_at IS NULL AND k.role IN ('restricted_execution','verification'))=2
   AND NOT EXISTS(SELECT FROM private.strata_owner_arm_attempt x WHERE x.execution_account_id=a.id
     AND x.control_epoch>=a.owner_control_epoch AND x.state IN ('PREPARING','READY','STARTING','STARTED'))
   AND NOT EXISTS(SELECT FROM public.v13_production_position x WHERE x.account_id=a.id
     AND (x.quantity_hundredths IS DISTINCT FROM 0 OR x.basis_micros IS DISTINCT FROM 0))
   AND NOT EXISTS(SELECT FROM public.v13_production_intent x WHERE x.account_id=a.id
     AND (x.state IS NULL OR x.state NOT IN ('TERMINAL','BLOCKED')))
   AND NOT EXISTS(SELECT FROM private.strata_railway_official_fee_capture_v5 x
     WHERE x.execution_account_id=a.id AND x.content_sha256 IS DISTINCT FROM $7)
   AND NOT EXISTS(SELECT FROM private.strata_platform_official_fee_capture_v1 x
     WHERE x.content_sha256 IS DISTINCT FROM $7)
 LIMIT 2`;

declare const __STRATA_HELD_PREVIEW_DISPOSABLE__:boolean;
function diagnosticForTestOnly(trusted?:Diagnostic):Diagnostic {
  if(trusted===undefined)return retainedDiagnostic;
  const e=process.env;
  if(typeof __STRATA_HELD_PREVIEW_DISPOSABLE__==='undefined'||__STRATA_HELD_PREVIEW_DISPOSABLE__!==true||
     e.NODE_ENV!=='test'||e.STRATA_OFFLINE_ORDERS_DISABLED!=='true'||e.LIVE_EXECUTION_ENABLED!=='false'||
     e.V13_PRODUCTION_EXECUTION_ENABLED!=='false'||e.RAILWAY_SERVICE_ID||e.DATABASE_URL||
     e.SUPABASE_URL!=='https://synthetic.invalid')return reject();
  return trusted;
}

// This private reference cannot be reconstructed from a serialized preview.
// Only the disposable proof uses it. Losing the host loses the challenge.
type HeldChallenge=Readonly<{nonce:string;previewDigest:string;issuedAtMs:number;validBeforeMs:number}>;
const initial=new WeakSet<HeldChallenge>();

// Read the exact Wallets setMyStake payload. Account selection comes only from
// the authenticated server context and is checked again against owner in SQL.
// The generic SAVE confirmation cannot seal a held decision or change a policy.
export async function previewHeldWalletStake(snapshot:ReadOnlySnapshot,trust:Trust,owner:string,
  ownedAccountId:string,body:unknown,fixtureDiagnostic?:Diagnostic){
 if(!body||typeof body!=='object'||Object.getPrototypeOf(body)!==Object.prototype||
    Object.keys(body).sort().join(',')!=='configuredStakeCents,policyConfirmation,presetSelection,revision')
   return reject();
 const {configuredStakeCents,policyConfirmation,presetSelection,revision}=body as Data;
 if(policyConfirmation!=='I_APPROVE_MY_OWN_STAKE_RISK_POLICY_REVISION'||
    !presetSelection||typeof presetSelection!=='object'||Object.getPrototypeOf(presetSelection)!==Object.prototype||
    Object.keys(presetSelection).sort().join(',')!=='capitalBudgetCents,presetId,presetRevision')return reject();
 const {capitalBudgetCents,presetId,presetRevision}=presetSelection as Data;
 const result=await evaluate(snapshot,trust,owner,{
   accountId:ownedAccountId,expectedRevision:revision,stakeCents:configuredStakeCents,
   capitalBudgetCents,presetId,presetRevision,
 },fixtureDiagnostic);
 if(fixtureDiagnostic)initial.add(result.preview);
 return result.preview;
}

// Only body is supplied by the client. The host must pin the separate API
// and owner manifests and supply a restricted, read-only, authenticated port.
export async function previewHeldTerms(
  snapshot:ReadOnlySnapshot, trust:Trust, owner:string, body:unknown, fixtureDiagnostic?:Diagnostic,
){
 if(!body||typeof body!=='object'||Object.keys(body).sort().join(',')!=='accountId,expectedRevision,stakeCents')
   return reject();
 const result=await evaluate(snapshot,trust,owner,body,fixtureDiagnostic);
 if(fixtureDiagnostic)initial.add(result.preview);
 return result.preview;
}

// This returns a non-authorizing projection only to the separately compiled
// synthetic PG17 harness. No runtime issuer, HTTP route, or alternate credential.
export async function recheckHeldFixture(snapshot:ReadOnlySnapshot,trust:Trust,owner:string,body:unknown,
  fixtureDiagnostic:Diagnostic,original:HeldChallenge){
 if(!fixtureDiagnostic||!initial.has(original)||Date.now()>=original.validBeforeMs)return reject();
 return evaluate(snapshot,trust,owner,body,fixtureDiagnostic,original);
}

async function evaluate(snapshot:ReadOnlySnapshot,trust:Trust,owner:string,body:unknown,
  fixtureDiagnostic?:Diagnostic,original?:HeldChallenge){
 const diag=diagnosticForTestOnly(fixtureDiagnostic);
 const context=digest({trust,diag}), session=authenticatedArmSession(owner);
 const current=()=>{
   const live=authenticatedArmSession(owner), b=BUILD_PROVENANCE;
   if(!historicalBaselineEnabled()||live.digest!==session.digest||live.expires!==session.expires||digest({trust,diag})!==context||
      !b||b.executionAuthority!=='NONE'||b.provenance!=='git-at-build'||b.dirty!==false||
      !isUser(trust.custody)||!key.test(trust.tree)||!key.test(trust.revision)||
      !isDigest(trust.backendDigest)||!isDigest(trust.issuerDigest)||trust.backendDigest===trust.issuerDigest||
      trust.tree!==b.tree||trust.revision!==b.revision||deployedGitSha()!==b.revision||
      trust.backendDigest!==b.sourceSha256||!/^https:\/\/[a-z0-9.-]+\/auth\/v1$/.test(trust.authIssuer))
     return reject();
 };
 current();
 if(!isUser(owner)||!body||typeof body!=='object'||Object.getPrototypeOf(body)!==Object.prototype)return reject();
 // Only the explicit 100% cash-all-in selection opts in. Never reinterpret
 // a fixed-budget request or its original, independently reviewed digest.
 const fields=Object.keys(body).sort().join(',');
 const adjustable=fields==='accountId,capitalBudgetCents,expectedRevision,presetId,presetRevision,stakeCents';
 if(!adjustable&&fields!=='accountId,expectedRevision,stakeCents')return reject();
 const {accountId,expectedRevision,stakeCents,capitalBudgetCents,presetId,presetRevision}=body as Data;
 if(!isAccount(accountId)||!positive(expectedRevision)||Number(expectedRevision)>2147483645||
    typeof stakeCents!=='number'||!Number.isSafeInteger(stakeCents)||stakeCents<V13_MIN_ENTRY_STAKE_CENTS||
    (adjustable ? (stakeCents>V13_MAX_ENTRY_STAKE_CENTS||capitalBudgetCents!==stakeCents||
       presetId!==cashPreset.id||presetRevision!==cashPreset.revision) :
       (stakeCents>4500||stakeCents===1500)))return reject();
 const contract=adjustable?cashContract:legacyContract;
 const result=await snapshot.query(inspect(!!original),[accountId,owner,trust.revision,HISTORICAL_SOURCE_KIND,
   HISTORICAL_MODEL_CONFIRM,HISTORICAL_BASELINE_ID,HISTORICAL_BASELINE_SHA256,expectedRevision,preset,trust.custody]);
 current();
 const a=result.rows[0];
 if(result.rows.length!==1||!a||typeof a.proof!=='string'||!isDigest(a.decision)||
    sha(a.proof)!==a.decision||!isDigest(a.previous_hash)||!isDigest(a.cash_digest)||
    !Buffer.isBuffer(a.bytes)||sha(a.bytes)!==HISTORICAL_BASELINE_SHA256||
    !isDigest(a.signer)||!isDigest(a.verifier)||!isUser(a.model)||!isUser(a.prior_slot)||
    !isDigest(a.prior_source)||typeof a.origin!=='string'||!key.test(a.origin)||a.origin===trust.revision||
    typeof a.model_origin!=='string'||!key.test(a.model_origin)||a.revision!==String(expectedRevision)||
    typeof a.epoch!=='string'||!/^[1-9][0-9]*$/.test(a.epoch)||typeof a.fence!=='string'||!/^[1-9][0-9]*$/.test(a.fence)||
    typeof a.cash!=='string'||!/^\d+$/.test(a.cash)||BigInt(a.cash)<BigInt(stakeCents)*10000n||
    typeof a.enabled!=='boolean'||typeof a.killed!=='boolean'||(a.enabled&&a.killed))return reject();
 const now=date(a.observed), observed=date(a.reconciled_at), until=Math.min(session.expires,date(a.valid_until),date(a.expires_at),observed+5000);
 const binding=a.binding as Data;
 if(typeof a.account_revision!=='string'||!/^[1-9][0-9]*$/.test(a.account_revision)||
    typeof a.capture!=='string'||!/^[1-9][0-9]*$/.test(a.capture)||!Number.isSafeInteger(date(a.captured_at))||
    !Number.isSafeInteger(now)||!Number.isSafeInteger(until)||observed>now||Math.max(now,Date.now())>=until||
    !binding||binding.mode!=='OWNER_ONLY'||binding.authIssuer!==trust.authIssuer||
    binding.issuerRevision!==trust.revision||binding.issuerSourceDigest!==trust.issuerDigest||
    binding.documentationPolicyDigest!==policyDigest||digest(binding.diagnostic)!==digest(diag)||
    !matchesDiagnostic(diag,{accountId,executionFingerprint:a.signer,verificationFingerprint:a.verifier},now))
  return reject();
 const p=approvedFromRow(a.policy as Data), r=JSON.parse(a.proof) as Data;
 if(!p||p.id!=='class-v2-'+a.origin+'-'+a.decision||!p.supersedesPolicyId||p.id===p.supersedesPolicyId||
    p.version<2||p.version>=2147483647||(a.policy as Data).state!=='APPROVED'||
    p.policyHash!==computeV13LiveMoneyPolicyHash(p)||p.policyHash===a.previous_hash||
    p.entryLimitSource!==CLASS_IOC_V2||p.entryPolicyVersion!==V13_ENTRY_POLICY_VERSION||
    p.strategyVersion!=='V1.3'||p.strategyParameterSetId!==CLASS_SET||V13_CHAMPION_PARAMETER_SET.id!==CLASS_SET||
    p.strategyParameterHash!==CLASS_HASH||V13_CHAMPION_PARAMETER_HASH!==CLASS_HASH||
    V13_CHAMPION_PARAMETER_SET.parameters.scoutMaxOffer!==0.52||V13_CHAMPION_PARAMETER_SET.parameters.confirmMaxOffer!==0.53||
    p.createdBy!==owner||p.approvedBy!==owner||p.championSelectedBy!==owner||
    !p.championSelectionReviewId||!isDigest(p.championSelectionEvidenceHash)||!p.championSelectedAt||
    !p.approvedAt||p.championSelectedAt>p.approvedAt||p.approvedAt.getTime()!==date(a.confirmed_at)||
    p.approvedAt.getTime()>now||p.capitalLimitCents!==4500||p.maxEntryStakeCents!==1500||
    p.maxEntryAllInCents!==1500||p.maxOpenPositions!==1||!p.requireFullDepth||p.entryTimeInForce!=='IOC'||
    p.maxDailyLossCents!==4500||p.maxTotalLossCents!==4500||
    p.maxQuoteAgeMs<1||p.maxQuoteAgeMs>5000||p.maxFeeEvidenceAgeMs<1||p.maxFeeEvidenceAgeMs>5000||
    p.feePolicyVersion!==HISTORICAL_FEE_VERSION||p.feeFormulaVersion!=='standard-quadratic-0.07-v1')return reject();
 // Support only the original V2 decision. An intervening successor requires
 // separate chain verification. Extra keys or reused approval text fail closed.
 const issued=typeof r.issued==='string'?Date.parse(r.issued):NaN;
 if(!Number.isSafeInteger(issued)||issued>date(a.confirmed_at)||date(a.confirmed_at)-issued>=120000||
    typeof r.epoch!=='string'||!/^[1-9][0-9]*$/.test(r.epoch)||BigInt(r.epoch)>BigInt(a.epoch)||
    !isUser(r.previousModel)||r.previousModel===a.model||!isUser(a.exec_id)||!isUser(a.verify_id)||
    !isUser(a.provider)||!isUser(a.financial))return reject();
 const oldFee=r.previousFeeMs===15000;
 const expected={
   version:CLASS_IOC_V2,owner,account:accountId,previous:p.supersedesPolicyId,hash:a.previous_hash,
   sha:a.origin,rules:controlledRunRules,documentation:policyDigest,diagnostic:diag.receiptDigest,
   custody:a.prior_slot,source:a.prior_source,feeDigest:HISTORICAL_BASELINE_SHA256,
   feeVersion:p.feePolicyVersion,formula:p.feeFormulaVersion,champion:CLASS_SET,parameters:CLASS_HASH,
   brtiMs:3000,quoteMs:p.maxQuoteAgeMs,previousFeeMs:oldFee?15000:p.maxFeeEvidenceAgeMs,feeMs:p.maxFeeEvidenceAgeMs,
   feeConsent:oldFee?'ACCEPT_CHAMPION_MAX_FEE_EVIDENCE_15000_TO_5000_MS_V1':null,
   scoutMicros:520000,confirmMicros:530000,observedOffer:'IMMUTABLE_QUALIFICATION',
   sizing:'WORST_PRICE_ALL_IN',timeInForce:'IOC',native:'ONE_DISTINCT_SIGNED_TERMINAL_ZERO_SAME_CLASS',
   hold,entryCents:1500,capitalCents:4500,connection:a.financial,provider:a.provider,epoch:r.epoch,
   executionId:a.exec_id,verificationId:a.verify_id,executionAt:a.exec_at,verificationAt:a.verify_at,
   execution:a.signer,verification:a.verifier,confirmation:'APPROVE_CHAMPION_CEILING_V2_WITH_HOLD',
   issued:r.issued,nonce:a.model,aal:'aal2',action:'approve',previousModel:r.previousModel,
   successorModel:a.model,modelOrigin:a.model_origin,baseline:HISTORICAL_BASELINE_ID,
   modelConsent:'BIND_SAME_HISTORICAL_FEE_SOURCE_TO_CHAMPION_POLICY_V1',
 };
 if((oldFee&&p.maxFeeEvidenceAgeMs!==5000)||digest(r)!==digest(expected))return reject();
 // Only the fixed no-history-cutoff predecessor above is eligible. The
 // shared preset has the same loss semantics. Its nominal loss columns track
 // the selected budget. Never inherit its longer quote or fee deadlines.
 const selected=adjustable?resolveStrictPresetStake(cashPreset,{
   presetId:cashPreset.id,presetRevision:cashPreset.revision,capitalBudgetCents:stakeCents,
 },Number(BigInt(a.cash)/10_000n),stakeCents):undefined;
 if(selected&&!selected.ok)return reject();
 const limits=selected?.limits;
 if(limits&&[limits.capitalLimitCents,limits.maxEntryStakeCents,limits.maxEntryAllInCents,
    limits.maxDailyLossCents,limits.maxTotalLossCents].some(n=>n!==stakeCents))return reject();
 const proposed=Object.freeze({variant,stakeCents,allInCents:stakeCents,capitalCents:limits?.capitalLimitCents??4500,
   maxDailyLossCents:limits?.maxDailyLossCents??p.maxDailyLossCents,
   maxTotalLossCents:limits?.maxTotalLossCents??p.maxTotalLossCents,
   ...(adjustable?{presetId:cashPreset.id,presetRevision:cashPreset.revision,allocationPercent:100,
     budgetIncludesFees:true,lossHistoryCutoff:false}:{}),
   priorRiskPreset:preset,preserveExistingLossSemantics:true,hold,maxOpenPositions:1,
   fullDepth:true,entry:'IOC',feeSource:HISTORICAL_BASELINE_SHA256,sourceKind:HISTORICAL_SOURCE_KIND,
   historicalSourceAuthenticityVerified:false,marketFeeCheckRequired:true,
   formula:p.feeFormulaVersion,feeMs:p.maxFeeEvidenceAgeMs,quoteMs:p.maxQuoteAgeMs,brtiMs:3000,
   strategy:CLASS_SET,parameters:CLASS_HASH,scoutMicros:520000,confirmMicros:530000,
   qualification:expected.observedOffer,sizing:expected.sizing,recross:expected.native,
   policyVersion:p.version+1,stakeRevision:Number(expectedRevision)+1});
 const required=adjustable?'REVIEW_HELD_CHAMPION_CASH_ALL_IN_AND_REBIND_DURABLE_FEES_V4':
   'REVIEW_HELD_CHAMPION_STAKE_AND_REBIND_DURABLE_FEES_V3';
 const nonce=original?.nonce??randomUUID(), issuedAtMs=original?.issuedAtMs??now;
 if(issuedAtMs>now||issuedAtMs<observed||now>=until||!Number.isSafeInteger(issuedAtMs))return reject();
 const previewDigest=digest({contract,required,nonce,proposed,session:session.digest,owner,accountId,
   context,binding,priorDecision:a.decision,priorPolicy:p.id,priorHash:p.policyHash,
   priorFee:a.model,publication:a.capture,publicationAt:date(a.captured_at),
   publicationExpiry:date(a.expires_at),priorRevision:expectedRevision,epoch:a.epoch,fence:a.fence,
   enabled:a.enabled,killed:a.killed,cash:a.cash,cashDigest:a.cash_digest,observed,now:issuedAtMs,until,
   accountRevision:a.account_revision,sessionExpires:session.expires,feeOrigin:a.model_origin,
   custodyExpires:date(a.valid_until)});
 if(original&&(previewDigest!==original.previewDigest||original.validBeforeMs!==until))return reject();
 current();
 if(Date.now()>=until)return reject();
 const preview=Object.freeze({contract,previousCents:1500,previousRevision:expectedRevision,proposed,previewDigest,
   nonce,issuedAtMs,validBeforeMs:until,required,ownerDecisionRequired:true,
   policyChanged:false,decisionRecorded:false,executionAuthority:false,releaseAuthorized:false,tradingAuthorized:false});
 return Object.freeze({preview,owner,accountId,priorPolicy:p.id,priorHash:p.policyHash,
   sessionDigest:session.digest,epoch:a.epoch,revision:expectedRevision,executionAuthority:false});
}
