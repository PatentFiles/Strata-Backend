import test from "node:test";
import assert from "node:assert/strict";
import {renewWarrenReleaseOnArm} from "./ownerWarrenSelectionRenewal";
import {withOwnerArmFence} from "./ownerArmContext";
import {STRIKE_WARREN_BOT_HASH,STRIKE_WARREN_BOT} from "../strategies/warrenStrikeIdentity";
import type {ArmDatabase} from "./ownerArmStore";
import {ownerPolicyApprovalFixture} from "../strategies/ownerApprovedPolicyRenewal.testFixture";

const owner="11111111-1111-4111-8111-111111111111",account="test-warren";
const oldSha="a".repeat(40),sha="b".repeat(40),policyHash="c".repeat(64);
const fence={ownerId:owner,accountId:account,requestId:"44444444-4444-4444-8444-444444444444",
  epoch:"19",sha,phase:"PREPARING" as const};
const scope={ownerId:owner,accountId:account,releaseSha:sha,
  policyHash,botId:STRIKE_WARREN_BOT,botRevision:38};

function fake(){
 const row={bot_id:STRIKE_WARREN_BOT,bot_fingerprint:STRIKE_WARREN_BOT_HASH,
   policy_hash:policyHash,approved_policy_hash:policyHash,release_sha:oldSha,
   policy_state:"APPROVED",revision:"37",kill_switch:true,execution_enabled:false,
   reserved_micros:"0",blocked_reason:null,arm_requested:false,
   lease_state:"released",account_kill:false};
 const state={row,epoch:"19",strikeSha:oldSha,history:0,updated:0,queries:[] as string[]};
 const query=async(sql:string,args?:unknown[])=>{
   state.queries.push(sql);
   if(/^(BEGIN|SET LOCAL|COMMIT|ROLLBACK)/.test(sql))return {rows:[]};
   if(sql.includes("SELECT owner_control_epoch::text AS epoch"))
     return {rows:[{epoch:state.epoch}]};
   if(sql.includes("FROM private.strata_owner_arm_attempt r"))
     return {rows:[{request_id:fence.requestId}]};
   if(sql.includes("FROM private.strata_owner_bot_selection s"))
     return {rows:[{...state.row}]};
   if(sql.includes("FROM private.strata_owner_strike_selection"))
     return {rows:[{strategy_id:STRIKE_WARREN_BOT,release_sha:state.strikeSha}]};
   if(sql.includes("UPDATE private.strata_owner_bot_selection")){
     assert.equal(args?.[7],37);
     state.row.release_sha=sha;state.row.revision="38";state.updated++;
     return {rows:[{revision:"38"}]};
   }
   if(sql.includes("UPDATE private.strata_owner_strike_selection")){
     state.strikeSha=sha;return {rows:[{strategy_id:STRIKE_WARREN_BOT}]};
   }
   if(sql.includes("INSERT INTO private.strata_owner_bot_selection_history")){
     state.history++;return {rows:[{id:"1"}]};
   }
   throw new Error("Unexpected query in read-only fixture: "+sql.slice(0,90));
 };
 const db={query,connect:async()=>({query,release:()=>{}})} as unknown as ArmDatabase;
 return {state,db};
}

test("exact owner ARM renews only saved Warren SHA and one audit row",async()=>{
 const {db,state}=fake();
 await assert.rejects(renewWarrenReleaseOnArm(scope,db),/fence_unverified/);
 await withOwnerArmFence(fence,()=>renewWarrenReleaseOnArm(scope,db));
 assert.equal(state.row.bot_fingerprint,STRIKE_WARREN_BOT_HASH);
 assert.equal(state.row.policy_hash,policyHash);
 assert.equal(state.row.release_sha,sha);
 assert.equal(state.row.revision,"38");
 assert.equal(state.strikeSha,sha);
 assert.equal(state.history,1);
 assert.equal(state.updated,1);
 assert.equal(state.queries.some(q=>/UPDATE public\.v13_production_account|INSERT INTO public\.v13_production_intent/.test(q)),false);
 await withOwnerArmFence(fence,()=>renewWarrenReleaseOnArm(scope,db));
 assert.equal(state.history,1,"replayed ARM must not repeat history or selection writes");
});
test("changed policy, forged bot, or interrupted ARM cannot renew release",async()=>{
 for(const mutation of [
   (s:ReturnType<typeof fake>["state"])=>{s.row.policy_hash="f".repeat(64);},
   (s:ReturnType<typeof fake>["state"])=>{s.row.bot_fingerprint="f".repeat(64);},
   (s:ReturnType<typeof fake>["state"])=>{s.epoch="20";},
   (s:ReturnType<typeof fake>["state"])=>{s.row.execution_enabled=true;},
 ]){
   const {state,db}=fake();mutation(state);
   await assert.rejects(withOwnerArmFence(fence,()=>renewWarrenReleaseOnArm(scope,db)));
   assert.equal(state.row.release_sha,oldSha);
   assert.equal(state.history,0);assert.equal(state.updated,0);
 }
});
test("Champion account is not modified by Warren release renewal",async()=>{
 const {db,state}=fake();
 await withOwnerArmFence(fence,()=>renewWarrenReleaseOnArm({...scope,botId:"v13-champion-2-c52-confirm53"},db));
 assert.equal(state.queries.length,0);
});

test("owner-confirmed stake SAVE permits exact Warren release and policy rebinding in one fenced transaction",async()=>{
 const proof=ownerPolicyApprovalFixture(owner,account);
 const changed={...scope,policyHash:proof.scope.policyHash};
 const row={bot_id:STRIKE_WARREN_BOT,bot_fingerprint:STRIKE_WARREN_BOT_HASH,
  policy_hash:proof.scope.selectedPolicyHash,approved_policy_hash:proof.scope.policyHash,
  policy_id:proof.scope.policyId,release_sha:oldSha,policy_state:"APPROVED",revision:"37",
  kill_switch:true,execution_enabled:false,reserved_micros:"0",blocked_reason:null,
  arm_requested:false,lease_state:"released",account_kill:false};
 const state={row,strikeSha:oldSha,epoch:"19",history:0,updates:0};
 const query=async(sql:string,args?:unknown[])=>{
  if(/^(BEGIN|SET LOCAL|COMMIT|ROLLBACK)/.test(sql))return {rows:[]};
  if(sql.includes("SELECT owner_control_epoch::text AS epoch"))return {rows:[{epoch:state.epoch}]};
  if(sql.includes("FROM private.strata_owner_arm_attempt r"))return {rows:[{request_id:fence.requestId}]};
  if(sql.includes("FROM private.strata_owner_bot_selection s"))return {rows:[{...state.row}]};
  if(sql.includes("SELECT to_jsonb(p) AS policy")){
   assert.deepEqual(args,[owner,account,proof.scope.policyId,proof.scope.policyHash,
     proof.scope.selectedPolicyHash]);
   return {rows:[proof.row]};
  }
  if(sql.includes("FROM private.strata_owner_strike_selection"))
    return {rows:[{strategy_id:STRIKE_WARREN_BOT,release_sha:state.strikeSha}]};
  if(sql.includes("UPDATE private.strata_owner_bot_selection")){
   assert.equal(args?.[5],proof.scope.selectedPolicyHash);
   assert.equal(args?.[8],proof.scope.policyHash);
   assert.equal(args?.[7],37);
   state.row.policy_hash=proof.scope.policyHash;
   state.row.release_sha=sha;
   state.row.revision="38";
   state.updates++;
   return {rows:[{revision:"38"}]};
  }
  if(sql.includes("UPDATE private.strata_owner_strike_selection")){
   state.strikeSha=sha;return {rows:[{strategy_id:STRIKE_WARREN_BOT}]};
  }
  if(sql.includes("INSERT INTO private.strata_owner_bot_selection_history")){
   assert.equal(args?.[6],proof.scope.policyHash);
   state.history++;return {rows:[{id:"audit"}]};
  }
  throw Error("unexpected SQL in policy authorization test: "+sql.slice(0,90));
 };
 const db={query,connect:async()=>({query,release:()=>{}})} as unknown as ArmDatabase;
 await withOwnerArmFence(fence,()=>renewWarrenReleaseOnArm(changed,db));
 assert.equal(state.row.bot_id,STRIKE_WARREN_BOT);
 assert.equal(state.row.bot_fingerprint,STRIKE_WARREN_BOT_HASH);
 assert.equal(state.row.policy_hash,proof.scope.policyHash);
 assert.equal(state.row.release_sha,sha);
 assert.equal(state.row.revision,"38");
 assert.equal(state.strikeSha,sha);
 assert.equal(state.history,1);assert.equal(state.updates,1);
 await withOwnerArmFence(fence,()=>renewWarrenReleaseOnArm(changed,db));
 assert.equal(state.history,1,"replay must not mutate selection twice");
});

test("changed stake without immutable owner consent never rebinds Warren",async()=>{
 const proof=ownerPolicyApprovalFixture(owner,account);
 const changed={...scope,policyHash:proof.scope.policyHash};
 let mutation=0;
 const query=async(sql:string)=>{
  if(/^(BEGIN|SET LOCAL|ROLLBACK)/.test(sql))return {rows:[]};
  if(sql.includes("SELECT owner_control_epoch::text AS epoch"))return {rows:[{epoch:"19"}]};
  if(sql.includes("FROM private.strata_owner_arm_attempt r"))return {rows:[{request_id:fence.requestId}]};
  if(sql.includes("FROM private.strata_owner_bot_selection s"))return {rows:[{
    bot_id:STRIKE_WARREN_BOT,bot_fingerprint:STRIKE_WARREN_BOT_HASH,
    policy_hash:proof.scope.selectedPolicyHash,approved_policy_hash:proof.scope.policyHash,
    policy_id:proof.scope.policyId,release_sha:oldSha,policy_state:"APPROVED",revision:"37",
    kill_switch:true,execution_enabled:false,reserved_micros:"0",blocked_reason:null,
    arm_requested:false,lease_state:"released",account_kill:false}]};
  if(sql.includes("SELECT to_jsonb(p) AS policy"))return {rows:[]};
  if(/\b(UPDATE|INSERT)\b/.test(sql)){mutation++;return {rows:[]}};
  throw Error("unrecognized SQL: "+sql.slice(0,90));
 };
 const db={query,connect:async()=>({query,release:()=>{}})} as unknown as ArmDatabase;
 await assert.rejects(withOwnerArmFence(fence,()=>renewWarrenReleaseOnArm(changed,db)),/terms_unverified/);
 assert.equal(mutation,0);
});
