// Offline from repository root with frozen dependencies. Only build private
// test outputs. Exclude unrelated diagnostics that pull database singletons.
const {createRequire}=require('node:module');
const path=require('node:path');
const {writeFileSync}=require('node:fs');
const esbuild=createRequire(path.resolve('artifacts/api-server/package.json'))('esbuild');
const outdir=process.argv[2];
if(!outdir||process.argv.length!==3)throw Error('private_output_required');
const unrelated={
 './entrySizingDiagnostics':'isEntrySizingDiagnostics',
 './finalComparisonDiagnostics':'isFinalComparisonDiagnostics',
 '../strata/feeAuthorityTiming':'isFeeAuthorityTiming'
};
const plugin={name:'offline-unreachable-diagnostics',setup(build){
 build.onResolve({filter:/.*/},args=>{
   if(args.importer.endsWith('/v13-production/liveDecisionAnalytics.ts')&&args.path==='./telemetryWriterPool')
     return {path:'telemetry',namespace:'unreachable'};
   if(args.importer.endsWith('/strata/committedPublicMetadata.ts')&&args.path==='./publicMetadataReadRateLimit')
     return {path:'beginPublicMetadataRead',namespace:'unreachable'};
   if(args.importer.endsWith('/v13-production/stageTiming.ts')&&Object.hasOwn(unrelated,args.path))
     return {path:unrelated[args.path],namespace:'unreachable'};
 });
 build.onLoad({filter:/.*/,namespace:'unreachable'},args=>({
   contents:args.path==='telemetry'?
    "function refuse(){throw Error('database_disabled')} export {refuse as dedicatedTelemetryPool,refuse as closeTelemetryPool}":
    "export function "+args.path+"(){throw Error('unrelated_diagnostic_reached')}"
 }));
}};
esbuild.build({
 entryPoints:['gated-stdin.ts','afterGate.test.ts','capture.test.mjs'].map(name=>path.join(__dirname,name)),
 alias:{'@workspace/v13-strategy':'./lib/v13-strategy/src/index.ts'},plugins:[plugin],
 platform:'node',bundle:true,outdir,outExtension:{'.js':'.cjs'},metafile:true
}).then(({metafile})=>{
 for(const {imports} of Object.values(metafile.outputs)){
   if(imports.some(i=>i.external&&!['node:crypto','node:fs','node:assert/strict','node:test',
     'node:perf_hooks','node:async_hooks'].includes(i.path)))throw Error('unexpected_runtime_import');
 }
 writeFileSync(path.join(outdir,'imports.json'),JSON.stringify(metafile));
}).catch(()=>{process.exitCode=1;});
