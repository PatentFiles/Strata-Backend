import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {constants,createPublicKey,verify} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import {DirectEntrySource,assertDirectEntryQuoteEvidence,readRecrossProducerWitness,type V2RecrossProducerWitness} from '../v13-production/directEntrySource';
import {ProductionLedger,type Account} from '../v13-production/ledger';
import {digest,type Request,type Exchange} from '../v13-production/types';
import {recordVerifiedRecrossSourceV2} from '../v13-production/verifiedTerminalZeroRecrossSourceV2';
import {ACQUIRE_LEASE_SQL,ARM_LEASE_SQL,RELEASE_LEASE_SQL} from './accountScopedExecution';
import {readOwnedKalshiFeeds,personalAccountSnapshot,ownedMarketEvidence} from './personalExchangeRead';
import {getScopedKalshiJson} from '../kalshiAccountClient';
import {openDecisionBrtiConnection} from '../brtiDecisionPublisher';
import {parseKalshiFastBrtiTick} from '../cfBenchmarksFastReference';
import {heldPolicyHash} from './ownerHoldToSettlement';
import {lockOwnedAccountPolicy} from './accountProductionSession';
import {ProductionExecutor} from '../v13-production/executor';
import {verifyReviewedApiFeeSourceStage} from './apiFeeSourceStage';
import {verifyDurableFeeStage} from './durableFeeConsumers';

import {recoverCommittedReservation,type PreparedCheckpoint} from './terminalZeroPreparedRestart.fixture';

export async function runColdWorkerRecross(db:Pool,old:any,checkpoint?:PreparedCheckpoint){
 assert.ok(process.env.V13_DISPOSABLE_DATABASE_URL?.includes('@127.0.0.1:'));
 const {material,market,replies}=JSON.parse(readFileSync(process.env.STRATA_OFFLINE_SIGNED_RESTART_FIXTURE!,'utf8'));
 const accountId=old.account_id,ownerId=old.owner_user_id,releaseSha=old.body.releaseSha,policyHash=old.body.policyHash;
 const ledger=new class extends ProductionLedger {
  override async verifyOwnerHeldPolicy(account:Account,tx?:PoolClient){
   assert.equal(heldPolicyHash(account,ownerId,ownerId),(await lockOwnedAccountPolicy(tx??db,account,ownerId)).policyHash);
  }
 }(db,accountId);
 const requests=(await db.query('SELECT request FROM public.v13_production_intent WHERE account_id=$1',[accountId])).rows.map(r=>r.request as Request);
 const fingerprint=(await ledger.readAccount()).key_fingerprint;
 const pkey=createPublicKey(material.privateKey);
 let signedReads=0, wireAttempts=0, signedBookReads=0, feeReads=0;
 let prepareBookMode:'normal'|'worse'|'wrong-fee'='normal';
 const originalFetch=globalThis.fetch;
 const freshSnapshot=async()=>{
  const read=await readOwnedKalshiFeeds(material,Date.now(),(creds,path,query='',fetcher,host,owner,signal)=>
   getScopedKalshiJson(creds,path,query,globalThis.fetch,'https://external-api.kalshi.com',owner,signal));
  assert.ok(read.ok,'cold signed mock read failed');
  const snapshot=personalAccountSnapshot({subaccount:1,exchangeIndex:2,keyFingerprint:fingerprint},read,requests);
  assert.ok('identity' in snapshot&&snapshot.authenticated&&snapshot.complete,JSON.stringify(snapshot));
  return snapshot;
 };
 const freshRead=async()=>{
  const snapshot=await freshSnapshot();
  const current=await ledger.readAccount();
  const receipt=await ledger.reconcile(snapshot,current.revision,Date.now());
  const committed=(await db.query(`SELECT id FROM public.v13_production_observation
   WHERE account_id=$1 AND kind='RECONCILIATION' AND payload->>'fullSnapshotDigest'=$2`,[accountId,digest(snapshot)])).rows[0];
  assert.ok(committed,JSON.stringify(receipt));
  return {snapshot,id:committed.id as string};
 };
 globalThis.fetch=async(input,init)=>{
  const u=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url);
  const method=init?.method??'GET';
  if(method!=='GET'){wireAttempts++;throw Error('cold_rehearsal_transport_disabled');}
  assert.equal(u.origin,'https://external-api.kalshi.com');
  let body:unknown;
  if(u.pathname in replies){
   const h=new Headers(init?.headers),t=h.get('KALSHI-ACCESS-TIMESTAMP');
   assert.equal(h.get('KALSHI-ACCESS-KEY'),material.keyId);
   assert.ok(verify('sha256',Buffer.from(t+'GET'+u.pathname),{key:pkey,padding:constants.RSA_PKCS1_PSS_PADDING,saltLength:32},Buffer.from(h.get('KALSHI-ACCESS-SIGNATURE')!,'base64')));
   signedReads++;body=replies[u.pathname];
  }else if(u.pathname==='/trade-api/v2/markets'){body={markets:[market],cursor:''};}
  else if(u.pathname==='/trade-api/v2/series/KXBTC15M'){body={series:{ticker:'KXBTC15M',exchange_index:2,fee_type:'quadratic',fee_multiplier:'1'}};}
  else if(u.pathname==='/trade-api/v2/events/'+market.event_ticker){body={event:{event_ticker:market.event_ticker,series_ticker:'KXBTC15M',exchange_index:2,fee_type_override:null,fee_multiplier_override:null}};}
  else if(u.pathname==='/trade-api/v2/series/fee_changes'){body={series_fee_change_arr:[],cursor:''};}
  else if(u.pathname==='/trade-api/v2/events/fee_changes'){body={event_fee_changes:[],cursor:''};}
  else if(u.pathname==='/trade-api/v2/markets/'+market.ticker){body={market};}
  else if(u.pathname.endsWith('/orderbook')){
   const h=new Headers(init?.headers);
   if(h.has('KALSHI-ACCESS-KEY')){
    assert.equal(h.get('KALSHI-ACCESS-KEY'),material.keyId);
    assert.ok(verify('sha256',Buffer.from(h.get('KALSHI-ACCESS-TIMESTAMP')+'GET'+u.pathname),{key:pkey,
     padding:constants.RSA_PKCS1_PSS_PADDING,saltLength:32},Buffer.from(h.get('KALSHI-ACCESS-SIGNATURE')!,'base64')));
    signedBookReads++;
   }
   body={orderbook_fp:{yes_dollars:[['0.4500','100.00']],no_dollars:[[prepareBookMode==='worse'?'0.5300':'0.5400','100.00']]}};
  }
  else throw Error('cold_rehearsal_unknown_read '+u.pathname);
  const response=new Response(JSON.stringify(body),{status:200,headers:{'content-type':'application/json'}});
  Object.defineProperty(response,'url',{value:u.href});return response;
 };
 let socket:ReturnType<typeof openDecisionBrtiConnection>|undefined;
 let timer:ReturnType<typeof setInterval>|undefined;
 try{
  process.env.STRATA_ECONOMIC_EXIT_FINALITY_ENABLED='true';
  if(checkpoint){
   await recoverCommittedReservation(db,ledger,old,checkpoint,freshSnapshot);
   assert.equal(wireAttempts,0);
  }
  // A new lease and new BRTI crossing can only be tested after signed flatness.
  // Obtain new signed reads before touching lease; this is only the fixture's
  // lease row, not a call to user ARM/START or production recovery.
  await new Promise(r=>setTimeout(r,Math.max(0,old.body.originalOldestAtMs+5100-Date.now())));
  const prior=await freshRead();assert.equal(prior.snapshot.positions.length,0);
  const [prev]=(await db.query('SELECT * FROM private.kalshi_account_worker_lease WHERE execution_account_id=$1',[accountId])).rows;
  const holderId=checkpoint?'post-expiry-disposable-restart':'cold-disposable-restart',now=new Date().toISOString();
  assert.equal((await db.query(RELEASE_LEASE_SQL,[accountId,ownerId,now])).rowCount,1);
  assert.equal((await db.query(ARM_LEASE_SQL,[accountId,ownerId,fingerprint,prev.vault_secret_id,now,prev.provider_connection_id,prev.financial_account_id])).rowCount,1);
  const [scope]=(await db.query(ACQUIRE_LEASE_SQL,[accountId,holderId,now,fingerprint,prev.vault_secret_id,prev.provider_connection_id,prev.financial_account_id,ownerId,now])).rows;
  const fencingToken=String(scope.fencing_token);assert.ok(BigInt(fencingToken)>BigInt(old.fencing_token));
  Object.assign(process.env,{NODE_ENV:'production',STRATA_LIVE_BRTI_ENABLED:'true',STRATA_LIVE_BRTI_SHA:releaseSha,STRATA_CF_BRTI_SHADOW_ENABLED:'true',
   STRATA_CF_BRTI_5HZ_SHADOW_ENABLED:'true',RAILWAY_GIT_COMMIT_SHA:releaseSha,STRATA_LIVE_DECISION_ANALYTICS_ENABLED:'true'});
  socket=openDecisionBrtiConnection();
  socket.observe({type:'subscribed',id:3,msg:{sid:9,channel:'cfbenchmarks_value_5hz'}},Date.now());
  socket.observe({type:'cfbenchmarks_value_5hz_indexlist',id:4,sid:9,msg:{index_ids:['BRTI']}},Date.now());
  let seq=0,price='99990.00';
  timer=setInterval(()=>{
   const t=Date.now();
   const frame={type:'cfbenchmarks_value_5hz',sid:9,seq:++seq,msg:{index_id:'BRTI',source_ts_ms:t-2,received_at:t-1,value_usd:price,
    data:JSON.stringify({type:'value',id:'BRTI',time:t-2,value:price})}};
   socket!.observe(frame,t,parseKalshiFastBrtiTick(frame,t));
  },200);
  const source=DirectEntrySource.marketObservation({accountId,ownerId,worker:{holderId,fencingToken,credentialFingerprint:fingerprint,releaseSha}});
  let witness:V2RecrossProducerWitness|undefined;
  const capture=()=>source.capture(db,undefined,undefined,w=>{witness=w;});
  await capture(); await capture(); assert.equal(witness,undefined,'fresh cold-process baseline is not itself a crossing');
  price='100010.00';await capture();assert.ok(witness,'fresh two-sided crossing must create real branded observation from cold source');
  const current=await freshRead();
  const args={enabled:true,witness,accountId,ownerId,market:old.market,policyHash,releaseSha,reviewId:old.body.reviewId,
   holderId,fencingToken,originalIntentId:old.original_intent_id,supersedesSourceId:old.id,
   priorReceiptId:prior.id,currentReceiptId:current.id,priorSnapshot:prior.snapshot,currentSnapshot:current.snapshot,now:Date.now};
  assert.equal((await recordVerifiedRecrossSourceV2(ledger,{...args,now:()=>Date.now()+5100})).status,'REFUSED');
  assert.equal((await recordVerifiedRecrossSourceV2(ledger,{...args,fencingToken:String(old.fencing_token)})).status,'REFUSED');
  if(checkpoint){
   // A stronger test than just replaying a stale witness. Even a completely
   // new crossing and valid new fence cannot reopen a consumed market.
   const refused=await recordVerifiedRecrossSourceV2(ledger,args);
   assert.equal(refused.status,'REFUSED','new source admitted for spent market');
   assert.equal(refused.reason,'v2_replacement_attempt_already_claimed');
   const final=(await db.query(`SELECT
    (SELECT count(*)::int FROM strata_terminal_zero_candidate.verified_v2_source WHERE account_id=$1 AND market=$2) sources,
    (SELECT count(*)::int FROM public.v13_production_intent WHERE account_id=$1 AND market=$2 AND recross_v2_source_id IS NOT NULL) attempts,
    (SELECT count(*)::int FROM public.v13_production_intent WHERE id=$3 AND terminal AND state='BLOCKED' AND reserved_micros=0) blocked`,
    [accountId,old.market,checkpoint.id])).rows[0];
   assert.deepEqual(final,{sources:2,attempts:1,blocked:1});
   assert.equal(wireAttempts,0);
   console.log('STRATA_V2_SPENT_SLOT_PASS',JSON.stringify({feeMode:checkpoint.feeMode,distinctNewCrossingRefused:true,
    newFence:true,...final,signedReads,wireAttempts,realOrders:0,executionAuthority:'NONE'}));
   return;
  }
  // The two deliberately contradictory committed local states are disposable
  // native rows and must not be interpreted as signed terminal-zero evidence.
  for(const [state,terminal,filled] of [['UNKNOWN',false,0],['TERMINAL',true,1]] as const){
   await db.query('UPDATE public.v13_production_intent SET state=$2,terminal=$3,filled_hundredths=$4 WHERE id=$1',
    [old.original_intent_id,state,terminal,filled]);
   try{
    const refused=await recordVerifiedRecrossSourceV2(ledger,args);
    assert.equal(refused.status,'REFUSED',JSON.stringify(refused));
    if(refused.status==='REFUSED')assert.equal(refused.reason,'v2_terminal_zero_or_flat_unverified');
   }finally{
    await db.query("UPDATE public.v13_production_intent SET state='TERMINAL',terminal=true,filled_hundredths=0 WHERE id=$1",[old.original_intent_id]);
   }
  }
  const accepted=await recordVerifiedRecrossSourceV2(ledger,args);
  assert.equal(accepted.status,'VERIFIED_SOURCE_ONLY',JSON.stringify(accepted));
  assert.equal((await recordVerifiedRecrossSourceV2(ledger,args)).status,'REFUSED');
  const saved=(await db.query('SELECT * FROM strata_terminal_zero_candidate.verified_v2_source ORDER BY fencing_token')).rows;
  assert.equal(saved.length,2);assert.equal(saved[0].body_digest,old.body_digest);assert.equal(saved[0].body.originalOldestAtMs,old.body.originalOldestAtMs);
  assert.ok(saved[1].body.originalOldestAtMs>saved[0].body.observedAtMs);assert.equal(saved[1].previous_source_id,old.id);
  const {rows:[counts]}=await db.query(`SELECT (SELECT count(*)::int FROM public.v13_production_intent WHERE account_id=$1 AND market=$2) intents,
      (SELECT count(*)::int FROM strata_terminal_zero_candidate.prepare_claim WHERE account_id=$1 AND market=$2) attempts`,[accountId,old.market]);
  assert.deepEqual(counts,{intents:1,attempts:0});assert.equal(wireAttempts,0);
  assert.ok(accepted.status==='VERIFIED_SOURCE_ONLY');
  const scoped=await ledger.readAccount();
  const policy=await lockOwnedAccountPolicy(db,scoped,ownerId);
  const {feeSourceUrl,feePolicyVersion,feeFormulaVersion}=policy;
  assert.ok(feeSourceUrl&&feePolicyVersion&&feeFormulaVersion,'fee source and versions must remain bound');
  const feeMode=feeSourceUrl.startsWith('strata-durable-')?'durable':'reviewed';
  if(feeMode==='durable')Object.assign(process.env,{STRATA_DURABLE_OWNER_FEE_ENABLED:'true',STRATA_DURABLE_HISTORICAL_BASELINE_ENABLED:'true'});
  const publicGet=(path:string)=>globalThis.fetch('https://external-api.kalshi.com'+path).then(r=>r.json());
  let executorSnapshot=current.snapshot;
  let runPollDuringMarket:(()=>Promise<void>)|undefined;
  const exchange:Exchange={
   mode:'LIVE',
   snapshot:async(identity)=>{
    assert.deepEqual(identity,executorSnapshot.identity);
    return structuredClone(executorSnapshot); // exact fresh signed mock digest, not an injected private executor cache
   },
   submit:async()=>{wireAttempts++;throw Error('cold_prepare_transport_disabled');},
   cancel:async()=>{wireAttempts++;throw Error('cold_prepare_transport_disabled');},
   market:async(ticker,side,_context,purpose)=>{
    assert.equal(ticker,old.market);assert.equal(side,'YES');assert.equal(purpose,'ENTRY');
    const poll=runPollDuringMarket;runPollDuringMarket=undefined;if(poll)await poll();
    let verifiedAtMs:number;
    if(feeMode==='reviewed'){
     const fresh=await verifyReviewedApiFeeSourceStage(ownerId,'ORDER_ENTRY',feeSourceUrl,ticker,{db});
     assert.ok(fresh.ok,JSON.stringify(fresh));
     assert.equal(fresh.identity.marketTicker,ticker);assert.equal(fresh.identity.sourceUrl,feeSourceUrl);
     verifiedAtMs=fresh.identity.verifiedAtMs;
    }else{
     const fresh=await verifyDurableFeeStage(ownerId,accountId,feeSourceUrl,'ENTRY',ticker,undefined,db);
     assert.ok(fresh.ok,JSON.stringify(fresh));
     assert.equal(fresh.marketTicker,ticker);assert.equal(fresh.sourceDigest,scoped.fee_artifact_digest);
     verifiedAtMs=fresh.verifiedAtMs;
    }
    feeReads++;
    const observedAtMs=Date.now();
    const [bookPayload,seriesPayload,marketPayload,eventPayload,seriesChangesPayload,eventChangesPayload]=await Promise.all([
     getScopedKalshiJson(material,'/trade-api/v2/markets/'+ticker+'/orderbook','?depth=100',globalThis.fetch,'https://external-api.kalshi.com'),
     publicGet('/trade-api/v2/series/KXBTC15M'),publicGet('/trade-api/v2/markets/'+ticker),publicGet('/trade-api/v2/events/'+market.event_ticker),
     publicGet('/trade-api/v2/series/fee_changes'),publicGet('/trade-api/v2/events/fee_changes')
    ]);
    return ownedMarketEvidence({market:ticker,side,purpose,bookPayload,seriesPayload,marketPayload,eventPayload,seriesChangesPayload,eventChangesPayload,
     observedAtMs,nowMs:Date.now(),configuredStakeCents:1500,policyVersion:feePolicyVersion,sourceUrl:feeSourceUrl,
     formulaVersion:feeFormulaVersion,artifactDigest:prepareBookMode==='wrong-fee'?'f'.repeat(64):scoped.fee_artifact_digest!,
     policyHash,verifiedAtMs});
   },
  };
  const reservedRehearsal=process.env.STRATA_OFFLINE_BUFFER_CASE?.endsWith('/terminal_zero_v2_native_reserve');
  let injectReserveFailure=false;
  const makeExecutor=(owner=ownerId,clock=Date.now)=>{
   const exec=new ProductionExecutor(ledger,exchange,clock,stage=>{if(stage==='after_reservation'&&injectReserveFailure)throw Error('native_v2_reservation_fault_fixture');});
   exec.accountOwnerUserId=owner;
   exec.bindIndependentLiveSource(source);
   return exec;
  };
  assert.throws(()=>makeExecutor('10000000-0000-4000-8000-000000000000'),/direct_source_account_mismatch|direct_live_source_binding_invalid/);
  let clockOffset=0;
  const executor=makeExecutor(ownerId,()=>Date.now()+clockOffset),entry={enabled:true,v2Id:accepted.id,witness};
  // Seed the same-process economic evidence through the real reconciliation
  // path. Existing historical UNKNOWN exit receipts stay untouched.
  await executor.reconcile();
  if(reservedRehearsal){
   const input={...entry,nativeIntentRehearsal:true as const,nativePreparedLifecycleRehearsal:true as const};
   assert.equal((await executor.prepareTerminalZeroV2Review(input)).status,'DISABLED');
   await db.query(readFileSync('../../docs/qualification/terminal-zero-v2-native-intent-offline.sql','utf8'));
   process.env.STRATA_NATIVE_V2_INTENT_REHEARSAL='true';
   assert.equal((await executor.prepareTerminalZeroV2Review(input)).status,'DISABLED');
   process.env.STRATA_NATIVE_V2_PREPARED_REHEARSAL='true';
   const before=await ledger.readAccount();
   const state=async()=> (await db.query(`SELECT i.*,p.quantity_hundredths,p.basis_micros
      FROM public.v13_production_intent i LEFT JOIN public.v13_production_position p ON p.id=i.id
      WHERE i.account_id=$1 AND i.market=$2 AND i.recross_v2_source_id IS NOT NULL`,[accountId,old.market])).rows;
   const nativeAudit=async(id:string)=> (await db.query(`SELECT kind,payload FROM public.v13_production_observation
      WHERE account_id=$1 AND payload->>'id'=$2 AND kind IN('PROVEN_NOT_POSTED','POST_ATTEMPT','POST_UNCERTAIN')`,[accountId,id])).rows;
   injectReserveFailure=true;
   await assert.rejects(executor.prepareTerminalZeroV2Review(input),/native_v2_reservation_fault_fixture/);
   injectReserveFailure=false;
   assert.deepEqual(await state(),[],'fault rolls back typed native slot');
   const rolled=await ledger.readAccount();
   assert.equal(rolled.revision,before.revision);assert.equal(rolled.reserved_micros,before.reserved_micros);assert.equal(rolled.cash_micros,before.cash_micros);
   const newPositions=async()=> (await db.query(`SELECT count(*)::int n FROM public.v13_production_position p
      WHERE p.account_id=$1 AND p.market=$2 AND p.id<>$3`,[accountId,old.market,old.original_intent_id])).rows[0].n;
   assert.equal(await newPositions(),0,'fault rolls back its zero quantity position as well');
   const created=await executor.prepareTerminalZeroV2Review(input);
   assert.equal(created.status,'NATIVE_PREPARED_NO_WIRE');assert.ok('id' in created);
   const [prepared]=await state();assert.equal(prepared.id,created.id);assert.equal(prepared.state,'PREPARED');assert.equal(prepared.terminal,false);
   assert.equal(prepared.quantity_hundredths,'0');assert.equal(prepared.basis_micros,'0');assert.equal(prepared.dispatch_at,null);
   assert.equal(prepared.exchange_order_id,null);assert.equal(prepared.client_order_id,'no-wire-v2-'+created.id);
   assert.equal(prepared.decision.executionAuthority,'NONE');assert.equal(prepared.request.limitMicros,460000);
   assert.equal(prepared.recross_v2_original_intent_id,old.original_intent_id);assert.equal(prepared.recross_v2_source_id,accepted.id);
   const prepAmount=BigInt(prepared.reserved_micros);
   assert.ok(prepAmount>0n&&prepAmount<=15_000_000n);
   assert.equal(prepAmount,BigInt(prepared.decision.preflight.plannedAllInCents)*10_000n);
   const reservedAccount=await ledger.readAccount();
   assert.equal(BigInt(reservedAccount.reserved_micros),BigInt(before.reserved_micros)+prepAmount);
   assert.equal(reservedAccount.cash_micros,before.cash_micros);
   if(process.env.STRATA_OFFLINE_KILL_AFTER_RESERVE==='true'){
    // prepareTerminalZeroV2Review returned only after COMMIT. A separate pool
    // read above already saw the intent, position and matching cash reserve.
    assert.equal(wireAttempts,0);
    assert.equal(feeMode,process.env.STRATA_OFFLINE_BUFFER_CASE?.split('/')[0]);
    const checkpoint:PreparedCheckpoint={pid:process.pid,id:created.id,sourceId:accepted.id,
     feeMode,preparedDigest:digest(prepared),originalDigest:digest((await db.query(
      'SELECT * FROM public.v13_production_intent WHERE id=$1',[old.original_intent_id])).rows[0]),
     cash:before.cash_micros,reservedBefore:before.reserved_micros,amount:String(prepAmount)};
    await new Promise<void>((resolve,reject)=>process.stdout.write(
     'STRATA_V2_PREPARED_CHECKPOINT '+JSON.stringify(checkpoint)+'\n',err=>err?reject(err):resolve()));
    process.kill(process.pid,'SIGKILL');
    throw Error('PREPARED fixture survived SIGKILL');
   }
   await assert.rejects(executor.prepareTerminalZeroV2Review(input),/v2_prepare_current_flat_receipt_missing/);
   assert.equal((await state()).length,1);
   await executor.dispatch(created.id);
   assert.equal(wireAttempts,0);assert.equal((await state())[0].state,'PREPARED');assert.deepEqual(await nativeAudit(created.id),[]);
   await assert.rejects(db.query("UPDATE public.v13_production_intent SET state='DISPATCHED' WHERE id=$1",[created.id]),/native_v2_review_intent_immutable/);
   await assert.rejects(db.query("UPDATE public.v13_production_intent SET state='BLOCKED',terminal=true,reserved_micros=0 WHERE id=$1",[created.id]),/native_v2_review_intent_immutable/);
   await new Promise(r=>setTimeout(r,Math.max(0,Date.parse(prepared.decision.source.evaluated_at)+prepared.decision.policy.maxQuoteAgeMs-Date.now()+100)));
   const freshSigned=await freshRead(); // actual native signed PREPARED expiry and conservation transaction
   assert.ok(freshSigned.snapshot.authenticated&&freshSigned.snapshot.complete);
   const [expired]=await state();assert.equal(expired.id,created.id);assert.equal(expired.state,'BLOCKED');assert.equal(expired.terminal,true);
   assert.equal(expired.reserved_micros,'0');assert.equal(expired.quantity_hundredths,'0');assert.equal(expired.dispatch_at,null);
   const released=await ledger.readAccount();assert.equal(released.reserved_micros,before.reserved_micros);assert.equal(released.cash_micros,before.cash_micros);
   const audit=await nativeAudit(created.id);
   assert.equal(audit.length,1);assert.equal(audit[0].kind,'PROVEN_NOT_POSTED');assert.equal(audit[0].payload.reason,'production_prepared_entry_expired');
   await assert.rejects(db.query("UPDATE public.v13_production_intent SET state='PREPARED',terminal=false,reserved_micros=$2 WHERE id=$1",[created.id,String(prepAmount)]),/native_v2_review_intent_immutable/);
   await executor.dispatch(created.id);assert.equal(wireAttempts,0);assert.equal((await state()).length,1);
   assert.equal((await db.query("SELECT count(*)::int n FROM strata_terminal_zero_candidate.prepare_claim WHERE account_id=$1",[accountId])).rows[0].n,0);
   console.log('STRATA_V2_NATIVE_RESERVATION_RECOVERY_PASS',JSON.stringify({feeMode,atomicRollback:true,oneNativeSlot:true,
    reservedMicros:String(prepAmount),signedExpiryReleased:true,expiredSlotRemainsConsumed:true,
    dispatchBeforeAndAfterNoop:true,directDispatchStateDenied:true,unprovenReleaseDenied:true,
    digestIsNotWireCapability:true,cashUnchanged:true,wireAttempts,realOrders:0,authority:'NONE'}));
   return;
  }
  assert.equal((await executor.prepareTerminalZeroV2Review({...entry,enabled:false})).status,'DISABLED');
  await assert.rejects(executor.prepareTerminalZeroV2Review({...entry,v2Id:old.id}),/v2_prepare_source_scope_mismatch/);
  prepareBookMode='worse';
  await assert.rejects(executor.prepareTerminalZeroV2Review(entry),/live_money_|v2_prepare_fee/);
  prepareBookMode='wrong-fee';
  await assert.rejects(executor.prepareTerminalZeroV2Review(entry),/v2_prepare_fee_identity/);
  prepareBookMode='normal';
  const sourceProof=readRecrossProducerWitness(witness);
  assert.ok(sourceProof);
  assert.throws(()=>assertDirectEntryQuoteEvidence(sourceProof.source,Date.now()+5100),/expired/);
  clockOffset=5100;
  try{await assert.rejects(executor.prepareTerminalZeroV2Review(entry),/expired|stale|economic_discharge_runtime_evidence_unverified/);}
  finally{clockOffset=0;}
  const newerFlatRace=process.env.STRATA_OFFLINE_BUFFER_CASE?.endsWith('/terminal_zero_v2_newer_flat');
  if(newerFlatRace||process.env.STRATA_OFFLINE_BUFFER_CASE?.endsWith('/terminal_zero_v2_native_intent')){
   let nativeInput={...entry,nativeIntentRehearsal:true as const,revalidateFlatFrom:newerFlatRace?current.snapshot:undefined};
   assert.equal((await executor.prepareTerminalZeroV2Review(nativeInput)).status,'DISABLED');
   const oldIndexes=await db.query(`SELECT indexname,indexdef FROM pg_indexes WHERE schemaname='public'
      AND tablename='v13_production_intent' AND indexname IN ('v13_production_crossing_unique','v13_production_direct_source_unique')
      ORDER BY indexname`);
   assert.equal(oldIndexes.rows.length,2);
   const oldNative=(await db.query('SELECT to_jsonb(i) row FROM public.v13_production_intent i WHERE i.id=$1',[old.original_intent_id])).rows[0].row;
   await db.query(readFileSync('../../docs/qualification/terminal-zero-v2-native-intent-offline.sql','utf8'));
   process.env.STRATA_NATIVE_V2_INTENT_REHEARSAL='true';
   const savedSource=async()=> (await db.query("SELECT body,body_digest,current_receipt_id FROM strata_terminal_zero_candidate.verified_v2_source WHERE id=$1",[accepted.id])).rows[0];
   const oldSource=await savedSource();
   if(newerFlatRace){
    const noSlot=async()=>{
     const check=(await db.query(`SELECT
       (SELECT count(*)::int FROM public.v13_production_intent WHERE account_id=$1 AND market=$2 AND recross_v2_source_id IS NOT NULL) native,
       (SELECT count(*)::int FROM strata_terminal_zero_candidate.prepare_claim WHERE account_id=$1 AND market=$2) shadow`,[accountId,old.market])).rows[0];
     assert.deepEqual(check,{native:0,shadow:0});
     assert.deepEqual(await savedSource(),oldSource);
    };
    const originalSnapshot=structuredClone(current.snapshot);
    const originalHash=digest(originalSnapshot);
    runPollDuringMarket=async()=>{
     const newer=await freshRead();executorSnapshot=newer.snapshot;
     await executor.reconcile();
     assert.ok(executorSnapshot.observedAtMs>originalSnapshot.observedAtMs);
     assert.notEqual(digest(executorSnapshot),originalHash);
     const {observedAtMs:_,...originalEconomics}=originalSnapshot;
     const {observedAtMs:__,...newEconomics}=executorSnapshot;
     assert.deepEqual(newEconomics,originalEconomics);
    };
    await assert.rejects(executor.prepareTerminalZeroV2Review({...nativeInput,revalidateFlatFrom:undefined}),
     /v2_prepare_current_flat_receipt_missing/);
    await noSlot();
    await assert.rejects(executor.prepareTerminalZeroV2Review({...nativeInput,revalidateFlatFrom:{...originalSnapshot,cashMicros:'1'}}),
     /v2_flat_revalidation_old_full_proof_mismatch/);
    await db.query(`UPDATE private.kalshi_account_worker_lease SET arm_requested=false WHERE execution_account_id=$1`,[accountId]);
    try{await assert.rejects(executor.prepareTerminalZeroV2Review(nativeInput),/v2_prepare_lease_or_review_missing/);await noSlot();}
    finally{await db.query(`UPDATE private.kalshi_account_worker_lease SET arm_requested=true WHERE execution_account_id=$1`,[accountId]);}
    const [priorPos]=(await db.query('SELECT quantity_hundredths FROM public.v13_production_position WHERE id=$1',[old.original_intent_id])).rows;
    await db.query(`INSERT INTO public.v13_production_position(id,account_id,market,side,quantity_hundredths) VALUES($1,$2,$3,'YES',1)
      ON CONFLICT(id) DO UPDATE SET quantity_hundredths=1`,[old.original_intent_id,accountId,old.market]);
    try{await assert.rejects(executor.prepareTerminalZeroV2Review(nativeInput),/v2_prepare_current_flat_receipt_missing/);await noSlot();}
    finally{
     if(priorPos)await db.query('UPDATE public.v13_production_position SET quantity_hundredths=$2 WHERE id=$1',[old.original_intent_id,priorPos.quantity_hundredths]);
     else await db.query('DELETE FROM public.v13_production_position WHERE id=$1',[old.original_intent_id]);
    }
    // This query is intentionally a same-fence control: no lease/share/owner
    // changes other than staged negative fixture SQL, no V2 rewrite/renewal.
    await noSlot();
   }
   const responses=await Promise.all([executor.prepareTerminalZeroV2Review(nativeInput),executor.prepareTerminalZeroV2Review(nativeInput)]);
   assert.deepEqual(responses.map(r=>r.status).sort(),['ALREADY_CLAIMED','NATIVE_INTENT_REVIEW_ONLY']);
   const native=responses.find(r=>r.status==='NATIVE_INTENT_REVIEW_ONLY');assert.ok(native&&'id' in native&&native.id);
   const {rows:[row]}=await db.query(`SELECT i.*, (SELECT count(*)::int FROM public.v13_production_position p WHERE p.id=i.id) positions,
    (SELECT count(*)::int FROM strata_terminal_zero_candidate.prepare_claim c WHERE c.account_id=i.account_id AND c.market=i.market) shadow_claims,
    (SELECT count(*)::int FROM public.v13_production_observation o WHERE o.account_id=i.account_id AND o.payload->>'id'=i.id
      AND o.kind IN('POST_ATTEMPT','POST_UNCERTAIN','POST_ACK')) send_markers
    FROM public.v13_production_intent i WHERE id=$1`,[native.id]);
   assert.ok(row);assert.equal(row.recross_v2_source_id,accepted.id);assert.equal(row.recross_v2_original_intent_id,old.original_intent_id);
   assert.equal(row.state,'BLOCKED');assert.equal(row.terminal,true);assert.equal(row.dispatch_at,null);assert.equal(row.exchange_order_id,null);
   assert.equal(row.capability_digest,'0'.repeat(64));assert.equal(row.client_order_id,'no-wire-v2-'+native.id);
   assert.equal(row.reserved_micros,'0');assert.equal(row.positions,0);assert.equal(row.shadow_claims,0);assert.equal(row.send_markers,0);
   assert.equal(row.decision.executionAuthority,'NONE');assert.equal(row.decision.configuredStakeCents,1500);
   if(newerFlatRace){
    assert.deepEqual(await savedSource(),oldSource);
    assert.equal(row.decision.sourceReconciliationId,oldSource.current_receipt_id);
    assert.notEqual(row.decision.reconciliationId,oldSource.current_receipt_id);
    const [r]=(await db.query('SELECT payload FROM public.v13_production_observation WHERE id=$1 AND account_id=$2',
      [row.decision.reconciliationId,accountId])).rows;
    assert.equal(r.payload.fullSnapshotDigest,digest(executorSnapshot));
    assert.equal(row.decision.source.original_oldest_ms,oldSource.body.originalOldestAtMs);
    console.log('STRATA_V2_NEWER_FLAT_POLL_RACE_PASS',JSON.stringify({oldRefusedWithoutClaim:true,newSignedFullReceipt:true,
     oldClockUnchanged:true,sourceUnchanged:true,tamperedOldProofDenied:true,stopDenied:true,changedExposureDenied:true,
     sameFence:true,duplicateRefused:true,nativeBlocked:true,wireAttempts,realOrders:0}));
   }

   assert.ok(row.decision.preflight.plannedAllInCents<=1500);assert.ok(row.request.limitMicros<=460000);
   // Direct exercise of the real dispatch method plus the unconditionally
   // throwing fixture transport. No production endpoint has been installed.
   await executor.dispatch(native.id);
   assert.equal(wireAttempts,0);
   await assert.rejects(db.query("UPDATE public.v13_production_intent SET state='PREPARED' WHERE id=$1",[native.id]),/native_v2_review_intent_immutable/);
   await assert.rejects(db.query('DELETE FROM public.v13_production_intent WHERE id=$1',[native.id]),/native_v2_review_intent_immutable/);
   await assert.rejects(executor.prepareTerminalZeroV2Review({...entry,revalidateFlatFrom:nativeInput.revalidateFlatFrom}),/native_v2_review_claim_already_used/);
   assert.deepEqual((await db.query(`SELECT indexname,indexdef FROM pg_indexes WHERE schemaname='public'
      AND tablename='v13_production_intent' AND indexname IN ('v13_production_crossing_unique','v13_production_direct_source_unique')
      ORDER BY indexname`)).rows,oldIndexes.rows);
   const restored=(await db.query("SELECT to_jsonb(i)-'recross_v2_source_id'-'recross_v2_original_intent_id' row FROM public.v13_production_intent i WHERE i.id=$1",
    [old.original_intent_id])).rows[0].row;
   assert.deepEqual(restored,oldNative);
   const after=await ledger.readAccount();
   assert.equal(after.cash_micros,scoped.cash_micros);assert.equal(after.reserved_micros,scoped.reserved_micros);
   console.log('STRATA_V2_NATIVE_BLOCKED_INTENT_PASS',JSON.stringify({feeMode,sourceBound:true,originalBound:true,legacyIndexesUnchanged:true,
    originalUnchanged:true,syntheticFence:fencingToken,immutable:true,nativeSuccessors:1,shadowClaims:0,positions:0,
    contracts:row.request.contracts,limitMicros:row.request.limitMicros,plannedAllInCents:row.decision.preflight.plannedAllInCents,
    dispatchWasNoop:true,wireAttempts,realOrders:0,executionAuthority:'NONE'}));
   return;
  }
  const results=await Promise.all([executor.prepareTerminalZeroV2Review(entry),executor.prepareTerminalZeroV2Review(entry)]);
  assert.deepEqual(results.map(x=>x.status).sort(),['ALREADY_CLAIMED','PREPARED_REVIEW_ONLY']);
  const {rows:[prepared]}=await db.query(`SELECT p.*, (SELECT count(*)::int
    FROM strata_terminal_zero_candidate.prepare_claim WHERE account_id=$1 AND market=$2) claims
    FROM strata_terminal_zero_candidate.prepared_review p WHERE p.source_id=$3`,[accountId,old.market,accepted.id]);
  assert.equal(prepared.claims,1);assert.equal(prepared.execution_authority,'NONE');assert.equal(prepared.stake_cents,1500);
  assert.ok(prepared.planned_all_in_cents<=1500);assert.ok(prepared.limit_micros<=460000);assert.ok(prepared.contracts>0);
  const after=await ledger.readAccount();assert.equal(after.reserved_micros,scoped.reserved_micros);assert.equal(after.cash_micros,scoped.cash_micros);
  const sameIntentCount=(await db.query('SELECT count(*)::int n FROM public.v13_production_intent WHERE account_id=$1 AND market=$2',[accountId,old.market])).rows[0].n;
  assert.equal(sameIntentCount,1);assert.equal(wireAttempts,0);
  console.log('STRATA_V2_COLD_PREPARE_ATOMIC_PASS',JSON.stringify({feeMode,claims:1,preparations:1,duplicateRefused:true,
   aboveReferenceRefused:true,expiredRefused:true,wrongFeeArtifactRefused:true,wrongOwnerRefused:true,oldSourceRefused:true,
   unsignedFallback:false,signedBookReads,feeReads,contracts:prepared.contracts,limitMicros:prepared.limit_micros,
   plannedAllInCents:prepared.planned_all_in_cents,stakeCents:1500,existingIntents:sameIntentCount,realOrders:0,wireAttempts,authority:'NONE'}));
  console.log('STRATA_V2_AFTER_DEATH_FRESH_FENCE_PASS',JSON.stringify({oldFence:String(old.fencing_token),fencingToken,oneNewSource:true,
   originalImmutable:true,staleRefused:true,oldFenceRefused:true,committedUnknownRefused:true,committedPartialRefused:true,signedReads,wireAttempts,realOrders:0,executionAuthority:'NONE'}));
 }finally{if(timer)clearInterval(timer);socket?.close();globalThis.fetch=originalFetch;}
}
