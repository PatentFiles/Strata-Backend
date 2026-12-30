import {build} from "esbuild";
import {spawnSync} from "node:child_process";
await build({entryPoints:["src/lib/strata/multiEntryClosedHistory.test.ts","src/lib/strata/personalHistoryMappingDiagnostic.test.ts","src/lib/strike/v4/recoveryObservationRecorder.test.ts"],
 bundle:true,platform:"node",format:"cjs",outdir:"dist/strike-recovery",outbase:"src/lib",outExtension:{".js":".cjs"},
 external:["pg-native","pdfjs-dist","pino","pino-pretty"]});
const env={NODE_ENV:"test",DATABASE_URL:"postgresql://unit:unit@127.0.0.1:1/unit_no_database"};
for(const key of ["PATH","Path","SystemRoot","SYSTEMROOT","WINDIR","TEMP","TMP","HOME","USERPROFILE","LOCALAPPDATA","APPDATA"])
 if(process.env[key])env[key]=process.env[key];
const result=spawnSync(process.execPath,["--test","dist/strike-recovery/strata/multiEntryClosedHistory.test.cjs",
 "dist/strike-recovery/strata/personalHistoryMappingDiagnostic.test.cjs","dist/strike-recovery/strike/v4/recoveryObservationRecorder.test.cjs"],
 {env,stdio:"inherit",timeout:30000});
if(result.status!==0)throw Error("STRIKE recovery unit suite failed");
