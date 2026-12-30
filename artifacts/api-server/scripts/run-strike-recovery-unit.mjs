import {build} from "esbuild";
import {spawnSync} from "node:child_process";
const files=["strata/multiEntryClosedHistory.test","strata/personalHistoryMappingDiagnostic.test",
 "strike/v4/recoveryObservationRecorder.test","strike/v4/startupRecovery.test"];
await build({entryPoints:files.map(file=>`src/lib/${file}.ts`),
 bundle:true,platform:"node",format:"cjs",outdir:"dist/strike-recovery",outbase:"src/lib",outExtension:{".js":".cjs"},
 external:["pg-native","pdfjs-dist","pino","pino-pretty"]});
const env={NODE_ENV:"test",DATABASE_URL:"postgresql://unit:unit@127.0.0.1:1/unit_no_database"};
for(const key of ["PATH","Path","SystemRoot","SYSTEMROOT","WINDIR","TEMP","TMP","HOME","USERPROFILE","LOCALAPPDATA","APPDATA"])
 if(process.env[key])env[key]=process.env[key];
const result=spawnSync(process.execPath,["--test",...files.map(file=>`dist/strike-recovery/${file}.cjs`)],
 {env,stdio:"inherit",timeout:30000});
if(result.status!==0)throw Error("STRIKE recovery unit suite failed");
