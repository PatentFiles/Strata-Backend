// Maintenance only. No ordinary API listener, account controls or worker.
import {createServer} from 'node:http';
import {once} from 'node:events';
import {Pool} from 'pg';
import {BUILD_PROVENANCE} from './lib/buildProvenance';
import {stoppedSignerConnection} from './lib/strata/stoppedSignerRoute';
import {stoppedRenewalPort,renewalHealthStatus} from '../../../scripts/railway-stopped-renewal.mjs';

async function main(){
 const port=stoppedRenewalPort(process.env,BUILD_PROVENANCE);
 const config=stoppedSignerConnection(process.env);
 let ready=false;
 const server=createServer((req,res)=>{
   res.writeHead(renewalHealthStatus(ready,req.method,req.url),{
     'cache-control':'no-store','connection':'close'
   });
   res.end();
 });
 try{
   server.listen(port,'0.0.0.0');
   await once(server,'listening');
   // Only the confirmed, unique deployment boot can make health green.
   // The existing signer checks platform identity, login and TLS before boot.
   const {runStoppedSignerOnce}=await import('./lib/strata/stoppedSignerHost');
   await runStoppedSignerOnce(()=>new Pool(config),value=>{ready=value});
 }finally{
   ready=false;
   server.close();
   server.closeAllConnections();
 }
}
void main().catch(()=>{
 console.error(JSON.stringify({event:'stopped_renewal_unavailable',execution:'NONE'}));
 process.exitCode=1;
});
