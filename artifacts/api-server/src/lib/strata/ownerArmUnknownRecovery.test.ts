import test from 'node:test';
import assert from 'node:assert/strict';
import {recoverUnknownForArm,armUnknownResult,OWNER_ARM_UNKNOWN_RECOVERY_CONFIRMATION,ARM_RECOVERY_PROTECTION_ACK} from './ownerArmUnknownRecovery';
const owner='11111111-1111-4111-8111-111111111111',target='22222222-2222-4222-8222-222222222222',fence='33333333-3333-4333-8333-333333333333',receipt='44444444-4444-4444-8444-444444444444';
const body={targetIntentId:target,confirmation:OWNER_ARM_UNKNOWN_RECOVERY_CONFIRMATION,protectiveAutomationAcknowledgment:ARM_RECOVERY_PROTECTION_ACK};
function fixture(change:Record<string,unknown>={}){
 const calls:string[]=[];
 const proof=(id:string)=>({ok:true,receiptId:id,targetIntentId:target,receiptCommitted:true,currentStateMatchesReceipt:true,
  executionRemainsKilled:true,outcomeUnknown:false,accountingCommitted:id===receipt,localAccountingTerminalAndFlat:id===receipt,
  ordersSubmitted:false,workerStarted:false,tradingAuthorized:false,riskFreezeCleared:false,
  receiptKind:id===receipt?'OWNER_UNKNOWN_ACCOUNTING_RECONCILIATION':'OWNER_UNKNOWN_ACCOUNTING_KILL_FENCE'});
 const port={
  status:async(o:string,t:string)=>{assert.equal(o,owner);assert.equal(t,target);calls.push('status');return armUnknownResult(t,'arm_recovery_not_started');},
  candidates:async()=>{calls.push('candidates');return {ok:true,candidates:[{intentId:target}]};},
  fence:async(o:string,b:unknown)=>{assert.equal(o,owner);assert.equal((b as typeof body).targetIntentId,target);calls.push('fence');return {ok:true,attemptId:fence};},
  receipt:async(o:string,id:string)=>{assert.equal(o,owner);calls.push('receipt:'+id);return proof(id);},
  reconcile:async(o:string,b:unknown)=>{assert.equal(o,owner);assert.equal((b as {fenceReceiptId:string}).fenceReceiptId,fence);calls.push('reconcile');return {ok:true,receiptId:receipt,accountingCommitted:true};},...change,
 } as Parameters<typeof recoverUnknownForArm>[2];
 return {port,calls,proof};
}
test('explicit owner recovery fences, verifies, accounts and verifies; never arms or starts',async()=>{
 const f=fixture(),r=await recoverUnknownForArm(owner,body,f.port);
 assert.equal(r.ok,true);assert.equal(r.accountingCommitted,true);assert.equal(r.localAccountingTerminalAndFlat,true);
 assert.equal(r.tradingAuthorized,false);assert.equal(r.workerStarted,false);assert.equal(r.ordersSubmitted,false);
 assert.deepEqual(f.calls,['status','candidates','fence','receipt:'+fence,'reconcile','receipt:'+receipt]);
});
for(const bad of [null,{}, {...body,confirmation:'ARM'}, {...body,ownerId:owner}, {...body,protectiveAutomationAcknowledgment:false}])
 test('malformed or unconfirmed recovery makes zero calls '+JSON.stringify(bad),async()=>{const f=fixture();assert.equal((await recoverUnknownForArm(owner,bad,f.port)).ok,false);assert.deepEqual(f.calls,[]);});
for(const count of [0,2])test('ambiguous target count '+count+' makes no writes',async()=>{const f=fixture({candidates:async()=>({ok:true,candidates:Array.from({length:count},()=>({intentId:target}))})});assert.equal((await recoverUnknownForArm(owner,body,f.port)).ok,false);assert.deepEqual(f.calls,['status']);});
for(const [field,value] of [['currentStateMatchesReceipt',false],['executionRemainsKilled',false],['targetIntentId',owner],['riskFreezeCleared',true],['ordersSubmitted',true],['successorRequired',true]] as const)
 test('changed fence '+field+' prevents accounting',async()=>{const f=fixture();f.port.receipt=async(_o,id)=>({...f.proof(id),[field]:value});const r=await recoverUnknownForArm(owner,body,f.port);assert.equal(r.ok,false);assert.ok(!f.calls.includes('reconcile'));});
test('lost fence response never retries or reconciles',async()=>{const f=fixture({fence:async()=>{throw Error('lost response');}});const r=await recoverUnknownForArm(owner,body,f.port);assert.equal(r.ok,false);assert.equal(r.outcomeUnknown,true);assert.ok(!f.calls.includes('reconcile'));});
test('lost accounting response cannot authorize ARM',async()=>{const f=fixture({reconcile:async()=>{throw Error('unknown commit');}});const r=await recoverUnknownForArm(owner,body,f.port);assert.equal(r.ok,false);assert.equal(r.accountingCommitted,null);assert.equal(r.fenceReceiptId,fence);assert.equal(r.retryAuthorized,false);});
test('prior attempt only returns its current durable status, no repeat write',async()=>{const prior=armUnknownResult(target,'arm_recovery_existing_attempt_requires_receipt_review',{fenceReceiptId:fence,outcomeUnknown:true,accountingCommitted:null});const f=fixture({status:async()=>prior});assert.deepEqual(await recoverUnknownForArm(owner,body,f.port),prior);assert.deepEqual(f.calls,[]);});
test('changed accounting readback refuses ARM even after a reported commit',async()=>{const f=fixture();f.port.receipt=async(_o,id)=>({...f.proof(id),localAccountingTerminalAndFlat:false});const r=await recoverUnknownForArm(owner,body,f.port);assert.equal(r.ok,false);assert.equal(r.outcomeUnknown,true);assert.equal(r.receiptId,receipt);});
