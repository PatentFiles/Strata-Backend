#!/usr/bin/env node
// Build the exact bytes for external review. No signing material is accepted.
// Only the explicit publish command can connect to the publisher database.
import {createRequire} from "node:module";
import {fileURLToPath} from "node:url";
import {mkdtempSync,readFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";

const api=fileURLToPath(new URL("../../artifacts/api-server/",import.meta.url));
const requireApi=createRequire(join(api,"package.json"));
const requireDb=createRequire(new URL("../../lib/db/package.json",import.meta.url));
const [cmd,path,signature,...rest]=process.argv.slice(2);
const dir=mkdtempSync(join(tmpdir(),"strike-release-"));
try{
  if(!path || rest.length || !(cmd==="review"&&!signature || cmd==="publish"&&signature))
    throw Error("Usage: release.mjs review evidence.json | publish evidence.json signature.base64");
  const input=JSON.parse(readFileSync(path,"utf8"));
  requireApi("esbuild").buildSync({absWorkingDir:api,entryPoints:["releasePublisher","modelRelease"].map(
    f=>"src/lib/strike/v5/"+f+".ts"),platform:"node",bundle:true,format:"cjs",
    outdir:dir,outExtension:{".js":".cjs"}});
  const {buildRelease,publishReviewedRelease}=requireApi(join(dir,"releasePublisher.cjs"));
  const {manifestBytes}=requireApi(join(dir,"modelRelease.cjs"));
  const {manifest,report}=buildRelease(input);
  if(cmd==="review"){
    console.log(JSON.stringify({manifest,report,bytesToSignBase64:manifestBytes(manifest).toString("base64")},null,2));
  }else{
    const connectionString=process.env.STRATA_V5_REVIEW_DATABASE_URL;
    if(!connectionString)throw Error("v5_separate_publisher_database_required");
    const db=new (requireDb("pg").Pool)({connectionString,max:1,connectionTimeoutMillis:5000,statement_timeout:15000});
    try{
      const id=await publishReviewedRelease(db,input,readFileSync(signature,"utf8").trim());
      console.log(JSON.stringify({id,workerStarted:false}));
    }finally{await db.end();}
  }
}catch(error){
  console.error(/^(v5_|V5_|Usage:)/.test(error.message)?error.message:"v5_evidence_or_publisher_unavailable");
  process.exitCode=1;
}finally{rmSync(dir,{recursive:true,force:true});}
