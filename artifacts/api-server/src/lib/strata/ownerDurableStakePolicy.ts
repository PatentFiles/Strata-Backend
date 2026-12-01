import {randomUUID,createHash} from 'node:crypto';
import {activeUploadedBaselineMatches} from './platformUploadedFeeSchedule';
import {historicalBaselineEnabled,HISTORICAL_BASELINE_ID,HISTORICAL_BASELINE_SHA256,
  HISTORICAL_MODEL_CONFIRM,HISTORICAL_SOURCE_KIND,HISTORICAL_FEE_VERSION} from './historicalOwnerFeeBaseline';

/** Preserve an immutable historical fee source when a stopped owner explicitly
 * changes their stake. A changed policy hash MUST have its own immutable model.
 * Existing models, fee documents, orders and financial history are not edited.
 * This helper never authorizes a release, worker or order.
 */
type Query={query(sql:string,args?:unknown[]):Promise<{rows:Record<string,unknown>[]}>};
export type DurableStakeFeeSnapshot={
 oldModelId:string;newModelId:string;oldSha:string;digest:string;baselineId:string;
 feeSourceUrl:string;policyVersion:string;formulaVersion:string;
};
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const SHA=/^[a-f0-9]{40}$/;
const HASH=/^[a-f0-9]{64}$/;
const fail=(reason:string)=>({ok:false as const,reason});
const as=(x:unknown):string=>typeof x==='string'?x:'';

/** Called from the same SERIALIZABLE owner-account policy amendment tx.
 * An unapproved, stale or withdrawn fee schedule cannot be cloned.
 */
export async function verifyDurableStakeSource(
 tx:Query,input:{ownerId:string;accountId:string;feeSourceUrl:string;
  policyHash:string;feeVersion:string;feeFormulaVersion:string;accountFeeDigest:string},
):Promise<{ok:true;model:DurableStakeFeeSnapshot}|{ok:false;reason:string}>{
 if(input.feeVersion!==HISTORICAL_FEE_VERSION||
    !input.feeSourceUrl.startsWith('strata-durable-owner-fee://'))
  return fail('historical_fee_revision_requires_dedicated_authority');
 const oldId=input.feeSourceUrl.slice('strata-durable-owner-fee://'.length);
 if(!UUID.test(oldId)||!HASH.test(input.policyHash)||!HASH.test(input.accountFeeDigest)||
   !UUID.test(input.ownerId)||!input.accountId)
  return fail('historical_fee_model_identity_invalid');
 try{
  const fetched=await tx.query([
   'SELECT m.*,s.entry_revoked,s.known_publication_change,',
   'b.original_bytes,b.content_sha256 AS baseline_digest,b.effective_date::text AS baseline_date,',
   'b.formula_version AS baseline_formula',
   'FROM private.strata_durable_owner_fee_model m',
   'JOIN private.strata_durable_owner_fee_state s ON s.model_id=m.model_id',
   'JOIN private.strata_durable_historical_baseline b ON b.baseline_id=m.historical_baseline_id',
   'WHERE m.model_id=$1::uuid AND m.owner_user_id=$2::uuid',
   'AND m.execution_account_id=$3 AND m.approved_policy_hash=$4',
   'AND m.source_kind=$5 AND m.policy_version=$6',
   'FOR SHARE OF m,s,b'
  ].join(' '),[oldId,input.ownerId,input.accountId,input.policyHash,HISTORICAL_SOURCE_KIND,HISTORICAL_FEE_VERSION]);
  if(fetched.rows.length!==1)return fail('historical_fee_model_ownership_or_hash_unverified');
  const m=fetched.rows[0]!;
  const digest=as(m.official_source_digest),baseline=as(m.historical_baseline_id);
  if(m.entry_revoked!==false||m.known_publication_change!==false||
     m.genuine_source_verified!==false||m.source_capture_id!==null||
     m.confirmation!==HISTORICAL_MODEL_CONFIRM||m.policy_version!==input.feeVersion||
     m.formula_version!==input.feeFormulaVersion||m.formula_version!==m.baseline_formula||
     !SHA.test(as(m.release_commit_sha))||!HASH.test(digest)||digest!==input.accountFeeDigest||
     digest!==m.baseline_digest||m.baseline_date!=='2026-07-07'||
     !Buffer.isBuffer(m.original_bytes)||
     createHash('sha256').update(m.original_bytes).digest('hex')!==digest)
   return fail('historical_fee_model_source_integrity_unverified');
  if(baseline.startsWith('platform-upload-')){
   if(!await activeUploadedBaselineMatches(tx,baseline,digest))
    return fail('historical_fee_uploaded_publication_changed');
  }else if(baseline!==HISTORICAL_BASELINE_ID||digest!==HISTORICAL_BASELINE_SHA256||
   !historicalBaselineEnabled()){
   return fail('historical_fee_repository_baseline_unavailable');
  }
  const modelId=randomUUID();
  return {ok:true,model:{
   oldModelId:oldId,newModelId:modelId,oldSha:as(m.release_commit_sha),
   digest,baselineId:baseline,feeSourceUrl:'strata-durable-owner-fee://'+modelId,
   policyVersion:input.feeVersion,formulaVersion:input.feeFormulaVersion,
  }};
 }catch{
  return fail('historical_fee_owner_review_unavailable');
 }
}

/** After the versioned approved policy is inserted, create a matching,
 * immutable fee model under the same transaction. Old model remains retained;
 * both model and release reference a distinct new policy hash.
 */
export async function recordDurableStakeSource(
 tx:Query,owner:string,account:string,model:DurableStakeFeeSnapshot,newHash:string,
):Promise<{ok:true}|{ok:false;reason:string}>{
 if(!UUID.test(owner)||!UUID.test(model.oldModelId)||!UUID.test(model.newModelId)||
    !HASH.test(newHash)||!HASH.test(model.digest))return fail('historical_fee_new_model_invalid');
 try{
  const inserted=await tx.query([
   'INSERT INTO private.strata_durable_owner_fee_model',
   '(model_id,owner_user_id,execution_account_id,release_commit_sha,approved_policy_hash,',
   'source_capture_id,official_source_digest,policy_version,formula_version,effective_date,',
   'confirmation,genuine_source_verified,source_kind,historical_baseline_id)',
   'SELECT $1::uuid,m.owner_user_id,m.execution_account_id,m.release_commit_sha,$2,',
   'm.source_capture_id,m.official_source_digest,m.policy_version,m.formula_version,m.effective_date,',
   'm.confirmation,m.genuine_source_verified,m.source_kind,m.historical_baseline_id',
   'FROM private.strata_durable_owner_fee_model m',
   'WHERE m.model_id=$3::uuid AND m.owner_user_id=$4::uuid',
   'AND m.execution_account_id=$5 AND m.official_source_digest=$6',
   'RETURNING model_id::text AS id'
  ].join(' '),[model.newModelId,newHash,model.oldModelId,owner,account,model.digest]);
  if(inserted.rows.length!==1||inserted.rows[0]?.id!==model.newModelId)
   return fail('historical_fee_new_model_insert_unverified');
  const state=await tx.query([
   'INSERT INTO private.strata_durable_owner_fee_state(model_id)',
   'VALUES($1::uuid) RETURNING model_id::text AS id'
  ].join(' '),[model.newModelId]);
  if(state.rows.length!==1||state.rows[0]?.id!==model.newModelId)
   return fail('historical_fee_new_state_insert_unverified');
  const retired=await tx.query([
   'UPDATE private.strata_durable_owner_fee_state',
   'SET entry_revoked=true',
   'WHERE model_id=$1::uuid AND entry_revoked=false AND known_publication_change=false',
   'RETURNING model_id::text AS id'
  ].join(' '),[model.oldModelId]);
  if(retired.rows.length!==1||retired.rows[0]?.id!==model.oldModelId)
   return fail('historical_fee_prior_model_revoke_unverified');
  return {ok:true};
 }catch{return fail('historical_fee_new_model_transaction_failed');}
}
