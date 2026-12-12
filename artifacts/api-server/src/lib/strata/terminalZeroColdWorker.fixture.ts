import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {constants,createPublicKey,verify} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import {DirectEntrySource,type V2RecrossProducerWitness} from '../v13-production/directEntrySource';
import {ProductionLedger,type Account} from '../v13-production/ledger';
import {digest,type Request} from '../v13-production/types';
import {recordVerifiedRecrossSourceV2} from '../v13-production/verifiedTerminalZeroRecrossSourceV2';
import {ACQUIRE_LEASE_SQL,ARM_LEASE_SQL,RELEASE_LEASE_SQL} from './accountScopedExecution';
import {readOwnedKalshiFeeds,personalAccountSnapshot} from './personalExchangeRead';
import {getScopedKalshiJson} from '../kalshiAccountClient';
import {openDecisionBrtiConnection} from '../brtiDecisionPublisher';
import {parseKalshiFastBrtiTick} from '../cfBenchmarksFastReference';
import {heldPolicyHash} from './ownerHoldToSettlement';
import {lockOwnedAccountPolicy} from './accountProductionSession';

export async function runColdWorkerRecross(db:Pool,old:any){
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
 let signedReads=0, wireAttempts=0;
 const originalFetch=globalThis.fetch;
 const freshRead=async()=>{
  const read=await readOwnedKalshiFeeds(material,Date.now(),(creds,path,query='',fetcher,host,owner,signal)=>
   getScopedKalshiJson(creds,path,query,globalThis.fetch,'https://external-api.kalshi.com',owner,signal));
  assert.ok(read.ok,JSON.stringify(read));
  const snapshot=personalAccountSnapshot({subaccount:1,exchangeIndex:2,keyFingerprint:fingerprint},read,requests);
  assert.ok('identity' in snapshot&&snapshot.authenticated&&snapshot.complete,JSON.stringify(snapshot));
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
  else if(u.pathname==='/trade-api/v2/markets/'+market.ticker){body={market};}
  else if(u.pathname.endsWith('/orderbook')){body={orderbook_fp:{yes_dollars:[['0.4500','100.00']],no_dollars:[['0.5400','100.00']]}};}
  else throw Error('cold_rehearsal_unknown_read '+u.pathname);
  const response=new Response(JSON.stringify(body),{status:200,headers:{'content-type':'application/json'}});
  Object.defineProperty(response,'url',{value:u.href});return response;
 };
 let socket:ReturnType<typeof openDecisionBrtiConnection>|undefined;
 let timer:ReturnType<typeof setInterval>|undefined;
 try{
  // The prior process truly died and cold PostgreSQL proved flat/zero attempts.
  // Obtain new signed reads before touching lease; this is only the fixture's
  // lease row, not a call to user ARM/START or production recovery.
  await new Promise(r=>setTimeout(r,Math.max(0,old.body.originalOldestAtMs+5100-Date.now())));
  const prior=await freshRead();assert.equal(prior.snapshot.positions.length,0);
  const [prev]=(await db.query('SELECT * FROM private.kalshi_account_worker_lease WHERE execution_account_id=$1',[accountId])).rows;
  const holderId='cold-disposable-restart',now=new Date().toISOString();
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
  console.log('STRATA_V2_AFTER_DEATH_FRESH_FENCE_PASS',JSON.stringify({oldFence:String(old.fencing_token),fencingToken,oneNewSource:true,
   originalImmutable:true,staleRefused:true,oldFenceRefused:true,committedUnknownRefused:true,committedPartialRefused:true,signedReads,wireAttempts,realOrders:0,executionAuthority:'NONE'}));
 }finally{if(timer)clearInterval(timer);socket?.close();globalThis.fetch=originalFetch;}
}
