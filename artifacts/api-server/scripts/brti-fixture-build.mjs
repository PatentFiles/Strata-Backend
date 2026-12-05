import {createRequire} from "node:module";
import {dirname, join, resolve} from "node:path";
import {build} from "esbuild";
import {fileURLToPath, pathToFileURL} from "node:url";
const fixture=fileURLToPath(new URL("../src/lib/strata/fixtures/decisionBrti.fixture.ts",import.meta.url));

// Only disposable test bundles substitute the worker-facing wait. Frame parsing,
// entitlement, continuity, receipt provenance and receipt revalidation stay real.
export const brtiFixturePlugin={name:"disposable-brti",setup(builder){
  builder.onResolve({filter:/^\.\.\/brtiDecisionEvents$/},args=>
    args.importer.endsWith("/strata/brtiDecisionFeed.ts")?{path:fixture}:
    args.importer.endsWith("/v13-production/executor.ts")?{path:fileURLToPath(new URL("../src/lib/strata/fixtures/brtiFinalClock.fixture.ts",import.meta.url))}:undefined);
}};
// Deliberately absent from the exported general BRTI plugin and shipping build.
function signedLifecyclePlugin(entry, outfile, fence) {
  const test = /^src\/lib\/strata\/(?:directDispatchTimingReplay|economicDischargeFullCycle|overnightProtectiveSix(?:Durable)?|boundedProtective(?:Reviewed|Durable)(?:Deadline|HeldDeadline|Kill|Stop|Cleanup)|oneSidedProtective(?:Reviewed|Durable)|cooperativeHeld(?:CloseReviewed|CloseDurable|ConservativeRefusal))\.postgres\.test\.ts$/;
  if (!test.test(entry) && entry !== "scripts/brti-entry-signing.postgres.test.mjs") return [];
  if (!fence || resolve(outfile) !== join(dirname(fence),"acceptance.cjs") ||
      process.env.NODE_OPTIONS !== "--require="+fence ||
      typeof createRequire(import.meta.url).cache[fence]?.exports.assertSignedFixture !== "function")
    throw Error("signed_fixture_build_requires_disposable_runner");
  const policy = fileURLToPath(new URL("../src/lib/v13-production/liveEmergencyPolicy.ts",import.meta.url));
  return [{name:"disposable-signed-lifecycle",setup(builder) {
    builder.onLoad({filter:/liveEmergencyPolicy\.ts$/}, args => {
      if (args.path !== policy) return;
      return {contents:`
        export function liveEmergencyPolicyBlockReason() {
          const fence = require.cache[${JSON.stringify(fence)}]?.exports;
          if (!fence) throw Error("signed_fixture_outside_disposable_runner");
          fence.assertSignedFixture();
          return null;
        }`};
    });
  }}];
}
if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url){
  await build({entryPoints:[process.argv[2]],outfile:process.argv[3],bundle:true,
    platform:"node",format:"cjs",plugins:[brtiFixturePlugin,...signedLifecyclePlugin(...process.argv.slice(2))],
    external:["pg-native","pdfjs-dist","pdfjs-dist/*","pino","pino-pretty"]});
}
