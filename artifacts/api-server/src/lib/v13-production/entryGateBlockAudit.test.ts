import assert from "node:assert/strict";
import test from "node:test";
import {ProductionWorker} from "./worker";
import {normalizeLiveDecision,type LiveDecisionInput} from "./liveDecisionAnalytics";
import {describeOwnedEntryGateBlock,isNewEntryHoldCause,type EntryGateBlockReason} from "./entryGateBlockAudit";
import {TechnicalReleaseEntryGate} from "../strata/technicalReleaseEntryGate";
import {reconciledFlatEntryEvidence} from "../strata/reconciledFlatEntryEvidence";
import type {Snapshot} from "./types";

const event={accountId:"fixture-account",ownerId:"aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
 releaseSha:"a".repeat(40),observedAtMs:1000,stage:"ENTRY_GATE",outcome:"BLOCKED",
 reasonCode:"production_entries_not_authorized"} as const;

test("entry gate facts admit fixed labels only on blocked entry-gate events",()=>{
 const label="flat_unresolved_protective_exit";
 const valid=normalizeLiveDecision({...event,facts:{entryGateBlockReason:label,secret:"fixture-secret"}});
 assert.equal(valid?.reason_code,event.reasonCode);
 assert.equal(valid?.facts.entryGateBlockReason,label);
 assert.equal(valid?.facts.secret,undefined);
 for(const [stage,outcome,reason] of [
  ["ENTRY_GATE","PASS",label],["DISPATCH","BLOCKED",label],["OBSERVATION","BLOCKED",label],
  ["ENTRY_GATE","BLOCKED","fixture_secret"],["ENTRY_GATE","BLOCKED",true],
 ] as const){
  assert.equal(normalizeLiveDecision({...event,stage,outcome,facts:{entryGateBlockReason:reason}})?.facts.entryGateBlockReason,undefined);
 }
});

test("signed-flat diagnostics preserve all rejection predicates and fail closed without raw values",async()=>{
 const snapshot:Snapshot={identity:{subaccount:1,exchangeIndex:2,keyFingerprint:"fixture-key"},
  observedAtMs:1000,complete:true,authenticated:true,historyFromMs:0,cashMicros:"25000000",
  cashExact:true,orders:[],fills:[],settlements:[],positions:[],unexplainedCashActivity:false};
 const row={reserved_micros:"0",cash_micros:snapshot.cashMicros,blocked_reason:null,
  kill_switch:false,execution_enabled:true,unresolved:"0",exits:"0",positions:"0"};
 for(const [patch,reason] of [
  [{reserved_micros:"1"},"flat_reserve_not_zero"],[{cash_micros:"1"},"flat_cash_mismatch"],
  [{blocked_reason:"fixture-secret"},"flat_account_blocked"],[{kill_switch:true},"flat_account_kill_enabled"],
  [{execution_enabled:false},"flat_account_execution_disabled"],[{unresolved:"1"},"flat_unresolved_intent"],
  [{exits:"1"},"flat_unresolved_protective_exit"],[{positions:"1"},"flat_ledger_position_not_zero"],
 ] as const){
  const seen:string[]=[];let reads=0;
  assert.equal(await reconciledFlatEntryEvidence({query:async()=>{reads++;return {rows:[{...row,...patch}]};}},
   {accountId:"account",ownerId:"owner",snapshot,nowMs:1000,reportBlockReason:value=>seen.push(value)}),false);
  assert.equal(reads,1);assert.deepEqual(seen,[reason]);
 }
 for(const [patch,reason] of [
  [{authenticated:false},"flat_snapshot_not_authenticated_complete_exact"],
  [{observedAtMs:99999},"flat_snapshot_not_fresh"],
  [{orders:[{terminal:false}] as Snapshot["orders"]},"flat_exchange_orders_not_terminal"],
  [{positions:[{market:"fixture",side:"YES",quantityHundredths:"1"}] as Snapshot["positions"]},"flat_exchange_position_not_zero"],
 ] as const){
  const seen:string[]=[];
  assert.equal(await reconciledFlatEntryEvidence({query:async()=>{assert.fail("early refusal must not read the ledger");}},
   {accountId:"account",ownerId:"owner",snapshot:{...snapshot,...patch},nowMs:1000,reportBlockReason:value=>seen.push(value)}),false);
  assert.deepEqual(seen,[reason]);
 }
 for(const [rows,expected] of [[[],false],[[row],true]] as const){
  assert.equal(await reconciledFlatEntryEvidence({query:async()=>({rows:[...rows]})},
   {accountId:"account",ownerId:"owner",snapshot,nowMs:1000,reportBlockReason:()=>{throw Error("diagnostic sink failed");}}),expected);
 }
});

test("actual independent worker still skips closed gates and prepares only after verified flat proof",async()=>{
 for(const spec of [
  {hold:"flat_unresolved_intent",authorized:true,killed:false,pending:false,approved:false,expected:"flat_unresolved_intent"},
  {hold:"technical_release_not_current",authorized:true,killed:false,pending:false,approved:false,expected:"technical_release_not_current"},
  {hold:null,authorized:true,killed:false,pending:true,approved:true,expected:"protective_exit_reconciliation_pending"},
  {hold:null,authorized:false,killed:false,pending:false,approved:true,expected:"protective_exit_failure_latched"},
  {hold:null,authorized:true,killed:true,pending:false,approved:true,expected:"account_kill_enabled"},
  {hold:null,authorized:true,killed:false,pending:false,approved:true,expected:null},
 ] as const){
  const gate=new TechnicalReleaseEntryGate();
  const state={entriesAuthorized:spec.authorized,accountKill:spec.killed,armRequested:true,presentedToken:1,fencingToken:1};
  const actions:string[]=[];
  const executor={reconcile:async()=>{actions.push("reconcile");gate.completeReconciliation(spec.approved,spec.hold);},
   independentSourceBound:true,accountOwnerUserId:event.ownerId,exchange:{mode:"LIVE"},
   ledger:{accountId:event.accountId,pool:{query:async()=>({rows:[]})}},
   captureIndependentEntry:async()=>{actions.push("capture");return "fixture-source";},
   prepareEntry:async()=>{actions.push("prepare");return "fixture-intent";},
   dispatch:async()=>{actions.push("dispatch-spy");}};
  const opens=()=>!spec.pending&&gate.mayEnter(state.entriesAuthorized,state.accountKill);
  const worker=new ProductionWorker(executor as never,2500,()=>{},opens,undefined,undefined,null,true);
  let classified:string|null=null,checks=0;
  worker.readEntryGateBlockReason=()=>{checks++;return classified=describeOwnedEntryGateBlock({
   state,ownerDisarmRequestedLocally:false,workerLeaseReportedDisarmed:false,protectiveExitFailureLatched:!spec.authorized,
   protectiveExitPending:spec.pending,technicalHold:gate.diagnosticHold(),
  });};
  await worker.tick();await worker.tick();
  assert.equal(classified,spec.expected);
  assert.equal(checks,spec.expected===null?0:2,"closed ticks observe cause without acquiring authority");
  assert.deepEqual(actions,spec.expected===null?
   ["reconcile","capture","prepare","dispatch-spy","reconcile","capture","prepare","dispatch-spy"]:["reconcile","reconcile"]);
 }
});

test("continuous hold reports real cause changes but not identical or unavailable repeats",()=>{
 let last:EntryGateBlockReason|null=null;
 const reported:EntryGateBlockReason[]=[];
 const blocks:EntryGateBlockReason[]=[
  "entry_gate_reason_unavailable","entry_gate_reason_unavailable",
  "flat_unresolved_protective_exit","flat_unresolved_protective_exit",
  "entry_gate_reason_unavailable","flat_unresolved_protective_exit",
  "flat_cash_mismatch","flat_cash_mismatch","flat_unresolved_protective_exit",
 ];
 const observe=(cause:EntryGateBlockReason)=>{
  if(isNewEntryHoldCause(last,cause)){reported.push(cause);last=cause;}
 };
 blocks.forEach(observe);
 last=null; // New hold after the entry gate reopened.
 observe("flat_unresolved_protective_exit");
 assert.deepEqual(reported,[
  "entry_gate_reason_unavailable","flat_unresolved_protective_exit","flat_cash_mismatch",
  "flat_unresolved_protective_exit","flat_unresolved_protective_exit",
 ]);
});

test("local STOP request is distinct from lease-observed disarm, and neither clears a latch",()=>{
 const state={entriesAuthorized:false,accountKill:false,armRequested:true,presentedToken:1,fencingToken:1};
 const scope={state,protectiveExitFailureLatched:true,protectiveExitPending:false,technicalHold:null};
 const gate=new TechnicalReleaseEntryGate();gate.completeReconciliation(true);
 assert.equal(describeOwnedEntryGateBlock({...scope,ownerDisarmRequestedLocally:true,workerLeaseReportedDisarmed:false}),"owner_disarm_requested_locally");
 assert.equal(describeOwnedEntryGateBlock({...scope,ownerDisarmRequestedLocally:true,workerLeaseReportedDisarmed:true}),"worker_lease_arm_not_requested");
 assert.equal(describeOwnedEntryGateBlock({...scope,state:{...state,armRequested:false},ownerDisarmRequestedLocally:false,workerLeaseReportedDisarmed:false}),"local_arm_flag_not_set");
 assert.equal(gate.mayEnter(state.entriesAuthorized,state.accountKill),false);
});

test("worker emits one cause across source-linked and following generic holds",async()=>{
 for(const cut of ["capture","prepare"] as const){
  let open=true,cause:EntryGateBlockReason="flat_unresolved_protective_exit";
  const sourceId="bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",actions:string[]=[];
  const executor={reconcile:async()=>{actions.push("reconcile");},
   independentSourceBound:true,accountOwnerUserId:event.ownerId,exchange:{mode:"LIVE"},
   ledger:{accountId:event.accountId,pool:{query:async()=>({rows:[]})}},
   captureIndependentEntry:async()=>{actions.push("capture");if(cut==="capture")open=false;return sourceId;},
   prepareEntry:async()=>{actions.push("prepare");open=false;return "fixture-intent";},
   abandonPreparedPublic:()=>{actions.push("abandon");},
   dispatch:async()=>assert.fail("closed gate may not dispatch")};
  class FixtureWorker extends ProductionWorker {
   readonly emitted:LiveDecisionInput[]=[];
   protected override enqueueOwnedDecision(row:LiveDecisionInput):void{
    this.emitted.push(row);
   }
  }
  const worker=new FixtureWorker(executor as never,2500,()=>{},()=>open,undefined,undefined,null,true);
  worker.readEntryGateBlockReason=()=>cause;
  await worker.tick(); // Linked observation or preparation refusal.
  await worker.tick();await worker.tick(); // Same cause, no generic duplicate.
  cause="flat_cash_mismatch";
  await worker.tick();await worker.tick(); // New cause once; repetition suppressed.
  assert.deepEqual(worker.emitted.map(x=>[x.stage,x.outcome,x.reasonCode,x.sourceId,x.facts?.entryGateBlockReason]),[
   ["ENTRY_GATE","BLOCKED",cut==="capture"?"entry_gate_closed_after_observation":"entry_gate_closed_before_dispatch",sourceId,"flat_unresolved_protective_exit"],
   ["ENTRY_GATE","BLOCKED","production_entries_not_authorized",undefined,"flat_cash_mismatch"],
  ]);
  assert.deepEqual(actions,cut==="capture"?
   ["reconcile","capture","reconcile","reconcile","reconcile","reconcile"]:
   ["reconcile","capture","prepare","abandon","reconcile","reconcile","reconcile","reconcile"]);
 }
});
