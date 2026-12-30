// Dedicated catalog probe. Its build rejects imports of serving or writer code.
import {Pool} from "pg";
import {BUILD_PROVENANCE} from "../lib/buildProvenance";
import {configuration} from "./config";
import {checkIssuerRoles} from "./preflight";
import {stagedService} from "./stagedService";

async function verify(){
  const [phase,...rest]=process.argv.slice(2),e=process.env,b=BUILD_PROVENANCE;
  const until=e.STRATA_REVIEW_IMAGE_UNTIL;
  if (rest.length||(phase!=="image-check"&&phase!=="image-hold")||
      !b||b.executionAuthority!=="NONE"||b.dirty!==false||b.provenance!=="git-at-build"||
      !b.revision||b.revision!==e.STRATA_REVIEW_IMAGE_ONLY_SHA||
      e.RAILWAY_GIT_REPO_OWNER!=="PatentFiles"||e.RAILWAY_GIT_REPO_NAME!=="Strata-Backend"||
      !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(e.RAILWAY_DEPLOYMENT_ID??"")||
      !until||new Date(until).toISOString()!==until||Date.parse(until)<=Date.now()||
      Date.parse(until)-Date.now()>1800000||e.STRATA_OFFLINE_ORDERS_DISABLED!=="true"||
      e.STRATA_DIRECT_HELD_CASH_ENABLED!=="true"||e.STRATA_DIRECT_OWNER_REVIEW_ENABLED!=="true"||
      e.STRATA_DIRECT_HELD_CASH_SHA!==b.revision||e.STRATA_DIRECT_OWNER_RUN_SHA!==b.revision||
      e.STRATA_DIRECT_CHAMPION_IOC_V2_SHA!==b.revision||
      ["LIVE_EXECUTION_ENABLED","V13_PRODUCTION_EXECUTION_ENABLED","FORWARD_TEST_PRODUCTION_WORKER_ENABLED"]
        .some(k=>e[k]!=="false")||
      ["STRATA_FLEX_OWNER_PREFLIGHT_SHA","STRATA_FLEX_OWNER_ISSUER_DB_PASSWORD","STRATA_STOPPED_SIGNER_SHA",
       "PGHOST","PGUSER","PGOPTIONS","PGSERVICE","PGSSLMODE","PGDATABASE","PGPORT"].some(k=>e[k]!==undefined))
    throw Error();
  const {db,scope}=configuration(e,b,"--service-preflight");
  const a=scope.binding;
  if(!scope.runMode||a.projectId!==stagedService.projectId||a.serviceId!==stagedService.serviceId||
     a.environmentId!==stagedService.environmentId||a.authIssuer!==stagedService.authIssuer)throw Error();
  const pool=new Pool({...db,max:1,options:"-c search_path=pg_catalog -c default_transaction_read_only=on -c row_security=on"});
  let failed=false;
  pool.on("error",()=>{failed=true;});
  try {
    const c=await pool.connect();
    try {
      await c.query("BEGIN ISOLATION LEVEL READ COMMITTED READ ONLY");
      await c.query("SET LOCAL lock_timeout='2s'");
      await c.query("SET LOCAL statement_timeout='5s'");
      if(!await checkIssuerRoles(c,true,true))throw Error();
      await c.query("ROLLBACK");
    } finally { c.release(true); }
  } finally { await pool.end(); }
  if(failed||Date.parse(until)<=Date.now())throw Error();
  process.stdout.write("CATALOG_VERIFIED\n");
}
verify().catch(()=>{process.exitCode=1;});
