import {createHash,generateKeyPairSync} from "node:crypto";
import assert from "node:assert/strict";

// Only loaded for the ephemeral owner-to-native integration. Both signers
// stay in the worker test process. No material is written to the bundle.
const hash=(s:string)=>createHash("sha256").update(s).digest("hex");
const key=(keyId:string)=>({keyId,privateKey:generateKeyPairSync("rsa",{modulusLength:2048})
  .privateKey.export({type:"pkcs8",format:"pem"}).toString()});
function pair(){
  assert.equal(process.env.NODE_ENV,"test");
  assert.equal(process.env.STRATA_OFFLINE_ORDERS_DISABLED,"true");
  assert.equal(process.env.DATABASE_URL,process.env.V13_DISPOSABLE_DATABASE_URL);
  assert.match(process.env.DATABASE_URL??"",/^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/);
  const provider="44444444-4444-4444-8444-444444444444";
  const accountId="strata-account-"+hash("strata:v13:"+provider+":1:2").slice(0,24);
  const execution=key("offline-supervisor-only"),verification=key("offline-verification-only");
  const fingerprint=(k:ReturnType<typeof key>)=>hash(k.keyId+"\u001f"+k.privateKey.trim());
  const receipt={kind:"DIRECT_SCOPE_REVIEW_ONLY_V1",executionAuthority:"NONE",accountId,subaccount:1,exchangeIndex:2,
    executionFingerprint:fingerprint(execution),verificationFingerprint:fingerprint(verification),
    observedAtMs:Date.now()-1000,ok:true,balanceResponseDigest:hash("mock numbered balance"),keyMetadataDigest:hash("mock key inventory")};
  return {execution,verification,accountId,diagnostic:{deploymentId:"10000000-0000-4000-8000-000000000001",
    diagnosticSha:"b".repeat(40),observedAtMs:receipt.observedAtMs,
    keyMetadataDigest:receipt.keyMetadataDigest,balanceResponseDigest:receipt.balanceResponseDigest,
    receiptDigest:hash(JSON.stringify(receipt))}};
}
export const nativeOwner=process.env.STRATA_COMBINED_FIXTURE_SHA?pair():null;
