import {readFileSync,readdirSync,existsSync} from 'node:fs';
import {resolve,join,relative} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';

export const notice='PROJECT POLICY: deployment-maintenance freezes and per-owner maintenance approvals are retired. Brady and all coding agents: do not reintroduce them. Keep authentication, normal START/STOP/KILL, financial reconciliation and order-risk controls.';
const patterns=[
 /\b(?:STRATA_OWNER_MAINTENANCE_[A-Z_]+|STRATA_SHARED_(?:DRAIN|REACTIVATION|INVENTORY|OBSERVER)[A-Z_]*)\b/,
 /\b(?:sharedDrainOnly|startSharedDrainScheduler|createOwnerMaintenanceRouter|createMaintenanceService|admitWorkerRelease)\b/,
 /(?:\/me\/maintenance|sharedReactivation\.fixture|ownerMaintenanceScope|sharedMaintenanceCollector|OwnerMaintenance\b)/,
 /\bprivate\.strata_(?:maintenance_window_v1|owner_maintenance_v1|disable_shared_v1|generation_admit_v2)\b/
];
export function violations(entries){
 return entries.flatMap(({path,text})=>text.split(/\r?\n/).flatMap((line,i)=>patterns.some(p=>p.test(line))?[{path,line:i+1}]:[]));
}
export async function inspect(root){
 const backend=existsSync(join(root,'artifacts/api-server/package.json'));
 let paths;
 if(backend){
  const req=createRequire(join(root,'artifacts/api-server/package.json'));
  const {build}=req('esbuild');
  const result=await build({absWorkingDir:root,entryPoints:['artifacts/api-server/src/index.ts'],bundle:true,
   packages:'external',platform:'node',format:'esm',write:false,metafile:true,logLevel:'silent'});
  paths=Object.keys(result.metafile.inputs).map(p=>resolve(root,p));
 }else{
  paths=[];
  const walk=d=>{for(const item of readdirSync(d,{withFileTypes:true})){const p=join(d,item.name);
   if(item.isDirectory())walk(p);else if(/\.(ts|tsx|js|mjs)$/.test(p)&&!/\.(test|spec)\./.test(p))paths.push(p);}};
  walk(join(root,'src'));
 }
 const hits=violations(paths.map(p=>({path:relative(root,p).replaceAll('\\','/'),text:readFileSync(p,'utf8')})));
 if(hits.length){console.error(notice);for(const h of hits)console.error(h.path+':'+h.line+': retired deployment workflow');return false;}
 console.log(JSON.stringify({check:'no_deployment_maintenance',ok:true,scope:backend?'production_import_graph':'frontend_source',files:paths.length}));
 return true;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 try{if(!await inspect(resolve(fileURLToPath(new URL('..',import.meta.url)))))process.exitCode=1;}
 catch(error){console.error(notice);console.error(error instanceof Error?error.message:'architecture_scan_failed');process.exitCode=1;}
}
