// The only alternate evidence source lives in the temporary test bundle.
// No service flag, database shortcut or credential can select this fixture.
import {build} from "esbuild";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {basename,dirname} from "node:path";

const outfile=process.argv[2],env=process.env,preflight=env.STRATA_DISPOSABLE_PREFLIGHT;
if(env.NODE_ENV!=="test"||env.STRATA_OFFLINE_ORDERS_DISABLED!=="true"||
   !/^postgresql:\/\/(v13_test|supabase_admin)@127\.0\.0\.1:\d+\/v13_disposable_\d+$/.test(env.DATABASE_URL??"")||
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
const fixture={name:"disposable-owner-evidence",setup(plugin){
    plugin.onLoad({filter:/[/\\]strata[/\\]directRoundingReviewEvidence\.ts$/},args=>{
      const source=readFileSync(args.path,"utf8");
      const contents=source.replace(/export const retainedDiagnostic: Diagnostic = Object\.freeze\(\{[\s\S]*?\}\);/,
        env.STRATA_COMBINED_FIXTURE_SHA?
        'import {nativeOwner} from "../../direct-review/pair.fixture"; export const retainedDiagnostic: Diagnostic=Object.freeze(process.env.STRATA_DISPOSABLE_CLAIM_LOSS==="true"?JSON.parse(process.env.STRATA_DISPOSABLE_RECEIPT!):nativeOwner!.diagnostic);':
        "export const retainedDiagnostic: Diagnostic = Object.freeze("+JSON.stringify(diagnostic)+");");
      if(source===contents||++count!==1)throw Error("fixture_pin_source_changed");
      return {contents,loader:"ts"};
    });
  }};
const common={bundle:true,platform:"node",format:"cjs",external:["pg-native","playwright","pdfjs-dist","pdfjs-dist/*","pino","pino-pretty"]};
await build({...common,entryPoints:[env.STRATA_SAVED_CLASS_NATIVE_TEST==="true"?"src/direct-review/savedClassRun.postgres.test.ts":env.STRATA_OWNER_CLIENT_TEST==="true"?"src/direct-review/ownerClient.test.ts":env.STRATA_COMBINED_FIXTURE_SHA?
  "src/lib/strata/directNativeCombined.postgres.test.ts":preflight?"src/direct-review/provision.postgres.test.ts":
  "src/direct-review/owner.postgres.test.ts"],outfile,plugins:[fixture]});
if(count!==1)throw Error("fixture_missing");
if(preflight){
  if(dirname(preflight)!==dirname(outfile)||basename(preflight)!=="preflight.cjs")throw Error("wrong_destination");
  count=0;
  const pgUrl=new URL(env.DATABASE_URL);
  if(pgUrl.username!=="supabase_admin"||!pgUrl.port||!/^\d+$/.test(pgUrl.port))throw Error("test_database_only");
  // Compile the real executable entry. Confine only the client transport to
  // this loopback cluster after checking the application's original TLS policy.
  let transportBindings=0;
  const transport={name:"loopback-postgres",setup(plugin){
    plugin.onResolve({filter:/^pg$/},args=>{
      if(!args.importer.replaceAll("\\","/").endsWith("/direct-review/main.ts"))return undefined;
      transportBindings++;
      return {path:"fixture-pool",namespace:"isolated"};
    });
    plugin.onLoad({filter:/.*/,namespace:"isolated"},()=>({resolveDir:process.cwd(),contents:`
      import {Pool as Pg} from "pg";
      export class Pool extends Pg{
        constructor(cfg){
          if(cfg.user!=="strata_direct_review_service"||cfg.port!==5432||
            cfg.host!=="db.wqsmfbzfbiilhtzpqbrb.supabase.co"||cfg.ssl?.rejectUnauthorized!==true||
            cfg.ssl.servername!==cfg.host)throw Error();
          super({...cfg,host:"127.0.0.1",port:${Number(pgUrl.port)},database:"${pgUrl.pathname.slice(1)}",ssl:false});
        }
      }`}));
  }};
  await build({...common,entryPoints:["src/direct-review/main.ts"],outfile:preflight,plugins:[fixture,transport],
    define:{__STRATA_BUILD__:JSON.stringify({dirty:false,revision:env.STRATA_DISPOSABLE_REVISION,sourceSha256:hash("fixture source"),tree:"a".repeat(40),provenance:"git-at-build"})}});
  if(count!==1)throw Error("preflight_fixture_missing");
  if(transportBindings!==1)throw Error("preflight_loopback_transport_missing_or_ambiguous");
}
