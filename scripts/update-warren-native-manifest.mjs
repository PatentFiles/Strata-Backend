import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const dir='artifacts/api-server/src/lib/warren-execution/v3';
const files=['admission.ts','contracts.ts','native.ts','signedTransport.ts'].map(f=>dir+'/'+f)
 .concat('sql/strata_warren_v3_native_execution.sql').sort();
const sha=s=>createHash('sha256').update(s).digest('hex');
const source=Object.fromEntries(files.map(f=>[f,sha(readFileSync(path.join(root,f),'utf8').replaceAll('\r\n','\n'))]));
const core=JSON.parse(readFileSync(path.join(root,'artifacts/api-server/src/lib/warren-value/v3/manifest.json'),'utf8'));
const version=readFileSync(path.join(root,dir,'contracts.ts'),'utf8').match(/NATIVE_BINDING_VERSION = '([^']+)'/)?.[1];
if(!version)throw Error('native version missing');
const manifest={schema:'WARREN_V3_NATIVE_BINDING_MANIFEST',version,
 implementationSha256:sha(JSON.stringify(source)),source,
 independentCoreImplementationSha256:core.implementationSha256,
 productionComposition:'NOT_INSTALLED',productionMigration:'STAGED_NOT_AUTOMATIC',
 nativeMoneyTables:'EXISTING_V13_ACCOUNT_INTENT_POSITION_EVENT',
 liveActivationReady:false,recordedEvidenceQualified:false,profitabilityEstablished:false};
const file=path.join(root,dir,'manifest.json'),bytes=JSON.stringify(manifest,null,2)+'\n';
if(process.argv[2]==='--write')writeFileSync(file,bytes);
else if(process.argv[2]!=='--check')throw Error('use --check or --write');
else if(readFileSync(file,'utf8').replaceAll('\r\n','\n')!==bytes)throw Error('native manifest differs; review source then explicitly regenerate');
console.log(JSON.stringify({version,implementationSha256:manifest.implementationSha256,liveActivationReady:false}));
