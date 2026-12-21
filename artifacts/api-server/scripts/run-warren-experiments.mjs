import {build} from 'esbuild';import {mkdtempSync,rmSync} from 'node:fs';import {tmpdir} from 'node:os';import {join,resolve} from 'node:path';import {spawnSync} from 'node:child_process';
const root=mkdtempSync(join(tmpdir(),'warren-experiment-tests-')),api=process.cwd();
const entries=['src/lib/strata/executionRouterSurface.test.ts','src/lib/strata/routerReleaseIdentity.test.ts','src/lib/strata/warrenExperimentPolicy.test.ts','src/lib/strata/warrenRuntimeBoundary.test.ts','src/lib/strata/warrenPerformance.test.ts','src/lib/strata/warrenPrecisionIsolation.test.ts','src/routes/warrenExperiments.test.ts'];
try{
 await build({entryPoints:entries,bundle:true,platform:'node',format:'cjs',outbase:'src',outdir:root,outExtension:{'.js':'.cjs'},external:['pg-native','express','pino','pino-pretty','pdfjs-dist']});
 const result=spawnSync(process.execPath,['--test',...entries.map(p=>join(root,p.replace(/^src\//,'').replace(/\.ts$/,'.cjs')))],{cwd:api,stdio:'inherit',timeout:120000,
  env:{PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,NODE_ENV:'test',DATABASE_URL:'postgresql://unused:unused@127.0.0.1:1/offline',NODE_PATH:resolve('node_modules')}});
 if(result.status!==0)throw Error('warren_experiment_tests_failed');
}finally{rmSync(root,{recursive:true,force:true});}
