import {build} from 'esbuild';
import {readFileSync,existsSync} from 'node:fs';
import {resolve,dirname,relative,join} from 'node:path';
const api=process.cwd(),repo=resolve(api,'../..'),fork=resolve(api,'src/lib/warren-runtime/v1');
const manifest=JSON.parse(readFileSync(join(fork,'manifest.json'),'utf8'));
const mapping=new Map(manifest.files.filter(f=>f.source).map(f=>[resolve(repo,f.source),resolve(fork,f.path)]));
const allowed=new Set(['src/lib/v13-production/workerContinuousScheduler.test.ts','src/lib/strategies/warrenCommittedRefusal.test.ts','src/lib/strata/ownerHoldToSettlement.postgres.test.ts','src/lib/strata/warrenPriceRetryFullCycle.postgres.test.ts','src/lib/strata/warrenProtectiveLatency.postgres.test.ts','src/lib/v13-production/acceptance.test.ts','src/lib/strata/heldSupervisorDispatch.postgres.test.ts',
 'src/lib/strata/heldSupervisorNoSend.postgres.test.ts','src/lib/strata/heldSupervisorAmbiguous.postgres.test.ts',
 'src/lib/strata/ownerFeeEmergencyExitSignedDispatch.test.ts','src/lib/strategies/ownerBotSelection.postgres.test.ts',
 'src/lib/strata/economicDischargeFullCycle.postgres.test.ts','src/lib/strata/workerUncertainOrderGate.postgres.test.ts']);
const entry=process.argv[2],out=process.argv[3];if(!allowed.has(entry)||!out)throw Error('explicit_warren_test_case_required');
const mapped=new Set();
await build({entryPoints:[entry],bundle:true,platform:'node',format:'cjs',outfile:out,
 external:['pg-native','pdfjs-dist','pdfjs-dist/*','pino','pino-pretty'],
 plugins:[{name:'test-frozen-warren-only',setup(b){b.onResolve({filter:/.*/},args=>{
  // Only rewrite test/fixture imports. Runtime imports inside the actual fork
  // retain their real graph, including the explicit shared platform bridges.
  if(!/\.(test|fixture)\.[cm]?[jt]s$/.test(args.importer))return;
  let file;
  if(args.path==='@workspace/v13-strategy')file=resolve(repo,'lib/v13-strategy/src/index.ts');
  else if(args.path.startsWith('.')){const r=resolve(args.resolveDir,args.path);file=[r,r+'.ts',join(r,'index.ts')].find(x=>existsSync(x));}
  const replacement=file&&mapping.get(file);if(replacement){mapped.add(relative(fork,replacement));return {path:replacement};}
 });}}]});
if(mapped.size===0)throw Error('no_frozen_runtime_tested');
console.log('WARREN_FROZEN_TEST_GRAPH',JSON.stringify({entry,replacedRuntimeImports:mapped.size,baseline:manifest.baseline}));
