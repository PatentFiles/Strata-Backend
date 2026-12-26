import {CLASS_IOC_V2} from "../v13ClassIocTerms";
import {firstEntryReads} from "../v13-production/firstEntryReadScope";
import type {ArmQuery,OwnerArmFence} from "./ownerArmContext";
import {DIRECT_ROUNDING_EVIDENCE_VERSION,type DirectAccountRoundingIdentity} from "./directAccountRoundingEvidence";
import {controlledRunRules,isDigest,isUser,matchesDiagnostic,policyDigest,retainedDiagnostic,sha256} from "./directRoundingReviewEvidence";
import {directRunPinned} from "./directPrecisionRollout";

export type RunScope={ownerId:string;accountId:string;releaseSha:string};
type Reader={query(sql:string,values:unknown[]):Promise<{rows:Record<string,unknown>[]}>};

// Never fall through to legacy sizing on an enrolled account, including on a
// withdrawn pin, changed signer, revoked generation or a cold worker restart.
// The old schema and unselected owners have no run requirement by default.
export async function requiresDirectRun(db:Reader,scope:RunScope):Promise<boolean>{
  const enabled=process.env.STRATA_DIRECT_OWNER_RUN_SHA!==undefined;
  if(!enabled){
    const schema=await db.query(`SELECT EXISTS(SELECT 1 FROM pg_catalog.pg_attribute
      WHERE attrelid=to_regclass('private.strata_direct_rounding_authority')
        AND attname='run_binding' AND NOT attisdropped) AS installed`,[]);
    if(schema.rows[0]?.installed===false)return false;
  }
  const {rows}=await db.query(`SELECT
    EXISTS(SELECT 1 FROM private.strata_direct_rounding_authority g WHERE g.account_id=a.id
      AND (g.run_binding IS NOT NULL OR ($3 AND g.review_provenance='OWNER_APPROVED'))) AS enrolled,
    a.key_fingerprint AS execution,k.key_fingerprint AS verification
    FROM public.v13_production_account a LEFT JOIN private.kalshi_connection_credentials k
      ON k.owner_user_id=a.owner_user_id AND k.financial_account_id=a.kalshi_connection_id
      AND k.role='verification' AND k.revoked_at IS NULL
    WHERE a.id=$1 AND a.owner_user_id=$2::uuid AND a.subaccount=1 AND a.exchange_index=2`,
    [scope.accountId,scope.ownerId,enabled]);
  if(rows.length!==1)throw Error("direct_run_scope_ambiguous");
  return rows[0].enrolled===true||enabled&&matchesDiagnostic(retainedDiagnostic,{
    accountId:scope.accountId,executionFingerprint:String(rows[0].execution),
    verificationFingerprint:String(rows[0].verification)},Date.now());
}

// Every entry read borrows the actual READ COMMITTED transaction that holds
// account FOR UPDATE until the one-use wire boundary. STOP and issuer writes
// take that same lock first. Share-lock BOTH credential records here.
// STARTING may select the strategy but cannot issue a signed worker receipt.
// A plan boundary on the two unlocked relations keeps PostgreSQL from
// enumerating their permutations with the credential and ARM locks. No
// policy, stake or authority rows are cached, aggregated or truncated.
// No shadow table lookup on unmodified legacy installations. The pinned class policy
// additionally pins both credential incarnations, immutable receipt and exact
// policy hash on every worker authority read, in the original locked statement.
const legacyTerms=`r.final_stake_cents=1500 AND p.capital_limit_cents BETWEEN 1 AND 4500
   AND p.max_entry_stake_cents BETWEEN 1 AND 1500 AND p.max_entry_all_in_cents BETWEEN 1 AND 1500`;
const legacySignal=`(p.entry_limit_source='SIGNAL_REFERENCE_OFFER' AND ${legacyTerms})`;

// A changed stake requires an explicit class receipt AND run approval for the
// same immutable terms. Read optional preset columns from the row as JSON so
// older two-column stake schemas can only satisfy their original contract.
const cashClassTerms=`(
   r.final_stake_cents BETWEEN 500 AND 2500000
   AND p.capital_limit_cents=r.final_stake_cents
   AND p.max_entry_stake_cents=r.final_stake_cents AND p.max_entry_all_in_cents=r.final_stake_cents
   AND to_jsonb(st)->'risk_capital_cents'=to_jsonb(r.final_stake_cents)
   AND to_jsonb(st)->>'risk_preset_id'='strata-cash-all-in-no-loss-v1'
   AND to_jsonb(st)->'risk_preset_revision'=to_jsonb(1)
   AND (to_jsonb(st)->>'revision')::bigint BETWEEN 1 AND 9007199254740991
   AND g.run_binding->'stakeCents'=to_jsonb(r.final_stake_cents)
   AND g.run_binding->'entryCents'=to_jsonb(r.final_stake_cents)
   AND g.run_binding->'capitalCents'=to_jsonb(r.final_stake_cents)
   AND g.run_binding->'presetId'=to_jsonb(st)->'risk_preset_id'
   AND g.run_binding->'presetRevision'=to_jsonb(st)->'risk_preset_revision'
   AND g.run_binding->'stakeRevision'=to_jsonb(st)->'revision'
   AND cr.evidence->'entryCents'=g.run_binding->'entryCents'
   AND cr.evidence->'capitalCents'=g.run_binding->'capitalCents'
   AND cr.evidence->'presetId'=g.run_binding->'presetId'
   AND cr.evidence->'presetRevision'=g.run_binding->'presetRevision'
   AND cr.evidence->'stakeRevision'=g.run_binding->'stakeRevision'
)`;
const reviewedPricePolicy=()=>
  process.env.STRATA_DIRECT_CHAMPION_IOC_V2_SHA&&
  process.env.STRATA_DIRECT_CHAMPION_IOC_V2_SHA===process.env.RAILWAY_GIT_COMMIT_SHA?
  `(${legacySignal} OR
    (p.entry_limit_source='${CLASS_IOC_V2}' AND EXISTS (
      SELECT 1 FROM private.strata_class_review_v2 cr
      WHERE cr.account_id=a.id AND cr.owner_id=a.owner_user_id AND cr.release_sha=g.run_binding->>'releaseSha'
        AND cr.policy_id=p.id AND cr.policy_hash=p.policy_hash AND cr.predecessor=p.supersedes_policy_id
        AND cr.evidence->>'rules'=$4 AND cr.evidence->>'documentation'=$5
        AND EXISTS(SELECT 1 FROM private.strata_current_class_v2 live
          WHERE live.policy_id=cr.policy_id AND live.decision=cr.decision)
        AND cr.confirmed_at=p.approved_at AND cr.confirmed_at<=r.created_at
        AND cr.evidence->>'feeDigest'=a.fee_artifact_digest AND cr.evidence->>'feeVersion'=p.fee_policy_version
        AND cr.evidence->>'formula'=p.fee_formula_version AND cr.evidence->>'version'=p.entry_limit_source
        AND cr.evidence->>'execution'=g.execution_fingerprint AND cr.evidence->>'verification'=g.verification_fingerprint
        AND cr.evidence->>'executionId'=g.run_binding->>'executionId'
        AND cr.evidence->>'verificationId'=g.run_binding->>'verificationId'
        AND cr.evidence->>'executionAt'=g.run_binding->>'executionAt'
        AND cr.evidence->>'verificationAt'=g.run_binding->>'verificationAt'
        AND cr.evidence->>'provider'=g.run_binding->>'provider' AND cr.evidence->>'connection'=g.run_binding->>'connection'
        AND ((${legacyTerms} AND p.capital_limit_cents=4500
              AND g.run_binding->'stakeRevision' IS NULL AND cr.evidence->'stakeRevision' IS NULL)
            OR ${cashClassTerms})
    )))`:legacySignal;
const policyMatch=()=>`p.id=a.policy_id AND p.execution_account_id=a.id
   AND p.policy_hash=r.final_policy_hash AND p.state='APPROVED'
   AND p.max_quote_age_ms BETWEEN 1 AND 5000 AND ${reviewedPricePolicy()}`;
/** Saved monetary consent survives a software deployment, not a financial
 * change. A fresh authenticated owner ARM/START still supplies r below.
 * Reuse requires the exact unchanged class policy, credential incarnations,
 * fee source, stake, unrevoked generation and an immutable claim proving the
 * original consent actually reached START. No review/grant row is rewritten.
 * Legacy one-run approvals without the saved class policy remain one-run. */
const savedClassConsent=`EXISTS(
 SELECT 1 FROM public.v13_live_money_policy saved
 JOIN private.strata_owner_arm_attempt origin
  ON origin.request_id::text=g.run_binding->>'requestId'
  AND origin.execution_account_id=a.id AND origin.owner_user_id=a.owner_user_id
  AND origin.control_epoch::text=g.run_binding->>'epoch'
  AND origin.release_commit_sha=g.run_binding->>'releaseSha'
  AND origin.final_policy_hash=g.run_binding->>'policyHash'
  AND origin.final_fee_digest=g.run_binding->>'feeDigest'
  AND origin.final_key_fingerprint=g.execution_fingerprint
  AND origin.final_stake_cents::text=g.run_binding->>'stakeCents'
  AND origin.created_at<=g.issued_at
 JOIN public.v13_production_observation consent_claim
  ON consent_claim.id='direct-run-claim:'||origin.request_id::text
  AND consent_claim.account_id=a.id AND consent_claim.kind='DIRECT_OWNER_RUN_CLAIM_V2'
  AND consent_claim.digest=encode(sha256(convert_to(consent_claim.payload::text,'UTF8')),'hex')
  AND consent_claim.payload->>'request'=origin.request_id::text
  AND consent_claim.payload->>'owner'=a.owner_user_id::text
  AND consent_claim.payload->>'epoch'=origin.control_epoch::text
  AND consent_claim.payload->>'release'=origin.release_commit_sha
  AND consent_claim.payload->>'decision'=g.review_record_digest
 WHERE saved.id=a.policy_id AND saved.execution_account_id=a.id
  AND saved.state='APPROVED' AND saved.policy_hash=g.run_binding->>'policyHash'
  AND saved.entry_limit_source='${CLASS_IOC_V2}'
  AND saved.id=g.run_binding->>'policyId'
  AND saved.id LIKE 'class-v2-'||(g.run_binding->>'releaseSha')||'-%'
)`;
const STAKE_MATCH=`st.execution_account_id=a.id AND st.configured_stake_cents=r.final_stake_cents`;
const runRead=(bounded:boolean)=>`
 SELECT g.scope_generation::text AS generation,g.review_record_digest AS digest,g.run_binding AS run,
   r.request_id::text AS active_request,r.control_epoch::text AS active_epoch,
   g.execution_fingerprint AS execution,g.verification_fingerprint AS verification,
   floor(extract(epoch FROM g.issued_at)*1000)::text AS issued, e.provider_connection_id::text AS provider
 FROM public.v13_production_account a
 JOIN private.strata_direct_rounding_authority g ON g.account_id=a.id AND g.owner_user_id=a.owner_user_id
 JOIN private.strata_owner_arm_attempt r ON r.execution_account_id=a.id AND r.owner_user_id=a.owner_user_id
   AND r.control_epoch=a.owner_control_epoch AND r.release_commit_sha=$3
   AND r.final_key_fingerprint=a.key_fingerprint AND r.final_fee_digest=a.fee_artifact_digest
   AND r.final_policy_hash=g.run_binding->>'policyHash' AND r.final_fee_digest=g.run_binding->>'feeDigest'
   AND r.final_stake_cents::text=g.run_binding->>'stakeCents'
 ${bounded?`JOIN LATERAL (
   SELECT 1 FROM public.v13_live_money_policy p CROSS JOIN public.strata_configured_stake st
   WHERE ${policyMatch()} AND ${STAKE_MATCH}
   OFFSET 0
 ) financial ON true`:`JOIN public.v13_live_money_policy p ON p.id=a.policy_id
 JOIN public.strata_configured_stake st ON ${STAKE_MATCH} AND ${policyMatch()}`}
 JOIN private.kalshi_connection_credentials e ON e.owner_user_id=a.owner_user_id
   AND e.financial_account_id=a.kalshi_connection_id AND e.role='restricted_execution'
   AND e.key_fingerprint=a.key_fingerprint AND e.revoked_at IS NULL AND e.verified_at<=clock_timestamp()
   AND e.verification_reason='credential_verified' AND e.id::text=g.run_binding->>'executionId'
   AND extract(epoch FROM e.verified_at)::text=g.run_binding->>'executionAt'
 JOIN private.kalshi_connection_credentials v ON v.owner_user_id=a.owner_user_id
   AND v.financial_account_id=a.kalshi_connection_id AND v.role='verification'
   AND v.provider_connection_id=e.provider_connection_id AND v.key_fingerprint=g.verification_fingerprint
   AND v.revoked_at IS NULL AND v.verified_at<=clock_timestamp() AND v.verification_reason='credential_verified'
   AND v.id::text=g.run_binding->>'verificationId' AND extract(epoch FROM v.verified_at)::text=g.run_binding->>'verificationAt'
 WHERE a.id=$1 AND a.owner_user_id=$2::uuid AND a.commissioned AND a.subaccount=1 AND a.exchange_index=2
   AND a.execution_enabled AND NOT a.kill_switch AND a.blocked_reason IS NULL
   AND current_setting('transaction_isolation')='read committed'
   AND g.run_binding->>'kind'='DIRECT_OWNER_RUN_V2'
   AND ((r.request_id::text=g.run_binding->>'requestId'
     AND r.control_epoch::text=g.run_binding->>'epoch'
     AND g.run_binding->>'releaseSha'=$3 AND g.issued_at>=r.created_at)
     OR ${savedClassConsent})
   AND g.run_binding->>'rules'=$4 AND g.documentation_policy_digest=$5
   AND g.run_binding->>'provider'=e.provider_connection_id::text AND g.run_binding->>'connection'=a.kalshi_connection_id::text
   AND g.run_binding->>'policyId'=a.policy_id::text AND g.execution_fingerprint=a.key_fingerprint
   AND a.owner_held_policy::jsonb=jsonb_build_object('name','HOLD_TO_SETTLEMENT_V1',
     'ownerId',a.owner_user_id,'accountId',a.id,'policyId',a.policy_id,'policyHash',r.final_policy_hash)
   AND g.review_provenance='OWNER_APPROVED' AND g.reviewed_by_user_id=a.owner_user_id
   AND g.issued_at<=clock_timestamp() AND g.expires_at='infinity'::timestamptz
   AND g.state='APPROVED' AND g.revoked_at IS NULL
   AND (($6::boolean AND r.state='STARTING' AND r.expires_at>clock_timestamp())
     OR (r.state='STARTED' AND EXISTS (
       SELECT 1 FROM public.v13_production_observation o
       JOIN private.kalshi_account_worker_lease w ON w.execution_account_id=o.account_id
       WHERE o.id='direct-run-claim:'||r.request_id::text AND o.kind='DIRECT_OWNER_RUN_CLAIM_V2'
         AND o.account_id=a.id AND o.digest=encode(sha256(convert_to(o.payload::text,'UTF8')),'hex')
         AND o.payload->>'request'=r.request_id::text AND o.payload->>'owner'=a.owner_user_id::text
         AND o.payload->>'epoch'=r.control_epoch::text AND o.payload->>'release'=r.release_commit_sha
         AND o.payload->>'decision'=g.review_record_digest
         AND w.owner_user_id=a.owner_user_id AND w.state='owned' AND w.arm_requested AND NOT w.account_kill
         AND w.heartbeat_at BETWEEN clock_timestamp()-interval '15 seconds' AND clock_timestamp()
         AND w.credential_fingerprint=a.key_fingerprint AND w.provider_connection_id=e.provider_connection_id
         AND w.financial_account_id=a.kalshi_connection_id AND w.vault_secret_id=e.vault_secret_id
         AND (o.payload->>'firstFence')::bigint BETWEEN 1 AND w.fencing_token
         AND ((o.payload->>'firstFence')::bigint<w.fencing_token OR
           o.payload->>'holder'=encode(sha256(convert_to(w.holder_id,'UTF8')),'hex')))))
   AND NOT EXISTS(SELECT 1 FROM private.strata_direct_rounding_authority newer
     WHERE newer.account_id=g.account_id AND newer.scope_generation>g.scope_generation)
   AND (SELECT count(*) FROM private.kalshi_connection_credentials k
     WHERE k.financial_account_id=a.kalshi_connection_id AND k.owner_user_id=a.owner_user_id
       AND k.role IN ('restricted_execution','verification') AND k.revoked_at IS NULL)=2
 LIMIT 2 FOR SHARE OF e,v,r`;

export async function readDirectRun(db:Reader,scope:RunScope,selection=false,now=Date.now):Promise<DirectAccountRoundingIdentity|null>{
  const {ownerId,accountId,releaseSha}=scope;
  if(!directRunPinned(releaseSha)||!isUser(ownerId))return null;
  const bounded=!selection&&firstEntryReads(ownerId,accountId,releaseSha);
  const {rows}=await db.query(runRead(bounded),[accountId,ownerId,releaseSha,controlledRunRules,policyDigest,selection]);
  if(rows.length!==1||!directRunPinned(releaseSha))return null;
  const r=rows[0],run=r.run as Record<string,unknown>,issued=Number(r.issued),generation=Number(r.generation);
  if(!run||!isUser(run.requestId)||typeof run.epoch!=="string"||!/^[1-9][0-9]{0,18}$/.test(run.epoch)||
     !isUser(r.active_request)||typeof r.active_epoch!=='string'||!/^[1-9][0-9]{0,18}$/.test(r.active_epoch)||
     !Number.isSafeInteger(issued)||issued<=0||issued>now()||!Number.isSafeInteger(generation)||generation<1||
     !isDigest(r.digest)||!isDigest(r.execution)||!isDigest(r.verification)||!isUser(r.provider)||
     accountId!=="strata-account-"+sha256("strata:v13:"+r.provider+":1:2").slice(0,24)||
     !matchesDiagnostic(retainedDiagnostic,{accountId,executionFingerprint:r.execution,verificationFingerprint:r.verification},now()))return null;
  return Object.freeze({version:DIRECT_ROUNDING_EVIDENCE_VERSION,accountId,subaccount:1 as const,exchangeIndex:2 as const,
    executionCredentialFingerprint:r.execution,verificationCredentialFingerprint:r.verification,
    documentationPolicyDigest:policyDigest,scopeGeneration:generation,authorityIssuedAtMs:issued,
    authorityExpiresAtMs:null,runId:r.active_request,controlEpoch:r.active_epoch,releaseSha,
    routingRulesDigest:controlledRunRules,ownerDecisionDigest:r.digest});
}

// Called inside beginPreparedStart, after its conditional UPDATE, before
// COMMIT. Failure rolls back to READY. No worker or grant has been created.
export async function requireDirectRunForStart(db:ArmQuery,scope:RunScope,request:string,epoch:string){
  if(!await requiresDirectRun(db,scope))return;
  const grant=await readDirectRun(db,scope,true);
  if(!grant||grant.authorityExpiresAtMs!==null||grant.runId!==request||grant.controlEpoch!==epoch)
    throw Error("direct_owner_approval_required_for_this_run");
}

/** One immutable, deterministic observation beside the fenced lease claim.
 * The existing runtime may append observations but cannot write consent.
 * A transaction that did not update this lease cannot mint the claim proof.
 * A rotated lease must still pass the normal live holder and one-use checks.
 */
export async function recordDirectRunClaim(db:ArmQuery,fence:OwnerArmFence,holder:string,token:number){
  const scope={ownerId:fence.ownerId,accountId:fence.accountId,releaseSha:fence.sha};
  if(!await requiresDirectRun(db,scope))return;
  const grant=await readDirectRun(db,scope,true);
  if(fence.phase!=="STARTING"||!grant||grant.authorityExpiresAtMs!==null||
    grant.runId!==fence.requestId||grant.controlEpoch!==fence.epoch)throw Error("direct_run_claim_changed");
  const inserted=await db.query(`WITH witness AS (
     SELECT w.execution_account_id AS account,jsonb_build_object(
       'request',r.request_id,'epoch',r.control_epoch::text,'owner',r.owner_user_id,
       'release',r.release_commit_sha,'decision',$5::text,'firstFence',w.fencing_token::text,
       'holder',encode(sha256(convert_to(w.holder_id,'UTF8')),'hex')) AS payload
     FROM private.kalshi_account_worker_lease w JOIN private.strata_owner_arm_attempt r
       ON r.execution_account_id=w.execution_account_id AND r.owner_user_id=w.owner_user_id
     WHERE w.execution_account_id=$1 AND r.request_id=$2::uuid AND w.holder_id=$3
       AND w.state='owned' AND w.arm_requested AND NOT w.account_kill AND w.fencing_token=$4::bigint
       AND w.credential_fingerprint=r.final_key_fingerprint AND r.state='STARTING'
       AND r.expires_at>clock_timestamp() AND w.xmin=pg_current_xact_id()::xid)
    INSERT INTO public.v13_production_observation(id,account_id,kind,payload,digest)
      SELECT 'direct-run-claim:'||$2::uuid::text,account,'DIRECT_OWNER_RUN_CLAIM_V2',payload,
        encode(sha256(convert_to(payload::text,'UTF8')),'hex') FROM witness RETURNING id`,
    [scope.accountId,grant.runId,holder,token,grant.ownerDecisionDigest]);
  if(inserted.rows.length!==1)throw Error("direct_run_claim_not_recorded");
}
