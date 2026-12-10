import test from "node:test";
import assert from "node:assert/strict";
import {canRestoreRecordedActivationForArm,parsePublicReleaseConsent,REVIEW_PUBLIC_RELEASE,CONFIRM_PUBLIC_RELEASE} from "./publicCommissioningRelease";
const owner="11111111-1111-4111-8111-111111111111";
const review={expectedOwnerId:owner,confirmation:REVIEW_PUBLIC_RELEASE};
test("release review is owner-scoped; a confirm requires an exact server review digest",()=>{
 assert.equal(parsePublicReleaseConsent(owner,review)?.preview,true);
 assert.equal(parsePublicReleaseConsent("22222222-2222-4222-8222-222222222222",review),null);
 assert.equal(parsePublicReleaseConsent(owner,{...review,confirmation:CONFIRM_PUBLIC_RELEASE}),null);
 assert.equal(parsePublicReleaseConsent(owner,{...review,confirmation:CONFIRM_PUBLIC_RELEASE,scopeDigest:"a".repeat(64)})?.preview,false);
 for(const extra of [{accountId:"other"},{start:true},{role:"ADMIN"},{feeDigest:"a".repeat(64)},{scopeDigest:"a".repeat(64)}])
  assert.equal(parsePublicReleaseConsent(owner,{...review,...extra}),null);
});

test("only the current ARM fence and exactly one matching activation can request restore",()=>{
 const exact={ownerId:owner,accountId:"fixture-account",sha:"a".repeat(40)};
 const fence={...exact,requestId:"test-request",epoch:"1",phase:"PREPARING"} as const;
 assert.equal(canRestoreRecordedActivationForArm(fence,exact,1),true);
 assert.equal(canRestoreRecordedActivationForArm(undefined,exact,1),false);
 assert.equal(canRestoreRecordedActivationForArm({...fence,phase:"STARTING"},exact,1),false);
 for(const count of [0,2])assert.equal(canRestoreRecordedActivationForArm(fence,exact,count),false);
 for(const field of ["ownerId","accountId","sha"] as const)
  assert.equal(canRestoreRecordedActivationForArm(fence,{...exact,[field]:"mismatch"},1),false);
});
