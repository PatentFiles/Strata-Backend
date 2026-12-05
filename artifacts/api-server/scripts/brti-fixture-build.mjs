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
if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url){
  await build({entryPoints:[process.argv[2]],outfile:process.argv[3],bundle:true,
    platform:"node",format:"cjs",plugins:[brtiFixturePlugin],
    external:["pg-native","pdfjs-dist","pdfjs-dist/*","pino","pino-pretty"]});
}
