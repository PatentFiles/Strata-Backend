import test from "node:test";
import assert from "node:assert/strict";
import {ProductionWorker} from "./worker";
import {ProductionExecutor} from "./executor";
import {TechnicalReleaseEntryGate,readStandingEntryGrantHistory} from "../strata/technicalReleaseEntryGate";

const pos={id:"confirmed-held",market:"KXBTC15M-TEST",side:"YES",quantity_hundredths:"300"};

function fixture(exposure:typeof pos|null){
 const gate=new TechnicalReleaseEntryGate();let snapshots=0,commits=0,exits=0,entries=0,positionReads=0,authorityReads=0;
 let snapshotFault=false,entryHistoryFault=false,ledgerFault=false,renewalFault=false;
 const reads={accountId:"owner-test",revision:"1",subaccount:"1",exchange_index:"2",key_fingerprint:"test"};
 const ledger={accountId:reads.accountId,readReconcileAccount:async()=>({account:reads,earliest:null}),
  readAccount:async()=>({minimum_exit_micros:400000}),
  reconcile:async()=>{
   if(ledgerFault)throw Error("uncertain_commit");
   commits++;return {accountId:reads.accountId,observationId:"signed-reconciliation"};
  },pool:{query:async(sql:string)=>{
   assert.match(sql,/FROM v13_production_position/);
   positionReads++;
   return {rows:exposure?[exposure]:[]};
  }}};
 const exchange={mode:"LIVE",snapshot:async()=>{
  gate.beginReconciliation();snapshots++;
  if(snapshotFault)throw Error("personal_exchange_history_unreconciled");
  return {observedAtMs:1000};
 }};
 const executor=new ProductionExecutor(ledger as never,exchange as never,()=>1000);
 Object.defineProperty(executor,"independentSourceBound",{value:true});
 executor.captureIndependentExit=async position=>{assert.equal(position,pos.id);return "sealed-held-source";};
 executor.captureIndependentEntry=async()=>{entries++;return null;};
 executor.afterReconcile=async()=>{
  const hasGrant=await readStandingEntryGrantHistory(gate,async()=>{
   if(entryHistoryFault)throw Error("private_grant_read_unavailable");
   return true;
  });
  if(hasGrant===null)return;
  authorityReads++;
  if(renewalFault)throw Error("renewal_commit_uncertain");
  gate.completeReconciliation(true);
 };
 const worker=new ProductionWorker(executor,2500,()=>{},()=>gate.mayEnter(true,false),
  async()=>{},async selection=>{
   assert.equal(selection.positionId,pos.id);
   assert.equal(selection.quantityHundredths,"300");
   assert.equal(selection.directHeldId,"sealed-held-source");
   exits++;
  });
 return {worker,executor,gate,state:()=>({snapshots,commits,exits,entries,positionReads}),
  authorityReads:()=>authorityReads,
  snapshotFails(){snapshotFault=true;},entryHistoryFails(){entryHistoryFault=true;},ledgerFails(){ledgerFault=true;},
  renewalFails(){renewalFault=true;}};
}
test("orders disabled: previously confirmed local holding alone cannot bypass failed signed history",async()=>{
 const f=fixture(pos);f.snapshotFails();try{
  await assert.rejects(f.worker.tick(),/personal_exchange_history_unreconciled/);
  assert.equal(f.gate.mayEnter(true,false),false);
  assert.deepEqual(f.state(),{snapshots:1,commits:0,exits:0,entries:0,positionReads:0});
 }finally{f.worker.stop();}
});
test("orders disabled: uncertain economic commit blocks even a previously confirmed local holding",async()=>{
 const f=fixture(pos);f.ledgerFails();try{
  await assert.rejects(f.worker.tick(),/uncertain_commit/);
  assert.equal(f.gate.mayEnter(true,false),false);
  assert.deepEqual(f.state(),{snapshots:1,commits:0,exits:0,entries:0,positionReads:0});
 }finally{f.worker.stop();}
});
test("orders disabled: grant history outage after financial commit keeps verified held processing",async()=>{
 const f=fixture(pos);f.entryHistoryFails();try{
  await f.worker.tick();
  assert.equal(f.gate.mayEnter(true,false),false);
  assert.equal(f.authorityReads(),0,"unavailable history cannot select any fallback");
  assert.deepEqual(f.state(),{snapshots:1,commits:1,exits:1,entries:0,positionReads:1});
 }finally{f.worker.stop();}
});
test("orders disabled: the same entry grant history outage cannot scan or enter when flat",async()=>{
 const f=fixture(null);f.entryHistoryFails();try{
  await f.worker.tick();
  assert.equal(f.gate.mayEnter(true,false),false);
  assert.equal(f.authorityReads(),0);
  assert.deepEqual(f.state(),{snapshots:1,commits:1,exits:0,entries:0,positionReads:1});
 }finally{f.worker.stop();}
});
test("orders disabled: ambiguous renewal commit is not downgraded to an advisory failure",async()=>{
 const f=fixture(pos);f.renewalFails();try{
  await assert.rejects(f.worker.tick(),/renewal_commit_uncertain/);
  assert.equal(f.gate.mayEnter(true,false),false);
  assert.equal(f.authorityReads(),1);
  assert.deepEqual(f.state(),{snapshots:1,commits:1,exits:0,entries:0,positionReads:0});
 }finally{f.worker.stop();}
});
test("grant history distinguishes genuinely absent authority from an unavailable lookup",async()=>{
 const gate=new TechnicalReleaseEntryGate();
 assert.equal(await readStandingEntryGrantHistory(gate,async()=>false),false);
 assert.equal(await readStandingEntryGrantHistory(gate,async()=>true),true);
 assert.equal(await readStandingEntryGrantHistory(gate,async()=>{throw Error("unavailable");}),null);
 assert.equal(gate.mayEnter(true,false),false);
});
