#!/usr/bin/env node
// Reproduce the exact historical path before issuing any bytes for review.
// Only publish opens a database connection. No command accepts a private key.
import {createRequire} from "node:module";
import {createHash} from "node:crypto";
import {fileURLToPath} from "node:url";
import {mkdtempSync,readFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import assert from "node:assert/strict";
import {capacity} from "../strike-v5-comparison/reboundStudy.mjs";
import {costs} from "../strike-v5-comparison/rules.mjs";

const api=fileURLToPath(new URL("../../artifacts/api-server/",import.meta.url));
const requireApi=createRequire(join(api,"package.json"));
const requireDb=createRequire(new URL("../../lib/db/package.json",import.meta.url));
const [cmd,path,scope,signature,...rest]=process.argv.slice(2);
const dir=mkdtempSync(join(tmpdir(),"strike-reversal-"));
try{
  if(!path||rest.length||!(cmd==="audit"&&!scope||cmd==="review"&&scope&&!signature||(cmd==="verify"||cmd==="publish")&&scope&&signature))
    throw Error("Usage: fixed-review.mjs audit tape.json | review tape.json scope.json | verify or publish tape.json scope.json signature.base64");
  const tape=JSON.parse(readFileSync(path,"utf8"));
  requireApi("esbuild").buildSync({absWorkingDir:api,entryPoints:{
    fixed:"src/lib/strike/v5/fixedRelease.ts",spec:"src/lib/strike/v5/spec.ts",
    rebound:"src/lib/strike/v5/confirmedRebound.ts",fees:"src/lib/warren-value/v3/fees.ts",
    reserve:"src/lib/strike/v4/cashReservation.ts"
  },platform:"node",bundle:true,format:"cjs",outdir:dir,outExtension:{".js":".cjs"}});
  const take=name=>requireApi(join(dir,name+".cjs"));
  const {fixedManifest,fixedBytes,verifyFixedApproval,publishFixed}=take("fixed");
  const {FIXED_HISTORY:h,FIXED_RULE:rule}=take("spec");
  const {confirmedRebound}=take("rebound");
  const fees={...take("fees"),...take("reserve")};
  const hash=value=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
  assert.equal(hash(tape),h.tapeSha256);
  assert.deepEqual([tape.first,tape.last,tape.counts.settled,tape.counts.usable,tape.rows.length],
    [h.first,h.last,h.settled,h.usable,h.signals]);

  // A historical print is a liquidity proxy. It does not prove our IOC could fill.
  function capped(lagMs){
   let cash=49046100,loss=0,net=0,won=0,trades=0,fee=0,entries=[];
   for(const {input,result,prints} of tape.rows){
    const sig=confirmedRebound(input);assert(sig && (result==="yes"||result==="no"));
    const price=sig.limitMicros;
    const volume=capacity(prints,lagMs,price,'initial');
    const reserve=Number(fees.cashReservation(costs.fees,'IOC',price,100).allInMicros);
    const q=Math.min(rule.maximumContracts,Math.floor(Math.min(cash,Number(rule.lossLimitMicros)-loss)/reserve),Math.floor(volume/100));
    if(q<1)continue;
    const debit=Number(fees.fillCash(costs.fees,'IOC','BUY',price,q*100).cashMicros);
    const pnl=(result==='yes'?q*1000000:0)-debit;
    assert(debit<=reserve*q&&loss+reserve*q<=15000000);
    fee+=debit-price*q;cash+=pnl;
    if(pnl<0)loss-=pnl;else won++;
    trades++;net+=pnl;entries.push([sig.ticker,q,pnl,loss]);
   }
   assert(cash===49046100+net&&loss<=15000000);
   return {lagMs,net,loss,fee,trades,won,first:entries[0]?.[0],last:entries.at(-1)?.[0],ordersDigest:hash(entries)}
  }
  const liveWindow=capped(rule.delayMs),delayed=capped(rule.deadlineMs);
  assert.deepEqual([liveWindow.ordersDigest,liveWindow.net,liveWindow.trades,liveWindow.won,liveWindow.loss,liveWindow.fee,delayed.net],
    [h.pathSha256,h.modeledNetMicros,h.modeledEntries,h.modeledWins,h.modeledLossMicros,h.modeledFeesMicros,h.twoSecondNetMicros]);
  if(cmd==="audit") console.log(JSON.stringify({history:h,liveWindow,delayed}));
  else{
    const manifest=fixedManifest(JSON.parse(readFileSync(scope,"utf8")));
    if(cmd==="review"){
      console.log(JSON.stringify({manifest,rule,history:h,bytesToSignBase64:fixedBytes(manifest).toString("base64")},null,2));
    }else if(cmd==="verify"){
      verifyFixedApproval(manifest,readFileSync(signature,"utf8").trim());
      console.log(JSON.stringify({signatureVerified:true,releaseSha:manifest.releaseSha,
        expiresMs:manifest.expiresMs,published:false,workerStarted:false}));
    }else{
      const proof=readFileSync(signature,"utf8").trim();
      verifyFixedApproval(manifest,proof);
      const connectionString=process.env.STRATA_V5_REVIEW_DATABASE_URL;
      if(!connectionString)throw Error("fixed_separate_publisher_database_required");
      const db=new (requireDb("pg").Pool)({connectionString,max:1,connectionTimeoutMillis:5000,statement_timeout:15000});
      try{
        const id=await publishFixed(db,manifest,proof);
        console.log(JSON.stringify({id,workerStarted:false}));
      }finally{await db.end();}
    }
  }
}catch(error){
  console.error(/^(fixed_|Usage:)/.test(error.message)?error.message:"fixed_history_or_publisher_verification_failed");
  process.exitCode=1;
}finally{rmSync(dir,{recursive:true,force:true});}
