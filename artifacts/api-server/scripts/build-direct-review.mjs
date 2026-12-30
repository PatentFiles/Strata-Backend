// Explicit standalone target. The app/worker build does not import this entry.
import {build} from "esbuild";
import {createHash} from "node:crypto";
import {mkdir,writeFile} from "node:fs/promises";
import {fileURLToPath} from "node:url";
import {resolve} from "node:path";
import {captureBuildMetadata} from "../../../scripts/build-metadata.mjs";

const privateBuild=process.argv[2]==="--private-owner";
if(process.argv.length!==(privateBuild?3:2))throw Error("unknown_direct_build_target");
const root = fileURLToPath(new URL("../../../", import.meta.url));
const heldRoot="docs/qualification/held-cash-candidate/";
const heldInputs=["heldCashQueueHost.ts","heldCashHost.ts","heldOwnerAction.ts","heldOwnerGate.ts","heldPrivateApp.ts","heldPostgresPort.ts","heldStakeIssue.ts"].map(p=>heldRoot+p);
const paths = [...heldInputs,heldRoot+"heldCashQueue.review.sql",heldRoot+"heldStakeIssue.fragment.sql",heldRoot+"run-binding.fragment.sql","artifacts/api-server/src/lib/strata/heldMigration.ts",
  heldRoot+"heldPolicy.fragment.sql",heldRoot+"heldWriters.fragment.sql",heldRoot+"heldTarget.fragment.sql",
  heldRoot+"heldWorkerPreflight.sql",heldRoot+"heldRecross.fragment.sql","artifacts/api-server/src/direct-review","artifacts/api-server/src/lib/buildProvenance.ts",
  "artifacts/api-server/src/direct-review/flexOwnerConnection.ts",
  "artifacts/api-server/src/direct-review/market-reader/pg17RoleIsolation.ts",
  "artifacts/api-server/src/lib/strata/directRoundingReviewEvidence.ts","artifacts/api-server/src/lib/strata/supabaseAuth.ts",
  "artifacts/api-server/scripts/build-direct-review.mjs","scripts/build-metadata.mjs","scripts/railway-review-launch.mjs","scripts/railway-review-image.mjs",
  "artifacts/api-server/package.json","pnpm-lock.yaml","docs/qualification/direct-rounding-custody.sql",
  "docs/qualification/direct-review-controlled-run.sql","docs/qualification/champion-v2-install.sql",
  "docs/qualification/champion-v2-successor.sql",
  "artifacts/api-server/src/lib/v13MoneyPolicyCodec.ts",
  "artifacts/api-server/railway.direct-review.json"];
// Bind the browser protocol to the same release, without including browser
// modules in the issuer dependency allowlist or the private server bundle.
const metadata = captureBuildMetadata(root,[...paths,
  "artifacts/api-server/src/ownerPortal.ts",
  ...["portalTransport.ts","portalClient.ts","portalPage.ts","buildPortal.mjs"]
    .map(p=>"artifacts/api-server/scripts/c52/"+p)]);
const result = await build({absWorkingDir:root,entryPoints:["artifacts/api-server/src/direct-review/main.ts"],
  bundle:true,platform:"node",format:"cjs",target:"node22",metafile:true,write:false,external:["pg-native","./direct-held-private.cjs"],
  define:{__STRATA_BUILD__:JSON.stringify(metadata),__STRATA_PRIVATE_OWNER_BUILD__:JSON.stringify(privateBuild)},
  outfile:resolve(root,privateBuild?"artifacts/api-server/dist/direct-owner-private.cjs":"artifacts/api-server/dist/direct-review.cjs")});
const inputs = Object.keys(result.metafile.inputs).filter(p=>p!=="<define:__STRATA_BUILD__>" && !p.includes("node_modules/"));
if (inputs.some(p=>!paths.includes(p) && !/^artifacts\/api-server\/src\/direct-review\/(config|decision|main|preflight|service|stagedService|ownerApp|ownerClient|heldOwnerPanel|portalIssuer|priceReview|pricePreflight|heldGatePreflight|readiness)\.ts$/.test(p)))
  throw Error("unexpected_direct_review_dependency");
await mkdir(resolve(root,"artifacts/api-server/dist"),{recursive:true});
await writeFile(result.outputFiles[0].path,result.outputFiles[0].contents);
// A separate, listener-free entry for a commissioned private host. Nothing in
// this build provisions an operator, opens a socket or starts a trading worker.
if(privateBuild){
  // Read-only image identity and restricted catalog verification only. No
  // normal mode launches this artifact or accepts its output as admission.
  const probe=await build({absWorkingDir:root,entryPoints:["artifacts/api-server/src/direct-review/imageEvidence.ts"],
    bundle:true,platform:"node",format:"cjs",target:"node22",write:false,metafile:true,external:["pg-native"],
    define:{__STRATA_BUILD__:JSON.stringify(metadata)},outfile:resolve(root,"artifacts/api-server/dist/direct-image.cjs")});
  const reviewed=new Set(["config","stagedService","preflight","pricePreflight","heldGatePreflight","imageEvidence"]
     .map(file=>"artifacts/api-server/src/direct-review/"+file+".ts").concat([
       "artifacts/api-server/src/lib/buildProvenance.ts","artifacts/api-server/src/lib/strata/directRoundingReviewEvidence.ts"]));
  const seen=Object.keys(probe.metafile.inputs).filter(p=>!p.includes("node_modules/")&&p!=="<define:__STRATA_BUILD__>");
  if(seen.length!==reviewed.size||seen.some(p=>!reviewed.has(p))||probe.outputFiles.length!==1)
    throw Error("unexpected_image_probe_dependency");
  const image=probe.outputFiles[0];
  await writeFile(image.path,image.contents);
  await writeFile(resolve(root,"artifacts/api-server/dist/direct-image-manifest.json"),JSON.stringify({
    version:"STRATA_IMAGE_EVIDENCE_V1",target:"catalog-only",build:metadata,
    bundleSha256:createHash("sha256").update(image.contents).digest("hex")})+"\n");
  const held=await build({absWorkingDir:root,entryPoints:[heldRoot+"heldPrivateApp.ts"],
    bundle:true,platform:"node",format:"cjs",target:"node22",metafile:true,write:false,
    define:{__STRATA_BUILD__:JSON.stringify(metadata),__STRATA_PRIVATE_OWNER_BUILD__:"true"},
    outfile:resolve(root,"artifacts/api-server/dist/direct-held-private.cjs")});
  const source=Object.keys(held.metafile.inputs).filter(p=>!p.includes("node_modules/")&&p!=="<define:__STRATA_BUILD__>");
  if(source.some(p=>!inputs.includes(p)&&!heldInputs.includes(p))||heldInputs.some(p=>!source.includes(p))||
     held.outputFiles.length!==1)throw Error("unexpected_private_stake_dependency");
  const output=held.outputFiles[0];
  await writeFile(output.path,output.contents);
  await writeFile(resolve(root,"artifacts/api-server/dist/direct-held-private-manifest.json"),JSON.stringify({
    version:"STRATA_HELD_PRIVATE_V1",target:"private-held-owner",build:metadata,
    bundleSha256:createHash("sha256").update(output.contents).digest("hex"),
    executionAuthority:"NONE",activated:false})+"\n");
}
const stem=privateBuild?'direct-owner-private':'direct-review';
await writeFile(resolve(root,'artifacts/api-server/dist',stem+'-manifest.json'),JSON.stringify({version:'STRATA_DIRECT_REVIEW_BUNDLE_V1',
 target:privateBuild?'private-owner':'preflight-only',build:metadata,bundleSha256:createHash('sha256').update(result.outputFiles[0].contents).digest('hex')})+'\n');
console.log(JSON.stringify({component:"direct-review",revision:metadata.revision,
  target:privateBuild?"private-owner":"preflight-only",tree:metadata.tree,
  bundleDigest:createHash("sha256").update(result.outputFiles[0].contents).digest("hex"),
  sourceDigest:metadata.sourceSha256,dirty:metadata.dirty,executionAuthority:"NONE"}));
