// The only alternate evidence source lives in the temporary test bundle.
// No service flag, database shortcut or credential can select this fixture.
import {build} from "esbuild";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {basename,dirname} from "node:path";

const outfile=process.argv[2],env=process.env;
if(env.NODE_ENV!=="test"||env.STRATA_OFFLINE_ORDERS_DISABLED!=="true"||
   !/^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/.test(env.DATABASE_URL??"")||
   env.DATABASE_URL!==env.V13_DISPOSABLE_DATABASE_URL||basename(outfile)!=="acceptance.cjs"||
   !/^v13-disposable-[A-Za-z0-9]+$/.test(basename(dirname(outfile))))throw Error("disposable_owner_only");
const hash=text=>createHash("sha256").update(text).digest("hex");
const accountId="strata-account-"+hash("strata:v13:12345678-1111-4111-8123-123456789abc:1:2").slice(0,24);
const receipt={kind:"DIRECT_SCOPE_REVIEW_ONLY_V1",executionAuthority:"NONE",accountId,
  subaccount:1,exchangeIndex:2,executionFingerprint:hash("test execution"),verificationFingerprint:hash("test verification"),
  observedAtMs:Date.now()-2000,ok:true,balanceResponseDigest:hash("fixture balance"),keyMetadataDigest:hash("fixture metadata")};
const diagnostic={deploymentId:"10000000-0000-4000-8000-000000000001",diagnosticSha:"b".repeat(40),
  observedAtMs:receipt.observedAtMs,keyMetadataDigest:receipt.keyMetadataDigest,balanceResponseDigest:receipt.balanceResponseDigest,
  receiptDigest:hash(JSON.stringify(receipt))};
let count=0;
await build({entryPoints:["src/direct-review/owner.postgres.test.ts"],bundle:true,platform:"node",
  format:"cjs",outfile,external:["pg-native"],plugins:[{name:"disposable-owner-evidence",setup(plugin){
    plugin.onLoad({filter:/[/\\]strata[/\\]directRoundingReviewEvidence\.ts$/},args=>{
      const source=readFileSync(args.path,"utf8");
      const contents=source.replace(/export const retainedDiagnostic: Diagnostic = Object\.freeze\(\{[\s\S]*?\}\);/,
        "export const retainedDiagnostic: Diagnostic = Object.freeze("+JSON.stringify(diagnostic)+");");
      if(source===contents||++count!==1)throw Error("fixture_pin_source_changed");
      return {contents,loader:"ts"};
    });
  }}]});
if(count!==1)throw Error("fixture_missing");
