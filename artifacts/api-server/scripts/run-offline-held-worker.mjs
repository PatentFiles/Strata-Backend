import {build} from "esbuild";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {spawnSync} from "node:child_process";

// These fixed tests provide in-memory ledger, transport and scheduler ports.
const api=fileURLToPath(new URL("../",import.meta.url));
const entries=new Map([
  ["workerProtectiveRecovery","v13-production"],["heldSessionSchedulerIntegration","v13-production"],
  ["producerWorkerRecoveryReplay","v13-production"],["entryGateBlockAudit","v13-production"],
  ["personalExecution","strata"],["personalExchangeReadCoverage","strata"],
]);
const selected=process.argv.slice(2);
if (!selected.length || selected.some(name=>!entries.has(name))) throw Error("unsupported_offline_worker_test");
const root=mkdtempSync(join(tmpdir(),"strata-held-worker-"));
const fence=join(root,"offline.cjs");
const db="postgresql://unused@127.0.0.1:1/unused";
try {
  for(const name of selected) {
    const file=join(root,name+".cjs");
    writeFileSync(fence,`
      const deny=()=>{ throw Error("offline_worker_io_forbidden"); };
      const net=require("node:net");
      net.Socket.prototype.connect=deny;
      require("node:dgram").createSocket=deny;
      require("node:tls").connect=deny;
      for(const transport of [require("node:http"),require("node:https")]){
        transport.get=deny; transport.request=deny;
      }
      globalThis.fetch=deny;
      module.exports.assertOffline=()=>{
        if(process.argv[1]!==${JSON.stringify(file)} || process.env.DATABASE_URL!==${JSON.stringify(db)} ||
           net.Socket.prototype.connect!==deny || globalThis.fetch!==deny) throw Error("offline_worker_fence_missing");
      };`);
    const policy=join(api,"src/lib/v13-production/liveEmergencyPolicy.ts");
    await build({entryPoints:[join(api,"src/lib",entries.get(name),name+".test.ts")],outfile:file,bundle:true,
      platform:"node",format:"cjs",external:["pg-native","pino","pino-pretty","pdfjs-dist"],
      plugins:[{name:"offline-held-worker",setup(b){
        b.onLoad({filter:/liveEmergencyPolicy\.ts$/},args=>{
          if(args.path!==policy)return;
          return {contents:`export function liveEmergencyPolicyBlockReason(){
            require.cache[${JSON.stringify(fence)}].exports.assertOffline();return null;
          }`};
        });
      }}]});
    const child=spawnSync(process.execPath,["--require",fence,"--test",file],{cwd:api,stdio:"inherit",timeout:90000,
      env:{NODE_ENV:"test",NODE_PATH:join(api,"node_modules"),DATABASE_URL:db}});
    if(child.error)throw child.error;
    if(child.status!==0)throw Error("offline_held_worker_failed:"+name);
  }
}finally{rmSync(root,{recursive:true,force:true});}
