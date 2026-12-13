import {Pool} from "pg";
import {once} from "node:events";
import {BUILD_PROVENANCE} from "../lib/buildProvenance";
import {remoteJwks} from "../lib/strata/supabaseAuth";
import {configuration} from "./config";
import {preflight,reviewApp} from "./service";

async function main() {
  const [mode,...extra]=process.argv.slice(2);
  if (extra.length) throw Error();
  const config=configuration(process.env,BUILD_PROVENANCE,mode);
  const db=new Pool(config.db);
  db.on("error",()=>console.error("direct_review_connection_closed"));
  let serving=false;
  try {
    const check=await preflight(db,config.scope);
    console.info(JSON.stringify({ok:check.ok,reason:check.reason,reviewRecorded:false,executionAuthority:"NONE"}));
    if (!check.ok) { process.exitCode=1; return; }
    if (mode!=="--serve") return;
    const app=reviewApp(db,config.scope,remoteJwks(config.origin));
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
