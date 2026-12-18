import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';
import {ProductionWorker} from '../warren-runtime/v1/v13-production/worker';
import {ProductionExecutor} from '../warren-runtime/v1/v13-production/executor';
import {transientSignedSnapshotRead,transientSnapshotRetry} from '../warren-runtime/v1/strata/transientSignedSnapshotRead';
const until=async(check:()=>boolean,timeout=6000)=>{const end=Date.now()+timeout;while(Date.now()<end){if(check())return;await new Promise(r=>setTimeout(r,10));}throw Error('fixture_timeout');};
const worker=(report:(e:unknown)=>void=()=>{})=>new ProductionWorker({reconcile:async()=>{},ledger:{readAccount:async()=>({})}} as unknown as ProductionExecutor,250,report);
for(const reason of ['kalshi_read_network_unavailable','kalshi_read_rate_limited','kalshi_read_provider_unavailable'])test('only a collector-minted completed transient GET failure is retryable: '+reason,()=>{
 const e=transientSignedSnapshotRead(reason);assert.ok(e);assert.deepEqual(transientSnapshotRetry(e,1),{reason,delayMs:1000});assert.equal(transientSnapshotRetry(Error(reason),1),null);
 assert.equal(transientSnapshotRetry(e,2)?.delayMs,2000);for(const n of [3,50,1_000_000])assert.equal(transientSnapshotRetry(e,n)?.delayMs,4000);
});
for(const reason of ['kalshi_read_authentication_rejected','kalshi_read_permission_denied','kalshi_read_deadline_exceeded','kalshi_read_canceled','personal_exchange_history_unreconciled','stale_worker_fence','production_held_reconciliation_commit_uncertain','account_target_pair_mismatch','production_external_position_mismatch'])
 test('safety or incomplete-evidence failure cannot acquire read-retry authority: '+reason,()=>assert.equal(transientSignedSnapshotRead(reason),null));
test('temporary read outage keeps actual held scheduler alive, records errors, backs off and returns to fresh monitoring',async()=>{
 const reports:unknown[]=[],w=worker(e=>reports.push(e));let ticks=0,adoption=0,finalize=0;const at:number[]=[];
 w.heldRecoveryActive=()=>true;w.recoverUnreconciledEntry=async()=>{adoption++;return false;};w.onTickFinished=async()=>{finalize++;};
 w.tick=async()=>{at.push(Date.now());ticks++;if(ticks<3)throw transientSignedSnapshotRead('kalshi_read_network_unavailable');};
 try{await w.startRecovery();await until(()=>ticks>=3);assert.equal(w.isScheduled(),true);assert.equal(adoption,0);assert.equal(reports.length,2);
  assert.ok(at[1]!-at[0]!>=950);assert.ok(at[2]!-at[1]!>=1950);assert.equal(finalize,1,'no stop/cash finalizer after a failed signed read');
 }finally{w.stop();}
});
test('owner KILL/stop invalidates pending retry timer immediately and no additional tick is dispatched',async()=>{
 const w=worker();let ticks=0;w.heldRecoveryActive=()=>true;w.tick=async()=>{ticks++;throw transientSignedSnapshotRead('kalshi_read_rate_limited');};
 await w.startRecovery();await until(()=>ticks===1);w.stop();assert.equal(w.isScheduled(),false);await new Promise(r=>setTimeout(r,1100));assert.equal(ticks,1);
});
test('unmarked failure with identical text still follows held financial fail-closed handling',async()=>{
 const w=worker();let calls=0;w.heldRecoveryActive=()=>true;w.recoverUnreconciledEntry=async()=>{calls++;return false;};w.tick=async()=>{throw Error('kalshi_read_network_unavailable');};
 try{await w.startRecovery();await until(()=>!w.isScheduled());assert.equal(calls,1);}finally{w.stop();}
});
test('production marker is outside final-send and held admission; wake hints cannot bypass cooldown',()=>{
 const supervisor=readFileSync('src/lib/warren-runtime/v1/strata/personalExecutionSupervisor.ts','utf8');
 assert.match(supervisor,/const retry=!proofTx&&!held&&!abort\?transientSignedSnapshotRead\(latest\.reason\):null/);
 const src=readFileSync('src/lib/warren-runtime/v1/v13-production/worker.ts','utf8');
 assert.ok(src.includes('retryNotBeforeMs===0&&this.onTickFinished'));assert.ok(src.includes('Math.max(0,retryNotBeforeMs-Date.now())'));
});
