import {readFileSync} from "node:fs";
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
  const additionalEntries = [
    "scripts/brti-entry-signing.postgres.test.mjs",
    "src/lib/v13-production/acceptance.test.ts",
    "src/lib/v13-production/intentTriggerSemantics.postgres.test.ts",
    "src/lib/strata/personalExecution.integration.test.ts",
    // These three entry points import and register the personal execution suite.
    "src/lib/strata/stopApplicationInterleavings.postgres.test.ts",
    "src/lib/strata/killSafetyControl.postgres.test.ts",
    "src/lib/strata/poolCheckoutExecutor.integration.test.ts",
    "src/lib/strata/directPriceRetryFullCycle.postgres.test.ts",
    "src/lib/strata/coordinatedHeldClaimCrashRecovery.process.postgres.test.ts",
    "src/lib/strata/coordinatedHeldClaimRecovery.process.postgres.test.ts",
    "src/lib/strata/coordinatedHeldHandoff.postgres.test.ts",
    "src/lib/strata/coordinatedHeldHandoffDurable.local.postgres.test.ts",
    "src/lib/strata/coordinatedHeldReclaim.postgres.test.ts",
    "src/lib/strata/coordinatedHeldTransferRecovery.process.postgres.test.ts",
    "src/lib/strata/heldSupervisorAmbiguous.postgres.test.ts",
    "src/lib/strata/heldSupervisorDispatch.postgres.test.ts",
    "src/lib/strata/heldSupervisorNoSend.postgres.test.ts",
    "src/lib/strata/restrictedCombinedRevocation.postgres.test.ts",
    "src/lib/strata/restrictedPlatformVault.postgres.test.ts",
    "src/lib/strata/restrictedCombinedSuccessor.postgres.test.ts",
    "src/lib/strata/restrictedProtectiveAmbiguous.postgres.test.ts",
    "src/lib/strata/restrictedProtectiveDispatch.postgres.test.ts",
    "src/lib/strata/restrictedProtectiveNoSend.postgres.test.ts",
    "src/lib/strata/walletAccountingAfterDischarge.postgres.test.ts",
    "src/lib/strata/walletSuccessorRecovery.postgres.test.ts",
  ];
  if (!test.test(entry) && !additionalEntries.includes(entry)) return [];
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
  if(process.argv[2]==="src/lib/paperWorkerProcess.postgres.test.ts"){
    const [, , , outfile, fence]=process.argv;
    if(!fence || resolve(outfile)!==join(dirname(fence),"acceptance.cjs") ||
       process.env.NODE_OPTIONS!=="--require="+fence || !createRequire(import.meta.url).cache[fence]?.exports.assertPaperFixture)
      throw Error("paper_fixture_requires_disposable_runner");
    const entry=fileURLToPath(new URL("../src/paperWorkerMain.ts",import.meta.url));
    const guard='throw new Error("paper_authenticated_brti_relay_unconfigured");';
    const source=readFileSync(entry,"utf8");
    if(source.split(guard).length!==2)throw Error("paper_relay_boundary_changed");
    await build({stdin:{contents:'import {installDecisionBrtiFixture} from "./lib/strata/fixtures/decisionBrti.fixture";\n'+
      source.replace(guard,`require.cache[${JSON.stringify(fence)}].exports.assertPaperFixture();
        installDecisionBrtiFixture(async()=>({price:"60000"}));`),
      loader:"ts",resolveDir:dirname(entry)},outfile:join(dirname(fence),"paper-fixture.cjs"),
      platform:"node",format:"cjs",bundle:true,plugins:[brtiFixturePlugin],external:["pg-native","pino","pino-pretty","pdfjs-dist"]});
  }
  await build({entryPoints:[process.argv[2]],outfile:process.argv[3],bundle:true,
    platform:"node",format:"cjs",plugins:[brtiFixturePlugin,...signedLifecyclePlugin(...process.argv.slice(2))],
    external:["pg-native","pdfjs-dist","pdfjs-dist/*","pino","pino-pretty"]});
}
