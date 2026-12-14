import {sha256} from "../lib/strata/directRoundingReviewEvidence";

export const OWNER_APPROVE_RUN="I_APPROVE_DIRECT_FOR_THIS_ARM_UNTIL_STOP_V2";
export const OWNER_REVOKE_RUN="I_REVOKE_DIRECT_FOR_THIS_RUN_V2";
export function runDecision(evidence:object,previewDigest:string,generation:number,issuedAtMs:number,revoke:boolean) {
  const provenance=revoke?"OWNER_REVOKED":"OWNER_APPROVED";
  const record=JSON.stringify({kind:"DIRECT_OWNER_RUN_DECISION_V2",provenance,evidence,
    confirmation:revoke?OWNER_REVOKE_RUN:OWNER_APPROVE_RUN,generation,issuedAtMs,previewDigest});
  return {record,digest:sha256(record),provenance};
}
export const OWNER_APPROVE_DIRECT="I_APPROVE_DIRECT_ROUNDING_FOR_MY_COMMISSIONED_ACCOUNT_V1";
export const OWNER_REVOKE_DIRECT="I_REVOKE_MY_DIRECT_ROUNDING_APPROVAL_V1";

export function ownerDecision(evidence:object,previewDigest:string,generation:number,
  issued:number,expires:number,deadline:number,revoke:boolean) {
  if(!Number.isSafeInteger(issued)||!Number.isSafeInteger(expires)||!Number.isSafeInteger(deadline)||
     !Number.isSafeInteger(generation)||generation<1||issued>=deadline||expires>deadline||
     (revoke?expires!==issued:expires<=issued||expires-issued>2*60*60*1000))return null;
  const provenance=revoke?"OWNER_REVOKED":"OWNER_APPROVED";
  const record=JSON.stringify({kind:"DIRECT_ACCOUNT_OWNER_DECISION_V1",provenance,evidence,
    confirmation:revoke?OWNER_REVOKE_DIRECT:OWNER_APPROVE_DIRECT,generation,
    issuedAtMs:issued,expiresAtMs:expires,previewDigest});
  return {record,digest:sha256(record),provenance};
}
