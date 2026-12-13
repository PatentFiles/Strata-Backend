import {Pool} from "pg";
import {once} from "node:events";
import {BUILD_PROVENANCE} from "../lib/buildProvenance";
import {remoteJwks} from "../lib/strata/supabaseAuth";
import {configuration} from "./config";
import {stagedService} from "./stagedService";
import {preflight,reviewApp} from "./service";

declare const __STRATA_PRIVATE_OWNER_BUILD__:boolean;

async function main() {
  const [mode,...extra]=process.argv.slice(2);
  if (extra.length) throw Error();
  const config=configuration(process.env,BUILD_PROVENANCE,mode);
  // The staged one-shot service cannot be turned into a listener by
  // adding a variable or replacing the start command.
  const b=config.scope.binding;
  const privateBuild=typeof __STRATA_PRIVATE_OWNER_BUILD__!=="undefined"&&__STRATA_PRIVATE_OWNER_BUILD__;
  if((mode!=="--preflight"&&!privateBuild)||b.serviceId!==stagedService.serviceId||
      b.projectId!==stagedService.projectId||b.environmentId!==stagedService.environmentId||
      b.authIssuer!==stagedService.authIssuer||BUILD_PROVENANCE?.dirty===true)throw Error();
  const db=new Pool(config.db);
  db.on("error",()=>console.error("direct_review_connection_closed"));
  let serving=false;
  try {
    const check=await preflight(db,config.scope);
    console.info(JSON.stringify({ok:check.ok,reason:check.reason,reviewRecorded:false,executionAuthority:"NONE"}));
    if (!check.ok) { process.exitCode=1; return; }
    if (mode!=="--serve") return;
    const publishable=process.env.STRATA_DIRECT_OWNER_PUBLISHABLE_KEY;
    if(!publishable)throw Error("owner_client_configuration_required");
    const app=reviewApp(db,config.scope,remoteJwks(config.origin),publishable);
    const server=app.listen(config.port,"127.0.0.1");
    await once(server,"listening");
    serving=true;
    const close=()=>server.close(()=>void db.end());
    process.once("SIGINT",close);
    process.once("SIGTERM",close);
  } finally {
    if (!serving) await db.end();
  }
}
main().catch(()=>{
  console.error("direct_review_startup_refused");
  process.exitCode=1;
});
