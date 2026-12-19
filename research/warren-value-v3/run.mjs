/** Standalone no-network evaluation runner. Secrets are stripped from the
 * child environment and executable inputs are restricted to this version. */
import {createRequire} from 'node:module';import {mkdtempSync,writeFileSync,readFileSync,rmSync,readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';import {dirname,resolve,join,relative} from 'node:path';import {fileURLToPath} from 'node:url';import {spawnSync,execFileSync} from 'node:child_process';
const here=dirname(fileURLToPath(import.meta.url)),root=resolve(here,'../..'),api=join(root,'artifacts/api-server'),core=join(api,'src/lib/warren-value/v3');
const mode=process.argv[2];if(!['test','demo','decide','qualify','replay','inspect'].includes(mode))throw Error('Use test, demo, decide, qualify, replay or inspect. See research/warren-value-v3/README.md.');
const {build}=createRequire(join(api,'package.json'))('esbuild'),dir=mkdtempSync(join(tmpdir(),'warren-value-v3-')),fence=join(dir,'no-network.cjs');
writeFileSync(fence,`const deny=()=>{throw Error('WV3_OFFLINE_NETWORK_DENIED')};require('node:net').Socket.prototype.connect=deny;for(const n of ['node:http','node:https']){require(n).request=deny;require(n).get=deny;}globalThis.fetch=deny;globalThis.WebSocket=class{constructor(){deny()}};`);
try{
 const entries=mode==='test'?readdirSync(core).filter(n=>n.endsWith('.test.ts')&&!n.endsWith('.postgres.test.ts')).map(n=>join(core,n)):[join(here,'cli.ts')];
 const out=join(dir,'out');const result=await build({absWorkingDir:api,entryPoints:entries,bundle:true,platform:'node',format:'cjs',outdir:out,metafile:true,logLevel:'warning'});
 for(const input of Object.keys(result.metafile.inputs)){const name=relative(root,resolve(api,input)).replaceAll('\\','/');
  if(!/^artifacts\/api-server\/src\/lib\/warren-value\/v3\/[a-zA-Z0-9.-]+\.ts$/.test(name)&&!/^research\/warren-value-v3\/[a-zA-Z0-9.-]+\.ts$/.test(name))throw Error('Non-independent module in graph: '+name);
 }
 const env=Object.fromEntries(['PATH','SystemRoot','SYSTEMROOT','WINDIR','TEMP','TMP','USERPROFILE','HOME','LOCALAPPDATA','APPDATA','COMSPEC'].filter(k=>process.env[k]).map(k=>[k,process.env[k]]));
 env.NODE_ENV='test';env.TZ='UTC';env.WV3_NETWORK_FENCED='true';env.WV3_SOURCE_COMMIT=execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim();env.WV3_SOURCE_DIRTY=execFileSync('git',['status','--porcelain'],{cwd:root,encoding:'utf8'}).trim()?'true':'false';
 const files=readdirSync(out).filter(n=>n.endsWith('.js')).sort().map(n=>join(out,n));
 const args=mode==='test'?['--require',fence,'--test','--test-concurrency=1',...files]:['--require',fence,join(out,'cli.js'),mode,...process.argv.slice(3)];
 const r=spawnSync(process.execPath,args,{cwd:api,env,stdio:'inherit',timeout:180000});if(r.error)throw r.error;process.exitCode=r.status??1;
}finally{rmSync(dir,{recursive:true,force:true});}
