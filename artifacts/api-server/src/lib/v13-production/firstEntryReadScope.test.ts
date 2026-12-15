import assert from "node:assert/strict";
import test from "node:test";
import {readEntryStanding} from "../strata/continuousExecutionAuthorization";
import {verifiedReceiptArray} from "../strata/economicExitDischargeScope";
import {firstEntryReads,withFirstEntryReads} from "./firstEntryReadScope";
import {ProductionLedger} from "./ledger";

const owner="00000000-0000-4000-8000-000000000123",account="test-first-entry",sha="1".repeat(40);

async function pinned(run:()=>Promise<void>){
 const old:Record<string,string|undefined>={RAILWAY_GIT_COMMIT_SHA:process.env.RAILWAY_GIT_COMMIT_SHA,STRATA_DIRECT_FIRST_READ_BATCH_SHA:process.env.STRATA_DIRECT_FIRST_READ_BATCH_SHA};
 try{
  process.env.RAILWAY_GIT_COMMIT_SHA=sha;
  process.env.STRATA_DIRECT_FIRST_READ_BATCH_SHA=sha;
  await withFirstEntryReads(owner,account,run);
 }finally{
  for(const name of ["RAILWAY_GIT_COMMIT_SHA","STRATA_DIRECT_FIRST_READ_BATCH_SHA"]){
   if(old[name]===undefined)delete process.env[name];else process.env[name]=old[name];
  }
 }
}

test("first entry scope requires the current pin and same owner, account and active invocation",async()=>{
 let checkAfter:(()=>Promise<boolean>)|undefined;
 assert.equal(firstEntryReads(owner,account,sha),false);
 await pinned(async()=>{
  assert.equal(firstEntryReads(owner,account,sha),true);
  assert.equal(firstEntryReads(owner+"1",account,sha),false);
  assert.equal(firstEntryReads(owner,account+"2",sha),false);
  assert.equal(firstEntryReads(owner,account,"2".repeat(40)),false);
  process.env.STRATA_DIRECT_FIRST_READ_BATCH_SHA="2".repeat(40);
  assert.equal(firstEntryReads(owner,account,sha),false);
  process.env.STRATA_DIRECT_FIRST_READ_BATCH_SHA=sha;
  const later=new Promise<boolean>(resolve=>setImmediate(()=>resolve(firstEntryReads(owner,account,sha))));
  checkAfter=()=>later;
 });
 assert.equal(await checkAfter!(),false);
});

test("each standing check locks all history and evaluates current eligibility again",async()=>{
 await pinned(async()=>{
  let count=0;
  const db={query:async(sql:string,params?:unknown[])=>{
   assert.deepEqual(params,[owner,sha]);
   assert.match(sql,/release_commit_sha=\$2 FOR SHARE/);
   assert.match(sql,/LIMIT 2 FOR SHARE OF g,oa,r,w,l,p/);
   return {rows:[{enrolled:true,allowed:++count===1}]};
  }};
  assert.deepEqual(await readEntryStanding(db,owner,account,sha),{enrolled:true,allowed:true});
  assert.deepEqual(await readEntryStanding(db,owner,account,sha),{enrolled:true,allowed:false});
  assert.equal(count,2);
  for(const rows of [[],[{}],[{enrolled:false,allowed:true}],[{enrolled:true,allowed:null}],[{},{}]]){
   await assert.rejects(readEntryStanding({query:async()=>({rows})},owner,account,sha),/standing_scope_invalid/);
  }
  await assert.rejects(readEntryStanding({query:async()=>{throw Error("unavailable");}},owner,account,sha),/unavailable/);
 });
});

test("transaction startup rejects noncanonical intent and crossing values before reading",async()=>{
 const statements:string[]=[];
 const tx={query:async(sql:string)=>{statements.push(sql);return {rows:[]};},release(){}};
 const ledger=new ProductionLedger({connect:async()=>tx} as never,account);
 for(const read of [{id:owner+"'"},{id:owner,crossing:"KXBTC15M-INVALID:first'"},{id:owner,crossing:"KXBTC15M-INVALID:second"}]){
  await assert.rejects(ledger.transaction(async()=>{assert.fail("unexpected entry body");},
   {initialIntent:{...read,receive(){assert.fail("unexpected intent");}}}),/production_initial_(intent|crossing)_invalid/);
 }
 assert.deepEqual(statements,["ROLLBACK","ROLLBACK","ROLLBACK"]);
});

test("receipt arrays must be present, canonical and complete",()=>{
 assert.deepEqual(verifiedReceiptArray(account,[]),[]);
 assert.throws(()=>verifiedReceiptArray(account,null),/economic_discharge_receipt_unverified/);
 assert.throws(()=>verifiedReceiptArray(account,[{canonical_verified:true}]),/economic_discharge_receipt_unverified/);
 assert.throws(()=>verifiedReceiptArray(account,Array(1001).fill({})),/economic_discharge_history_capacity/);
});
