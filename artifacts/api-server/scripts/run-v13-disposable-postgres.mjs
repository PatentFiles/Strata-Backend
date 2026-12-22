import {randomBytes} from "node:crypto";
import { mkdtempSync, readdirSync, existsSync, rmSync, writeFileSync, appendFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve, delimiter } from "node:path";
import { spawnSync } from "node:child_process";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";

// Never read ambient DATABASE_URL, Kalshi secrets, or runtime account settings.
// A new cluster/database and credential-stripped child exist only for this run.
const api = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const warrenIsolation=process.argv[2]==='--warren-runtime-isolation';
const warrenCases={continuous:'src/lib/v13-production/workerContinuousScheduler.test.ts',committed_refusal:'src/lib/strategies/warrenCommittedRefusal.test.ts',settlement:'src/lib/strata/ownerHoldToSettlement.postgres.test.ts',price_retry:'src/lib/strata/warrenPriceRetryFullCycle.postgres.test.ts',latency:'src/lib/strata/warrenProtectiveLatency.postgres.test.ts',ledger:'src/lib/v13-production/acceptance.test.ts',
 partial:'src/lib/strata/heldSupervisorDispatch.postgres.test.ts',
 no_send:'src/lib/strata/heldSupervisorNoSend.postgres.test.ts',
 ambiguous:'src/lib/strata/heldSupervisorAmbiguous.postgres.test.ts',
 signed:'src/lib/strata/ownerFeeEmergencyExitSignedDispatch.test.ts',
 selection:'src/lib/strategies/ownerBotSelection.postgres.test.ts',
 cycle:'src/lib/strata/economicDischargeFullCycle.postgres.test.ts',
 uncertainty:'src/lib/strata/workerUncertainOrderGate.postgres.test.ts'};
const warrenLatencyModes=['durable','reviewed','slow','database','expiry'];
if(warrenIsolation&&(!Object.hasOwn(warrenCases,process.argv[3])||
 (process.argv[3]==='latency'?process.argv.length>5||!warrenLatencyModes.includes(process.argv[4]??'durable'):process.argv.length!==4)))
 throw Error('unknown_warren_isolation_case');
const rounding = process.argv[2] === "--rounding-authority";
const provisioning=process.argv[2]==="src/direct-review/provision.postgres.test.ts";
const savedClass=process.argv[2]==='src/direct-review/savedClassRun.postgres.test.ts';
const ownerBrowser=process.argv[2]==="src/direct-review/ownerClient.test.ts";
const directReview = ownerBrowser||provisioning||["src/routes/directRoundingReview.postgres.test.ts",
  "src/direct-review/trust.postgres.test.ts","src/direct-review/owner.postgres.test.ts"].includes(process.argv[2]);
const auditCursor = process.argv[2] === "--audit-cursor";
const renewal = process.argv[2] === "--renewal";
const recovery = ["--recovery","--settled-cash-recovery"].includes(process.argv[2]);
const stoppedCashDiagnostic = process.argv[2] === "--stopped-cash-diagnostic";
const liveHistory = process.argv[2] === "--live-decision-history";
const telemetryArchive = process.argv[2] === "--telemetry-archive";
const telemetryFkIsolation = process.argv[2] === "--telemetry-fk-isolation";
const restore = process.argv[2] === "--restore";
const fullSuite = process.argv[2] === "--full-suite";
const user = fullSuite ? "postgres" : provisioning ? "supabase_admin" : "v13_test";
const candidates = [...(process.env.PATH ?? "").split(delimiter).filter(Boolean),
  "/usr/lib/postgresql/16/bin", "/usr/lib/postgresql/17/bin", "/usr/lib/postgresql/15/bin"];
const executable = (directory, name) => {
  const direct = join(directory, name);
  if (existsSync(direct)) return direct;
  const windows = `${direct}.exe`;
  return process.platform === "win32" && existsSync(windows) ? windows : null;
};
const available = p => executable(p, "initdb") !== null && executable(p, "pg_ctl") !== null;
// Prefer installed tools; enumerating a large Nix store can stall before initdb.
if (!candidates.some(available) && existsSync("/nix/store")) candidates.push(...readdirSync("/nix/store")
  .filter(n => /-postgresql-16\./.test(n)).map(n => `/nix/store/${n}/bin`));
const bin = candidates.find(available);
if (!bin) throw new Error("PostgreSQL binaries required; no connected-database fallback exists");
const root = mkdtempSync(join(tmpdir(), "v13-disposable-"));
const server = createServer();
await new Promise((resolve, reject) => { server.once("error", reject); server.listen(fullSuite ? 5432 : 0, "127.0.0.1", resolve); });
const port = server.address().port;
await new Promise(resolve => server.close(resolve));
const db = fullSuite ? "v13_ci" : `${renewal ? "renewal" : restore ? "restore" : recovery ? "recovery" : "v13"}_disposable_${Date.now()}`;
const url = `postgresql://${user}@127.0.0.1:${port}/${db}`;
const fence = join(root, "offline-network-fence.cjs");
writeFileSync(fence, `
const net = require("node:net");
const connect = net.Socket.prototype.connect;
const local = h => ["127.0.0.1", "::1", "[::1]", "localhost"].includes(h);
net.Socket.prototype.connect = function(...args) {
  let o = args[0]; if (Array.isArray(o)) o = o[0];
  const host = (typeof o === "object" && o !== null ? o.host || o.hostname : null)
    || (typeof args[1] === "string" ? args[1] : "localhost");
  if (!local(host)) throw Error("offline_external_socket_denied");
  return connect.apply(this, args);
};
const realFetch = globalThis.fetch;
globalThis.fetch = (...args) => {
  const u = new URL(typeof args[0] === "string" || args[0] instanceof URL ? args[0] : args[0].url);
  if (!local(u.hostname)) throw Error("offline_external_fetch_denied");
  return realFetch(...args);
};
`);
const env = { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: "test",
  ...Object.fromEntries(['SystemRoot','SYSTEMROOT','WINDIR','TEMP','TMP','USERPROFILE','LOCALAPPDATA','APPDATA','COMSPEC']
    .filter(key=>process.env[key]).map(key=>[key,process.env[key]])),
  // Avoid host timezone autodetection during initdb in restricted containers.
  TZ: "UTC", PGTZ: "UTC",
  STRATA_FINAL_PUBLIC_METADATA_PREFETCH_ENABLED: process.env.STRATA_FINAL_PUBLIC_METADATA_PREFETCH_ENABLED,
  STRATA_PUBLIC_METADATA_PREFETCH_ENABLED: process.env.STRATA_PUBLIC_METADATA_PREFETCH_ENABLED,
  NODE_OPTIONS: `--require=${fence}`,
  PGOPTIONS: "-c statement_timeout=30000 -c lock_timeout=10000",
  MICRO_LIVE_TEST_TIMEOUT_MS: "45000",
  NODE_PATH: join(api, "node_modules"),
  DATABASE_URL: url, V13_DISPOSABLE_DATABASE_URL: url,
  ...(fullSuite ? {V13_FULL_DISPOSABLE_DATABASE_URL:url} : {}),
  ...(process.argv[2] === "src/lib/strata/kalshiBalanceQuota.test.ts"
    ? {V13_BALANCE_QUOTA_NATIVE_FIXTURE_URL:url} : {}),
  ...(recovery ? {V13_RECOVERY_DISPOSABLE_URL:url} : {}),
  ...(restore ? {V13_RESTORE_DISPOSABLE_URL:url} : {}),
  ...(renewal ? {V13_RENEWAL_DISPOSABLE_URL:url} : {}) };
const ownerChain=process.argv[2]==='src/lib/strata/flexShadow.postgres.test.ts'&&process.argv[3]!==undefined;
if(ownerChain){
 if(process.argv.length!==4||!['--owner-chain-2001','--owner-chain-2503','--owner-chain-limited-2001','--owner-chain-lost-2503','--owner-chain-expired-2001'].includes(process.argv[3]))throw Error('isolated_owner_chain_arguments');
 env.STRATA_TEST_EXPIRED_RECEIPT=String(process.argv[3]==='--owner-chain-expired-2001');
 env.STRATA_TEST_LOST_CONFIRM=String(process.argv[3]==='--owner-chain-lost-2503');
 env.STRATA_TEST_LIMITED_BUDGET=String(process.argv[3].includes("limited-"));
 env.STRATA_TEST_OWNER_CHAIN_CENTS=process.argv[3].slice(-4);
 env.STRATA_OFFLINE_ORDERS_DISABLED='true';
 env.LIVE_EXECUTION_ENABLED=env.V13_PRODUCTION_EXECUTION_ENABLED=env.FORWARD_TEST_PRODUCTION_WORKER_ENABLED='false';
}
const committedRecross=process.argv[2]==='src/lib/strata/flexRecrossShadow.postgres.test.ts';
if(committedRecross){
  if(process.argv.length!==3)throw Error('isolated_recross_arguments');
  env.STRATA_TEST_COMMITTED_RECROSS='committed_v1';
  env.STRATA_OFFLINE_ORDERS_DISABLED='true';
  env.LIVE_EXECUTION_ENABLED=env.V13_PRODUCTION_EXECUTION_ENABLED=env.FORWARD_TEST_PRODUCTION_WORKER_ENABLED='false';
}
const stoppedRepair=process.argv[2]==='src/routes/championStoppedRepair.postgres.test.ts';
const retirementManaged=process.argv[2]==='src/routes/retiredMaintenanceManaged.postgres.test.ts';
const maintenanceRetirement=retirementManaged||process.argv[2]==='src/routes/retiredMaintenance.postgres.test.ts';
if(maintenanceRetirement||stoppedRepair){
 env.STRATA_OFFLINE_ORDERS_DISABLED=env.STRATA_RESTRICTED_RUNTIME_AUTH='true';
 env.LIVE_EXECUTION_ENABLED=env.V13_PRODUCTION_EXECUTION_ENABLED=env.FORWARD_TEST_PRODUCTION_WORKER_ENABLED='false';
}
if(/^--managed-/.test(process.argv[2]??'')||/\/(ownerMaintenance|sharedDisable|sharedReactivation|managedRelease)(\.|\/)/.test(process.argv[2]??''))
 throw Error('deployment_maintenance_retired_use_normal_account_controls');
const generationFixture=process.argv[2]==="src/routes/sharedReactivation.postgres.test.ts";
const handoff=/^--managed-handoff-(success|disconnect|commit|expiry|relay|relay-uncertain)$/.exec(process.argv[2]??"")?.[1];
const schedulerOnly=!!handoff||process.argv[2]==="--managed-scheduler";
if(handoff)env.STRATA_DISPOSABLE_HANDOFF=handoff;
const managedRelease=schedulerOnly||process.argv[2]==="src/routes/managedRelease.postgres.test.ts";
const sharedDisable=managedRelease||generationFixture||process.argv[2]==="src/routes/sharedDisable.postgres.test.ts";
if(schedulerOnly){
  env.STRATA_SHARED_DRAIN_ENABLED=env.STRATA_SCHEDULER_DISPOSABLE_ONLY="true";
  env.STRATA_DISPOSABLE_SCHEDULER_DIR=root;
}
if(generationFixture){
  // Synthetic identities belong only to the disposable test bundle.
  env.STRATA_SHARED_REACTIVATION_SHA=env.RAILWAY_GIT_COMMIT_SHA="2".repeat(40);
}
if(sharedDisable){
  if(process.argv.length!==3)throw Error("unexpected_shared_disable_arguments");
  env.STRATA_OFFLINE_ORDERS_DISABLED=env.STRATA_RESTRICTED_RUNTIME_AUTH="true";
  env.LIVE_EXECUTION_ENABLED=env.V13_PRODUCTION_EXECUTION_ENABLED=env.FORWARD_TEST_PRODUCTION_WORKER_ENABLED="false";
}
if(warrenIsolation&&process.argv[3]==='latency')env.STRATA_DISPOSABLE_WARREN_LATENCY_CASE=process.argv[4]??'durable';
if(['src/lib/strata/nativeTerminalZero.postgres.test.ts',
    'src/lib/strata/directNativeCombined.postgres.test.ts'].includes(process.argv[2])){
  const mode=process.argv[3];
  if(!['reviewed','durable'].includes(mode))throw Error('expected native fee mode');
  if(process.argv[2]==='src/lib/strata/directNativeCombined.postgres.test.ts'){
    const sha=process.argv[4];
    if(!sha||!/^[a-f0-9]{40}$/.test(sha))throw Error('expected exact combined review revision');
    env.STRATA_COMBINED_FIXTURE_SHA=sha;
    if(process.argv[5]==="controlled-run")env.STRATA_TEST_CONTROLLED_RUN="true";
    if(process.argv[5]==="controlled-run"&&/^brti-(incident|fixed|slow|gap|price|lease|credential|reserve|stop|unknown|late|fast|off)$/.test(process.argv[6]??"")){
      env.LIVE_EXECUTION_ENABLED=env.V13_PRODUCTION_EXECUTION_ENABLED=env.FORWARD_TEST_PRODUCTION_WORKER_ENABLED="false";
      env.STRATA_DISPOSABLE_BRTI_CASE=process.argv[6].slice(5);
      const profile=/^class-(49|50|50R|50N|52|53)-(4[5-9]|5[0-4])(?:-(tail|double|guards))?$/.exec(process.argv[7]??"");
      if(profile){
        if(process.argv.length!==8)throw Error("unexpected class argument");
        const [,signal,ask,stress]=profile;
        if(stress&&!(mode==="reviewed"&&signal==="49"&&ask==="47"&&
          ((stress==="double"&&process.argv[6]==="brti-late")||
           (stress==="tail"&&process.argv[6]==="brti-incident")||
           (stress==="guards"&&process.argv[6]==="brti-fast"))))throw Error("invalid class stress mode");
        env.STRATA_FIXTURE_FINAL_CENTS=ask;
        env.STRATA_FIXTURE_SIGNAL_CENTS=signal.slice(0,2);
        env.STRATA_FIXTURE_CLASS_VARIANT=signal;
        if(stress)env.STRATA_FIXTURE_CLASS_STRESS=stress;
      }else if(process.argv[7]!==undefined){
        if(process.argv[7]!=="baseline"||!["incident","fixed","slow","gap"].includes(env.STRATA_DISPOSABLE_BRTI_CASE))
          throw Error("unexpected baseline comparison");
        env.STRATA_DISPOSABLE_BRTI_BASELINE="true";
      }
    }else if(process.argv[5]==="controlled-run"&&/^class-refusal-(yes|no|off|late|pressure)$/.test(process.argv[6])&&process.argv.length===7){
      env.LIVE_EXECUTION_ENABLED=env.V13_PRODUCTION_EXECUTION_ENABLED=env.FORWARD_TEST_PRODUCTION_WORKER_ENABLED="false";
      env.STRATA_FIXTURE_CLASS_VARIANT=process.argv[6];
      const pressure=process.argv[6]==="class-refusal-pressure";
      const late=process.argv[6]==="class-refusal-late";
      if((pressure||late)&&mode!=="reviewed")throw Error("expected reviewed mode");
      if(pressure)env.STRATA_FIXTURE_CLASS_STRESS="tail";
      env.STRATA_DISPOSABLE_BRTI_CASE=process.argv[6]==="class-refusal-no"?"unknown":late?"late":"fast";
      env.STRATA_FIXTURE_SIGNAL_CENTS="50";
      env.STRATA_FIXTURE_FINAL_CENTS="51";
    }else if(process.argv[5]==="controlled-run"&&["ack-gap","ack-gap-missing"].includes(process.argv[6])&&process.argv.length===7){
      env.LIVE_EXECUTION_ENABLED=env.V13_PRODUCTION_EXECUTION_ENABLED=env.FORWARD_TEST_PRODUCTION_WORKER_ENABLED="false";
      env.STRATA_UNKNOWN_ENTRY_PROTECTIVE_RECOVERY_ENABLED="true";
      env.STRATA_DISPOSABLE_BRTI_CASE="fast";
      env.STRATA_FIXTURE_CLASS_VARIANT=process.argv[6];
      env.STRATA_FIXTURE_SIGNAL_CENTS="51";
      env.STRATA_FIXTURE_FINAL_CENTS="52";
    }else if(process.argv[5]==="controlled-run"&&process.argv[6]==="fee-window"&&
       (process.argv.length===8||(process.argv.length===9&&process.argv[7]==="5000"&&process.argv[8]==="successor"))){
      if(process.argv[8]==="successor")env.STRATA_FIXTURE_POLICY_SUCCESSOR="true";
      if(!["15000","5000","3500","10000","no-consent","wrong-hash","revoked","changed","stale-market"].includes(process.argv[7]))throw Error("unknown fee-window predecessor");
      env.STRATA_FIXTURE_FEE_WINDOW=process.argv[7];
      // Use the existing hard-fenced class setup, terminating before a run or worker claim.
      env.LIVE_EXECUTION_ENABLED=env.V13_PRODUCTION_EXECUTION_ENABLED=env.FORWARD_TEST_PRODUCTION_WORKER_ENABLED="false";
      env.STRATA_DISPOSABLE_BRTI_CASE="price";
      env.STRATA_FIXTURE_CLASS_VARIANT=env.STRATA_FIXTURE_SIGNAL_CENTS="50";
      env.STRATA_FIXTURE_FINAL_CENTS="53";
    }else if(process.argv[5]==="controlled-run"&&["class-recross","class-recross-with-refusal","class-recross-with-refusal-batch","class-recross-clock","class-recross-clock-batch"].includes(process.argv[6])&&process.argv.length===7){
      env.LIVE_EXECUTION_ENABLED=env.V13_PRODUCTION_EXECUTION_ENABLED=env.FORWARD_TEST_PRODUCTION_WORKER_ENABLED="false";
      env.STRATA_FIXTURE_CLASS_RECROSS="true";
      if(process.argv[6]!=="class-recross")env.STRATA_FIXTURE_ENABLE_REFUSAL="true";
      if(process.argv[6].startsWith("class-recross-clock"))env.STRATA_FIXTURE_FRESH_CLOCK="true";
      if(process.argv[6].endsWith("-batch"))env.STRATA_CHAMPION_RECROSS_READ_BATCH_ENABLED="true";
    }else if(process.argv[6]!==undefined){
      if(process.argv[5]!=="controlled-run"||process.argv[6]!=="eight-hours")throw Error("unknown run profile");
      env.STRATA_DISPOSABLE_SQL_CLOCK=join(root,"advance-eight-hours");
      // Install the JS clock before imports capture Date.now. No SQL rewriting,
      // monkey-patched clients, host clock changes or changes to timer deadlines.
      const clock=join(root,"disposable-clock.cjs");
      writeFileSync(clock,`
        if(process.env.STRATA_DISPOSABLE_CLAIM_LOSS==="true")return;
        const original=Date, fs=require("node:fs");
        const marker=process.env.STRATA_DISPOSABLE_SQL_CLOCK;
        if(marker!==require("node:path").join(__dirname,"advance-eight-hours"))throw Error("invalid disposable marker");
        let shift=0;
        const now=()=>original.now()+shift;
        globalThis.Date=new Proxy(original,{
          get:(target,key)=>key==="now"?now:Reflect.get(target,key),
          construct:(target,args)=>Reflect.construct(target,args.length?args:[now()]),
          apply:()=>new original(now()).toString()
        });
        globalThis.advanceDisposableRun=()=>{
          if(shift!==0||process.env.STRATA_OFFLINE_ORDERS_DISABLED!=="true")throw Error("invalid clock advance");
          fs.writeFileSync(marker,"8h",{flag:"wx",mode:0o600});
          shift=8*3600000;
        };
      `);
      env.NODE_OPTIONS+=" --require="+clock;
    }
  }
  env.STRATA_OFFLINE_NATIVE_ZERO=mode;
  env.STRATA_OFFLINE_ORDERS_DISABLED='true';
  // The reviewed-fee SQL binds the immutable Auth view at module load.
  env.STRATA_RESTRICTED_RUNTIME_AUTH='true';
}
if(process.argv[2]==='src/lib/strata/qualifiedPriceBuffer.postgres.test.ts'){
 const requested=process.argv[3]??'';
 // Reuse the same native reservation path. Only the supervisor fixture adds
 // a process boundary after COMMIT. Never pass through an ambient flag.
 const death=/^(reviewed|durable)\/terminal_zero_v2_native_reserve_death$/.test(requested);
 const scenario=death ? requested.slice(0,-'_death'.length) : requested;
 if(death)env.STRATA_OFFLINE_KILL_AFTER_RESERVE='true';
 if(!/^(reviewed|durable)\/(unknown|stale|sizing|sizing52|terminal_zero_recross|terminal_zero_v2_prepare|terminal_zero_v2_crash|terminal_zero_v2_native_intent|terminal_zero_v2_newer_flat|terminal_zero_v2_native_reserve)$/.test(scenario))throw Error('invalid offline price buffer scenario');
 env.STRATA_OFFLINE_BUFFER_CASE=scenario;
 if(['terminal_zero_v2_crash','terminal_zero_v2_native_intent','terminal_zero_v2_newer_flat','terminal_zero_v2_native_reserve'].includes(scenario.split('/')[1]))env.STRATA_OFFLINE_SIGNED_RESTART_FIXTURE=join(root,'cold-input.json');
}
if(process.argv[2]==='src/lib/strata/qualifiedQuoteSwing.postgres.test.ts'){
 if(!['mixed','partial','worse','mixed-reviewed'].includes(process.argv[3]??''))throw Error('invalid offline quote swing scenario');
 env.STRATA_OFFLINE_SWING_CASE=process.argv[3];
}
if(process.argv[2]==='src/lib/strata/directDispatchTimingReplay.postgres.test.ts'){
  const scenario=process.argv[3] ?? '';
  if(!/^(reviewed|durable)\/(serial|overlap|candidate|final_only)(\/(duplicate_latency|wire_expiry|protective_cycle|yes_1523|yes_1523_db|yes_1523_plan|yes_1523_work|yes_1523_lock|mismatch|revoked|wire_fee_deadline|post_exit_resume|post_exit_stop|post_commit_overlap|post_commit_moved|post_commit_timeout|post_commit_stop|post_commit_ab_candidate|post_commit_ab_serial|post_commit_fee_stale))?(\/same_rest)?$/.test(scenario))
    throw Error('Unknown direct dispatch timing scenario');
  env.V13_DIRECT_TIMING_CASE=scenario;
}
// Exercise the existing CI destination pin, never weaken it. Full-suite mode
// exclusively owns a NEW local postgres/v13_ci cluster on 5432, or fails.
if (fullSuite) { env.GITHUB_ACTIONS = "true"; env.CI = "true"; }
function run(command, args, options = {}) {
  const timeout = options.timeout ?? (fullSuite ? 600_000 : 180_000);
  const shell = process.platform === "win32" && /\.cmd$/i.test(command);
  const startedAt = performance.now();
  const r = spawnSync(command, args, {
    cwd: api,
    env,
    stdio: "inherit",
    timeout,
    shell,
    windowsHide: true,
    ...options,
  });
  if (r.status !== 0) {
    if(command===executable(bin,'pg_ctl')&&existsSync(join(root,'postgres.log')))console.error(readFileSync(join(root,'postgres.log'),'utf8'));
    throw new Error(`Disposable test command failed (status=${r.status}, signal=${r.signal ?? "none"}, timedOut=${r.error?.code === "ETIMEDOUT"}, timeoutMs=${timeout}, elapsedMs=${Math.round(performance.now() - startedAt)}): ${command}`);
  }
}
console.info("ISOLATED_FINAL_OVERLAP_ENV",JSON.stringify({port,fullSuite,final:env.STRATA_FINAL_PUBLIC_METADATA_PREFETCH_ENABLED,older:env.STRATA_PUBLIC_METADATA_PREFETCH_ENABLED}));
let started = false;
try {
  run(executable(bin, "initdb"), ["-D", join(root, "data"), "-U", (managedRelease||retirementManaged||stoppedRepair)?"supabase_admin":user, "--auth=trust", "--no-locale", "--encoding=UTF8", "--no-sync",
    "--set=shared_buffers=16MB"]);
  // Configuration avoids nested shell quoting differences in Windows pg_ctl.
  appendFileSync(join(root,'data','postgresql.conf'), "\nunix_socket_directories = ''\n");
  if(stoppedRepair){
    const marker='ephemeral_'+randomBytes(16).toString('hex');
    env.STRATA_STOPPED_TEST_CLUSTER=marker;
    appendFileSync(join(root,'data','postgresql.conf'),"\ncluster_name = '"+marker+"'\n");
  }
  if(schedulerOnly){
    // One ephemeral loopback certificate, never an inherited CA or key.
    const config=join(root,"tls.cnf"),key=join(root,"data","server.key"),cert=join(root,"data","server.crt");
    writeFileSync(config,"[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\nCN=localhost\n[ext]\nsubjectAltName=DNS:localhost\n");
    run("openssl",["req","-x509","-nodes","-newkey","rsa:2048","-days","1","-config",config,"-keyout",key,"-out",cert],
      {stdio:"ignore"});
    run(process.execPath,["-e","require('node:fs').chmodSync(process.argv[1],0o600)",key]);
    env.STRATA_DATABASE_CA_CERT=readFileSync(cert,"utf8");
    appendFileSync(join(root,"data","postgresql.conf"),"\nssl = on\n");
    const hba=join(root,"data","pg_hba.conf");
    writeFileSync(hba,"hostssl postgres strata_inventory_uploader 127.0.0.1/32 scram-sha-256\nhost postgres strata_inventory_uploader 127.0.0.1/32 reject\n"+
      "hostssl postgres strata_maintenance_observer 127.0.0.1/32 scram-sha-256\n"+
      "host postgres strata_maintenance_observer 127.0.0.1/32 reject\n"+readFileSync(hba,"utf8"));
  }
  run(executable(bin, "pg_ctl"), ["-D", join(root, "data"), "-l", join(root, "postgres.log"), "-o",
    // Every test client is pinned to loopback TCP. Do not also require a Unix
    // socket, which restricted test containers may not permit creating.
    `-h 127.0.0.1 -p ${port}`, "-w", "start"]);
  started = true;
  if(managedRelease||retirementManaged||stoppedRepair){
    // Only the new, loopback-only cluster created above. Keep bootstrap OID 10
    // distinct from the disposable schema fixture and the non-superuser installer.
    run(process.execPath,["-e",`const c=new(require("pg").Client)({
      connectionString:"postgresql://supabase_admin@127.0.0.1:${port}/postgres"});
      c.connect().then(()=>c.query("CREATE ROLE v13_test LOGIN SUPERUSER")).finally(()=>c.end());`]);
  }
  run(executable(bin, "createdb"), ["-h", "127.0.0.1", "-p", String(port), "-U", user, db]);
  // Only the newly created cluster receives DDL. This is test setup, not a
  // migration runner, publish hook, or application startup behavior.
  if (!committedRecross && !rounding && !directReview && !recovery && !restore && !renewal && !auditCursor && !stoppedCashDiagnostic && !liveHistory && !telemetryArchive && !telemetryFkIsolation) run(process.platform === "win32" ? "pnpm.cmd" : "pnpm",
    ["--filter", "@workspace/db", "exec", "drizzle-kit", "push", "--force"]);
  if (rounding) {
    run(process.execPath, ["scripts/direct-rounding-postgres.cjs"]);
  } else if (process.argv[2] === "--full-suite") {
    // This aggregates all safety groups; individual child/SQL/wire budgets remain unchanged.
    // Both workflow callers reserve additional setup and cleanup headroom.
    run(process.platform === "win32" ? "pnpm.cmd" : "pnpm", ["run", "test:v13-safety-all"], { timeout: 1_200_000 });
  } else {
    const testFile = schedulerOnly?"src/routes/managedRelease.postgres.test.ts":warrenIsolation?warrenCases[process.argv[3]]:telemetryFkIsolation ? "src/lib/v13-production/telemetryWriterPool.postgres.test.ts" : telemetryArchive ? "src/lib/telemetryArchive/archiveIntegration.postgres.test.ts" : liveHistory ? "src/lib/strata/liveHistoryReadModel.postgres.test.ts" : stoppedCashDiagnostic ? "src/lib/strata/stoppedCashDiagnosticLoader.postgres.test.ts" : auditCursor ? "src/lib/v13-production/signalAuditCursor.postgres.test.ts" : renewal ? "src/lib/strata/ownerNeverPostedReleaseRenewal.postgres.test.ts" : restore ? "src/lib/strata/ownerShaRestore.postgres.test.ts" : recovery ? (process.argv[2] === "--settled-cash-recovery" ? "src/lib/strata/ownerSettledCashFreezeRecovery.postgres.test.ts" : "src/lib/strata/ownerTransientFreezeRecovery.postgres.test.ts") : process.argv[2] ?? "src/lib/v13-production/acceptance.test.ts";
    if(savedClass||ownerBrowser||provisioning||env.STRATA_COMBINED_FIXTURE_SHA||testFile==="src/direct-review/owner.postgres.test.ts"){
      if(env.STRATA_FIXTURE_CLASS_VARIANT||env.STRATA_FIXTURE_CLASS_RECROSS){
        const digest=process.env.STRATA_FIXTURE_ISSUER_DIGEST;
        if(!/^[a-f0-9]{64}$/.test(digest??""))throw Error("exact private issuer source digest required");
        env.STRATA_FIXTURE_ISSUER_DIGEST=digest;
        if(env.STRATA_FIXTURE_FEE_WINDOW||env.STRATA_DISPOSABLE_BRTI_CASE==="incident"&&env.STRATA_FIXTURE_CLASS_VARIANT==="50"){
          if(!process.env.STRATA_TEST_CHROME)throw Error("isolated browser required");
          env.STRATA_TEST_CHROME=process.env.STRATA_TEST_CHROME;
          if(process.env.STRATA_TEST_PLAYWRIGHT_MODULES)env.NODE_PATH+=delimiter+process.env.STRATA_TEST_PLAYWRIGHT_MODULES;
        }
      }
      if(ownerBrowser){
        env.STRATA_OWNER_CLIENT_TEST="true";
        if(process.argv[3]==="controlled-run")env.STRATA_TEST_CONTROLLED_RUN="true";
        env.STRATA_TEST_CHROME=process.env.STRATA_TEST_CHROME;
        if(process.env.STRATA_TEST_PLAYWRIGHT_MODULES)env.NODE_PATH+=delimiter+process.env.STRATA_TEST_PLAYWRIGHT_MODULES;
      }
      if(provisioning){
        env.STRATA_DISPOSABLE_PREFLIGHT=join(root,"preflight.cjs");
        env.STRATA_DISPOSABLE_REVISION=process.argv[3];
        if(process.argv[4]==="controlled-run")env.STRATA_TEST_CONTROLLED_RUN="true";
        if(!/^[a-f0-9]{40}$/.test(env.STRATA_DISPOSABLE_REVISION??""))throw Error("revision required");
      }
      if(savedClass)env.STRATA_SAVED_CLASS_NATIVE_TEST="true";
      env.STRATA_OFFLINE_ORDERS_DISABLED="true";
      env.STRATA_RESTRICTED_RUNTIME_AUTH="true";
      run(process.execPath,["scripts/bundle-disposable-owner.mjs",join(root,"acceptance.cjs")]);
    } else if(warrenIsolation)run(process.execPath,['scripts/bundle-warren-runtime-tests.mjs',testFile,join(root,'acceptance.cjs')]);
    else run(process.platform === "win32" ? "pnpm.cmd" : "pnpm",
      ["exec", "esbuild", testFile, "--bundle", "--platform=node", "--format=cjs",
    ...(ownerChain?["--define:__STRATA_OFFLINE_OWNER_CHAIN__=true"]:[]),
    ...(committedRecross?["--define:__STRATA_DISPOSABLE_COMMITTED_RECROSS__=true"]:[]),
    ...(managedRelease?["--define:__STRATA_BUILD__="+JSON.stringify({revision:(schedulerOnly?"1":"2").repeat(40),tree:(schedulerOnly?"a":"b").repeat(40),dirty:false,provenance:"git-at-build"})]:[]),
    ...(generationFixture?["--define:__STRATA_BUILD__="+JSON.stringify({revision:"2".repeat(40),tree:"3".repeat(40),dirty:false})]:[]),
    `--outfile=${root}/acceptance.cjs`, "--external:pg-native", "--external:pdfjs-dist",
    "--external:pdfjs-dist/*", "--external:pino", "--external:pino-pretty"]);
    if(['terminal_zero_v2_crash','terminal_zero_v2_native_intent','terminal_zero_v2_newer_flat','terminal_zero_v2_native_reserve'].includes((env.STRATA_OFFLINE_BUFFER_CASE??'').split('/')[1])){
      const killed=spawnSync(process.execPath,[`${root}/acceptance.cjs`],{cwd:api,env,encoding:'utf8',maxBuffer:16_000_000,timeout:30_000});
      process.stdout.write(killed.stdout??'');process.stderr.write(killed.stderr??'');
      const m=(killed.stdout??'').match(/^STRATA_V2_PRE_CLAIM_CHECKPOINT (.+)$/m);
      if(killed.error||killed.signal!=='SIGKILL'||!m)throw Error('V2 fixture did not commit and reach actual worker-process SIGKILL');
      JSON.parse(m[1]);
      const cold={...env,STRATA_RESTART_V2_CHECKPOINT:m[1]};
      if(env.STRATA_OFFLINE_KILL_AFTER_RESERVE==='true'){
        const prepared=spawnSync(process.execPath,[`${root}/acceptance.cjs`],
          {cwd:api,env:cold,encoding:'utf8',maxBuffer:16_000_000,timeout:30_000});
        const records=(prepared.stdout??'').match(/^STRATA_V2_PREPARED_CHECKPOINT (.+)$/gm)??[];
        if(prepared.error||prepared.signal!=='SIGKILL'||records.length!==1){
          process.stderr.write(prepared.stderr??'');
          throw Error('V2 reservation process did not die after committed PREPARED');
        }
        const checkpoint=records[0].slice('STRATA_V2_PREPARED_CHECKPOINT '.length);
        const row=JSON.parse(checkpoint);
        if(row.pid!==prepared.pid||row.pid===killed.pid)throw Error('missing independent PREPARED worker');
        // No in-process witness, lease, signer or executor state crosses this
        // boundary. Only row identities and before/after checksums cross it.
        const recovery={...env,STRATA_RESTART_V2_PREPARED:checkpoint};
        delete recovery.STRATA_OFFLINE_KILL_AFTER_RESERVE;
        run(process.execPath, ["--test", `${root}/acceptance.cjs`],{env:recovery});
      }else run(process.execPath, ["--test", `${root}/acceptance.cjs`],{env:cold});
    }else if(schedulerOnly){
      // Separate cold module graph, no flag and no observer connection.
      const normal={...env,STRATA_DISPOSABLE_DRAIN_OFF_PROBE:"true"};
      delete normal.STRATA_SHARED_DRAIN_ENABLED;
      if(!handoff)run(process.execPath,["--test",join(root,"acceptance.cjs")],{env:normal});
      run(process.execPath,["--test",join(root,"acceptance.cjs")]);
    }else if(sharedDisable){
      run(process.execPath, ["--test", `${root}/acceptance.cjs`]);
      // Only this invocation's newly initialized loopback cluster. No
      // in-memory coordinator or previous worker connection can survive.
      run(executable(bin,"pg_ctl"),["-D",join(root,"data"),"-m","immediate","-w","stop"]);
      started=false;
      run(executable(bin,"pg_ctl"),["-D",join(root,"data"),"-l",join(root,"postgres.log"),
        "-o",`-h 127.0.0.1 -p ${port}`,"-w","start"]);
      started=true;
      run(process.execPath, ["--test", `${root}/acceptance.cjs`],{
        env:{...env,STRATA_DISPOSABLE_DISABLE_RESTART:"true"}});
    }else{    run(process.execPath, ["--test", `${root}/acceptance.cjs`]);
    }
  }
} finally {
  if (started) {
    const stopped = spawnSync(executable(bin, "pg_ctl"),
      ["-D", join(root, "data"), "-m", "immediate", "-w", "stop"],
      { env, stdio: "inherit" });
    if (stopped.status !== 0) throw new Error("Disposable cluster cleanup failed");
  }
  rmSync(root, { recursive: true, force: true });
}
