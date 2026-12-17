/** Compile only the standalone graph, then strip credentials and block network. */
import {createRequire} from 'node:module';import {mkdtempSync,writeFileSync,rmSync,readFileSync} from 'node:fs';import {tmpdir} from 'node:os';import {resolve,dirname,join,relative} from 'node:path';import {fileURLToPath} from 'node:url';import {spawnSync,execFileSync} from 'node:child_process';
const here=dirname(fileURLToPath(import.meta.url)),root=resolve(here,'../..'),api=resolve(root,'artifacts/api-server'),require=createRequire(join(api,'package.json'));
const {build}=require('esbuild'),mode=process.argv[2];if(!['test','replay'].includes(mode))throw Error('Use test or replay');
if(mode==='replay'&&execFileSync('git',['status','--porcelain'],{cwd:root,encoding:'utf8'}).trim())throw Error('CLEAN_REPLAY_CHECKOUT_REQUIRED');
const temp=mkdtempSync(join(tmpdir(),'strata-final-minute-')),fence=join(temp,'offline.cjs');
writeFileSync(fence,`const deny=()=>{throw Error('OFFLINE_REPLAY_NETWORK_DENIED')};require('node:net').Socket.prototype.connect=deny;for(const n of ['node:http','node:https']){require(n).request=deny;require(n).get=deny;}globalThis.fetch=deny;globalThis.WebSocket=class{constructor(){deny()}};`);
try{
 const entry=join(here,mode==='test'?'study.test.ts':'cli.ts'),out=join(temp,'entry.cjs');
 const result=await build({absWorkingDir:api,entryPoints:[entry],bundle:true,platform:'node',format:'cjs',outfile:out,metafile:true,logLevel:'warning'});
 const allowed=[/^research\/champion-final-minute-20261217\/[a-zA-Z0-9.-]+\.ts$/, /^lib\/v13-strategy\/src\/[a-zA-Z0-9.-]+\.ts$/,
 /^artifacts\/api-server\/src\/lib\/(cfBenchmarksFastReference|cfBenchmarksSettlement|rolloverStrikeDiagnostics|forwardTestCadence)\.ts$/,
 /^artifacts\/api-server\/src\/lib\/strategies\/matchedReplay\/(book|schema)\.ts$/];
 for(const input of Object.keys(result.metafile.inputs)){const p=relative(root,resolve(api,input)).replaceAll('\\','/');if(!allowed.some(x=>x.test(p)))throw Error('Forbidden replay dependency: '+p);}
 const env=Object.fromEntries(['PATH','SystemRoot','SYSTEMROOT','WINDIR','TEMP','TMP','USERPROFILE','HOME','LOCALAPPDATA','APPDATA','COMSPEC'].filter(k=>process.env[k]).map(k=>[k,process.env[k]]));
 env.NODE_ENV='test';env.TZ='UTC';env.STRATA_RESEARCH_SOURCE_COMMIT=execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim();
 const r=spawnSync(process.execPath,['--require',fence,...(mode==='test'?['--test']:[]),out,...process.argv.slice(3)],{cwd:root,env,stdio:'inherit',timeout:180000});
 if(r.error)throw r.error;process.exitCode=r.status??1;
}finally{rmSync(temp,{recursive:true,force:true});}
