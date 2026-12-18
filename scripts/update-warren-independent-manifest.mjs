/** Explicit source review tool. --check verifies identity; --write updates
 * reviewed hashes and intentionally invalidates prior evaluation artifacts. */
import {readFileSync,writeFileSync,readdirSync} from 'node:fs';import {createHash} from 'node:crypto';import {resolve,dirname} from 'node:path';import {fileURLToPath} from 'node:url';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..'),core=resolve(root,'artifacts/api-server/src/lib/warren-value/v3');
const mode=process.argv[2];if(!['--check','--write'].includes(mode))throw Error('Use --check or explicit --write');
const normalize=s=>s.replaceAll('\r\n','\n'),hash=s=>createHash('sha256').update(s).digest('hex');
const source=readdirSync(core).filter(n=>n.endsWith('.ts')&&!n.includes('.test')&&n!=='implementation.ts').sort().map(path=>({path,sha256:hash(normalize(readFileSync(resolve(core,path),'utf8')))}));
const implementationSha256=hash(JSON.stringify(source));
const implementation=`/** Generated identity of every independent production-source module (excluding\n * this generated constant and test fixtures). Source changes invalidate model\n * qualification artifacts even when the parameter version is unchanged. */\nexport const IMPLEMENTATION_SHA256='${implementationSha256}';\n`;
const spec=readFileSync(resolve(core,'spec.ts'),'utf8'),version=spec.match(/version:'(\d+\.\d+\.\d+)'/)?.[1];if(!version)throw Error('Version must be explicit');
const files=[...source,{path:'implementation.ts',sha256:hash(implementation)}].sort((a,b)=>a.path.localeCompare(b.path));
const manifest={version:'WARREN_INDEPENDENT_SOURCE_MANIFEST_V3',strategyId:'warren-independent-value-v3',semanticVersion:version,implementationSha256,
 financialAuthority:'NONE',nativeLiveBinding:'NOT_IMPLEMENTED',baselineBackendCommit:'555b9ae18a989ac5fe314f54d893c63bd1ef8af7',files,sharedStrategyDependencies:[],allowedExternalPackages:['node:crypto','node:fs']};
const text=JSON.stringify(manifest,null,2)+'\n';
if(mode==='--write'){writeFileSync(resolve(core,'implementation.ts'),implementation);writeFileSync(resolve(core,'manifest.json'),text);}
else if(normalize(readFileSync(resolve(core,'implementation.ts'),'utf8'))!==implementation||normalize(readFileSync(resolve(core,'manifest.json'),'utf8'))!==text)throw Error('Independent source identity differs; review and explicitly regenerate manifest');
console.log(JSON.stringify({mode,strategy:manifest.strategyId,version,implementationSha256,files:files.length,executionAuthority:'NONE'}));
