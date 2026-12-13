import test from 'node:test';
import assert from 'node:assert/strict';
import {runEconomicDischargeFullCycle} from './heldSupervisorDispatch.postgres.fixture';
const [mode, outcome] = (process.env.STRATA_OFFLINE_BUFFER_CASE ?? '').split('/');
assert.ok(mode === 'reviewed' || mode === 'durable');
assert.ok(outcome === 'unknown' || outcome === 'stale' || outcome === 'sizing' || outcome === 'sizing52' || outcome === 'terminal_zero_recross' || outcome === 'terminal_zero_v2_prepare' || outcome === 'terminal_zero_v2_crash' || outcome === 'terminal_zero_v2_native_intent' || outcome === 'terminal_zero_v2_newer_flat' || outcome === 'terminal_zero_v2_native_reserve');
// The runner strips ambient secrets, starts a disposable loopback database,
// and denies external sockets. The only simulated POST is caught in memory.
if(process.env.STRATA_RESTART_V2_PREPARED){
 test('fresh worker verifies a committed no-wire reservation through signed expiry only',async()=>{
  assert.equal(outcome,'terminal_zero_v2_native_reserve');
  assert.equal(process.env.STRATA_RESTART_V2_CHECKPOINT,undefined);
  const url=process.env.V13_DISPOSABLE_DATABASE_URL;
  assert.ok(url&&url===process.env.DATABASE_URL&&/^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/.test(url));
  const {Pool}=await import('pg');
  const db=new Pool({connectionString:url});
  const checkpoint=JSON.parse(process.env.STRATA_RESTART_V2_PREPARED!);
  try{
   const target=new URL(url);
   const result=await db.query(`SELECT s.*,a.owner_user_id
     FROM strata_terminal_zero_candidate.verified_v2_source s
     JOIN public.v13_production_account a ON a.id=s.account_id
     JOIN public.v13_production_intent i ON i.account_id=s.account_id AND i.market=s.market
       AND i.recross_v2_source_id=s.id AND i.recross_v2_original_intent_id=s.original_intent_id
     WHERE i.id=$1 AND i.state='PREPARED' AND s.id=$2 AND current_database()=$3
       AND current_user='v13_test' AND host(inet_server_addr())='127.0.0.1' AND inet_server_port()=$4`,
     [checkpoint.id,checkpoint.sourceId,target.pathname.slice(1),Number(target.port)]);
   assert.equal(result.rowCount,1);
   await (await import('./terminalZeroColdWorker.fixture')).runColdWorkerRecross(db,result.rows[0],checkpoint);
  }finally{await db.end();}
 });
}else if(process.env.STRATA_RESTART_V2_CHECKPOINT){
 test('cold process keeps crash-before-prepare row inert',async()=>{
  // Neither process is authorized to send orders. The fresh process has no
  // BRTI session and cannot reconstruct the former process's opaque witness.
  const {Pool}=await import('pg');
  const {digest}=await import('../v13-production/types');
  const {readRecrossProducerWitness}=await import('../v13-production/directEntrySource');
  const {ProductionExecutor}=await import('../v13-production/executor');
  const checkpoint=JSON.parse(process.env.STRATA_RESTART_V2_CHECKPOINT!);
  const db=new Pool({connectionString:process.env.V13_DISPOSABLE_DATABASE_URL});
  try{
   const {rows:[r]}=await db.query(`SELECT s.*, a.owner_user_id, i.filled_hundredths, i.state, i.terminal,
    (SELECT count(*)::int FROM strata_terminal_zero_candidate.prepare_claim c WHERE c.account_id=s.account_id AND c.market=s.market) claim_count,
    (SELECT count(*)::int FROM strata_terminal_zero_candidate.prepared_review p WHERE p.source_id=s.id) preparation_count,
    (SELECT count(*)::int FROM public.v13_production_intent j WHERE j.account_id=s.account_id AND j.market=s.market) intent_count
    FROM strata_terminal_zero_candidate.verified_v2_source s
    JOIN public.v13_production_account a ON a.id=s.account_id
    JOIN public.v13_production_intent i ON i.id=s.original_intent_id AND i.account_id=s.account_id
    WHERE s.id=$1 AND s.account_id=$2 AND s.market=$3`,[checkpoint.sourceId,checkpoint.accountId,checkpoint.market]);
   assert.ok(r); assert.equal(r.body_digest,checkpoint.bodyDigest);assert.equal(digest(r.body),checkpoint.bodyDigest);
   assert.equal(r.body.originalOldestAtMs,checkpoint.oldAtMs);assert.equal(String(r.fencing_token),String(checkpoint.incumbentFence));
   assert.equal(r.original_intent_id,checkpoint.originalIntentId);assert.equal(r.body.executionAuthority,'NONE');
   assert.equal(r.state,'TERMINAL');assert.ok(r.terminal);assert.equal(Number(r.filled_hundredths),0);
   assert.equal(r.claim_count,0);assert.equal(r.preparation_count,0);assert.equal(r.intent_count,1);
   assert.ok(!readRecrossProducerWitness(r.body));
   await assert.rejects(ProductionExecutor.prototype.prepareTerminalZeroV2Review.call(Object.create(null),{
    enabled:true,v2Id:r.id,witness:r.body
   }),/v2_prepare_current_brti_required/);
   console.log('STRATA_V2_COLD_PROCESS_INERT_PASS',JSON.stringify({claims:0,preparations:0,oldTimestampsUnchanged:true,
    staleWitnessDenied:true,realOrders:0,executionAuthority:'NONE'}));
   await (await import('./terminalZeroColdWorker.fixture')).runColdWorkerRecross(db,r);
  } finally {await db.end();}
 });
}else test(`same-intent price buffer ${mode} / ${outcome}`,{timeout:120000},()=>runEconomicDischargeFullCycle(
  false,'overlap',mode==='durable',outcome==='stale'?'wire_expiry':'protective_cycle',
  false,false,false,'mixed',false,false,undefined,false,outcome));
