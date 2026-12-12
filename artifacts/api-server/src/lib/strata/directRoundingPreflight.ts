import {dedicatedSignerFingerprint} from './commissioning';
import {validateDirectNumberedCapabilityRecords} from './directAccountRoundingRecords';
import type {DirectRoundingOwnedDependencies} from './directAccountRoundingComposer';

type Binding = Readonly<{accountId:string;executionFingerprint:string;verificationFingerprint:string;subaccount:1;exchangeIndex:2}>;
type Dependencies = Pick<DirectRoundingOwnedDependencies,'now'|'resolveAccountCredential'|'productionSignedGet'> & {
 /** Trusted account-scoped reader of the current commissioned credential pair, not a caller-supplied assertion. */
 readBinding:(accountId:string)=>Promise<Binding|null>;
};
const fingerprint=(v:string)=>/^[a-f0-9]{64}$/.test(v);
const same=(a:Binding,b:Binding)=>a.accountId===b.accountId&&a.subaccount===b.subaccount&&a.exchangeIndex===b.exchangeIndex&&
 a.executionFingerprint===b.executionFingerprint&&a.verificationFingerprint===b.verificationFingerprint;
const KEYS='/trade-api/v2/api_keys', BALANCES='/trade-api/v2/portfolio/subaccounts/balances';

/** Pre-review receipt for an operator, not a runtime authorization. Intentionally has no registry writer or order transport. */
export async function collectDirectRoundingReviewReceipt(accountId:string,deps:Dependencies){
 const fail=(reason:string)=>({ok:false as const,reason});
 try{
  const bound=await deps.readBinding(accountId);
  if(!bound||bound.accountId!==accountId||bound.subaccount!==1||bound.exchangeIndex!==2||
     !fingerprint(bound.executionFingerprint)||!fingerprint(bound.verificationFingerprint)||
     bound.executionFingerprint===bound.verificationFingerprint)return fail('commissioned_pair_unproven');
  const expected=Object.freeze({...bound}),observedAtMs=deps.now();
  const inTime=()=>{const n=deps.now();return Number.isSafeInteger(observedAtMs)&&observedAtMs>=0&&Number.isSafeInteger(n)&&n>=observedAtMs&&n-observedAtMs<15000;};
  if(!inTime())return fail('review_receipt_expired');
  const resolve=async(role:'restricted_execution'|'verification',fp:string)=>{
   const c=await deps.resolveAccountCredential(accountId,role,fp);
   const exact=c&&Object.freeze({keyId:c.keyId,privateKey:c.privateKey});
   return exact&&dedicatedSignerFingerprint(exact.keyId,exact.privateKey)===fp?exact:null;
  };
  const execution=await resolve('restricted_execution',expected.executionFingerprint);
  const verifier=await resolve('verification',expected.verificationFingerprint);
  if(!execution||!verifier||execution.keyId===verifier.keyId)return fail('credential_binding_failed');
  if(!inTime())return fail('review_receipt_expired');
  let keyMetadata:unknown;
  try{keyMetadata=await deps.productionSignedGet(verifier,KEYS);}catch{return fail('key_metadata_read_failed');}
  if(!inTime())return fail('review_receipt_expired');
  let restrictedBalances:unknown;
  try{restrictedBalances=await deps.productionSignedGet(execution,BALANCES);}catch{return fail('numbered_balance_read_failed');}
  const parsed=validateDirectNumberedCapabilityRecords({executionKeyId:execution.keyId,verificationKeyId:verifier.keyId,keyMetadata,restrictedBalances});
  if(!parsed.ok)return fail(parsed.reason);
  const last=await deps.readBinding(accountId);
  if(!last||!same(expected,last))return fail('commissioned_pair_changed');
  if(!inTime())return fail('review_receipt_expired');
  return {ok:true as const,receipt:Object.freeze({kind:'DIRECT_SCOPE_REVIEW_ONLY_V1' as const,executionAuthority:'NONE' as const,
   ...expected,observedAtMs,...parsed})};
 }catch{return fail('review_receipt_unavailable');}
}
