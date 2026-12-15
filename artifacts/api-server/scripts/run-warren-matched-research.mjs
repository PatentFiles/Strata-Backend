/** Compile and run only the offline research dependency graph. The child gets
 * neither ambient account credentials nor any network access, including local DBs. */
import {build} from 'esbuild';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,resolve,join,relative} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync,execFileSync} from 'node:child_process';
const api=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const root=resolve(api,'../..');
const mode=process.argv[2];
if(!['test','replay','exit-study'].includes(mode))throw Error('Expected test or replay mode');
const temporary=mkdtempSync(join(tmpdir(),'strata-warren-offline-'));
const entries=mode==='test'?[
 'src/lib/strategies/championWarrenResearch.test.ts',
 'src/lib/strategies/matchedReplay/core.test.ts',
 'src/lib/strategies/matchedReplay/exitStudy.test.ts',
 'src/lib/strategies/matchedReplay/engine.test.ts',
]:[mode==='exit-study'?'src/lib/strategies/matchedReplay/exitStudyCli.ts':'src/lib/strategies/matchedReplay/cli.ts'];
const fence=join(temporary,'no-network.cjs');
writeFileSync(fence,`const deny=()=>{throw Error('OFFLINE_RESEARCH_NETWORK_DENIED')};
require('node:net').Socket.prototype.connect=deny;
for(const name of ['node:http','node:https']){const m=require(name);m.request=deny;m.get=deny;}
globalThis.fetch=deny;globalThis.WebSocket=class{constructor(){deny()}};
`);
try{
 const compiled=await build({absWorkingDir:api,entryPoints:entries,bundle:true,platform:'node',format:'cjs',
  outdir:temporary,outbase:'src/lib/strategies',outExtension:{'.js':'.cjs'},metafile:true,logLevel:'warning'});
 const allowed=[
  /^artifacts\/api-server\/src\/lib\/warren-runtime\/v1\/base-strategy\/(?:index|parameters|entryPolicy|release)\.ts$/,
  /^artifacts\/api-server\/src\/lib\/warren-runtime\/v1\/strategies\/warrenBuffett\.ts$/,
  /^artifacts\/api-server\/src\/lib\/strategies\/(?:championWarrenResearch(?:\.test)?|warrenBuffett)\.ts$/,
  /^artifacts\/api-server\/src\/lib\/strategies\/matchedReplay\/[A-Za-z0-9.-]+\.ts$/,
  /^artifacts\/api-server\/src\/lib\/(?:rolloverStrikeDiagnostics|forwardTestCadence)\.ts$/,
  /^lib\/v13-strategy\/src\/[A-Za-z0-9.-]+\.ts$/,
 ];
 for(const input of Object.keys(compiled.metafile.inputs)){
  const path=relative(root,resolve(api,input)).replaceAll('\\','/');
  if(!allowed.some(pattern=>pattern.test(path)))throw Error('Unexpected research runtime dependency: '+path);
 }
 const env=Object.fromEntries(['PATH','SystemRoot','SYSTEMROOT','WINDIR','TEMP','TMP','USERPROFILE','HOME','LOCALAPPDATA','APPDATA','COMSPEC']
  .filter(k=>process.env[k]).map(k=>[k,process.env[k]]));
 env.NODE_ENV='test';env.TZ='UTC';
 env.STRATA_RESEARCH_SOURCE_COMMIT=execFileSync('git',['-C',root,'rev-parse','HEAD'],{encoding:'utf8'}).trim();
 const files=entries.map(e=>join(temporary,relative('src/lib/strategies',e).replace(/\.ts$/,'.cjs')));
 const args=['--require',fence,...(mode==='test'?['--test','--test-concurrency=1',...files]:[files[0],...process.argv.slice(3)])];
 const result=spawnSync(process.execPath,args,{cwd:api,env,stdio:'inherit',timeout:180_000,windowsHide:true});
 if(result.error)throw result.error;
 process.exitCode=result.status??1;
}finally{rmSync(temporary,{recursive:true,force:true});}
