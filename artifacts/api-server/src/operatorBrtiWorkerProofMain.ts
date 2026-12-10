import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {BUILD_PROVENANCE} from './lib/buildProvenance';

let probeStage='scope';let feedDiagnostic:Record<string,unknown>|undefined;
/** Explicit exact-image qualification only; NOT a customer trading worker.
 * ProductionWorker.tick and DirectEntrySource.capture are the real classes.
 * Their ledger/executor ports are isolated read-only fixtures with no signer,
 * cash authority or database. BRTI and public market GETs are real. The receipt
 * states this boundary and cannot be used for owner consent or live authority. */
async function child(sha:string){
 const bootedAtMs=Date.now(),bootId=randomUUID();let withheld=false,droppedFastFrames=0,signedFeedConnections=0,httpGets=0,prepareCalls=0,dispatchCalls=0;
 const originalFetch=globalThis.fetch,OriginalSocket=globalThis.WebSocket;
 process.env.DATABASE_URL='postgresql://brti_probe:brti_probe@127.0.0.1:1/no_database';
 for(const key of ['LIVE_EXECUTION_ENABLED','V13_PRODUCTION_EXECUTION_ENABLED','STRATA_LIVE_DECISION_ANALYTICS_ENABLED','FORWARD_TEST_PRODUCTION_WORKER_ENABLED'])process.env[key]='false';
 globalThis.fetch=(async(input:Parameters<typeof fetch>[0],init?:RequestInit)=>{
  const request=input instanceof Request?input:null,url=new URL(request?request.url:String(input));
  assert.equal(String(init?.method??request?.method??'GET').toUpperCase(),'GET','worker_probe_write_transport_denied');
  assert.equal(url.origin,'https://external-api.kalshi.com','worker_probe_other_provider_denied');
  assert.ok(/^\/trade-api\/v2\/(markets|events|series)(\/|$)/.test(url.pathname),'worker_probe_account_transport_denied');
  assert.ok(++httpGets<=30,'worker_probe_read_budget');
  const timeout=AbortSignal.timeout(5000),signal=init?.signal??request?.signal;
  return originalFetch(input,{...init,redirect:'error',signal:signal?AbortSignal.any([signal,timeout]):timeout});
 }) as typeof fetch;
 globalThis.WebSocket=new Proxy(OriginalSocket,{construct(target,args){
  assert.equal(String(args[0]),'wss://external-feeds.kalshi.com/trade-api/v2/external-feeds','worker_probe_socket_host_denied');
  assert.ok(++signedFeedConnections<=1,'worker_probe_connection_budget');
  const socket=Reflect.construct(target,args) as WebSocket,add=socket.addEventListener.bind(socket),send=socket.send.bind(socket);
  socket.send=((data:Parameters<WebSocket['send']>[0])=>{
   assert.equal(typeof data,'string');const m=JSON.parse(String(data));
   assert.ok(m.cmd==='subscribe'&&Array.isArray(m.params?.channels)&&m.params.channels.every((v:unknown)=>v==='cfbenchmarks_value'||v==='cfbenchmarks_value_5hz')||m.cmd==='update_subscription'&&m.params?.action==='indexlist','worker_probe_socket_mutation_denied');
   send(data);
  }) as WebSocket['send'];
  socket.addEventListener=((type:string,listener:((event:MessageEvent)=>void)|{handleEvent(event:MessageEvent):void}|null,options?:unknown)=>{
   if(type!=='message'||!listener)return add(type,listener as never,options as never);
   return add('message',((event:MessageEvent)=>{
    if(withheld&&typeof event.data==='string'){
     try{if(JSON.parse(event.data).type==='cfbenchmarks_value_5hz'){droppedFastFrames++;return;}}catch{/* real parser owns invalid frames */}
    }
    if(typeof listener==='function')listener.call(socket,event);else listener.handleEvent(event);
   }) as never,options as never);
  }) as WebSocket['addEventListener'];
  return socket;
 }});
 probeStage='modules';const {pool}=await import('@workspace/db');
 // Even a new accidental import cannot use the configured production database.
 pool.query=(async()=>{throw Error('worker_probe_database_denied');}) as typeof pool.query;
 pool.connect=(async()=>{throw Error('worker_probe_database_denied');}) as typeof pool.connect;
 const {startKalshiBrtiShadowFeed,readKalshiBrtiShadowStatus}=await import('./lib/kalshiBrtiShadowStream');
 const {DirectEntrySource}=await import('./lib/v13-production/directEntrySource');
 const {ProductionWorker}=await import('./lib/v13-production/worker');
 probeStage='socket';const stream=startKalshiBrtiShadowFeed();
 const delay=(ms:number)=>new Promise<void>(r=>setTimeout(r,ms));
 try{
  const deadline=Date.now()+20000;while(!readKalshiBrtiShadowStatus().fastSourceFresh){if(Date.now()>=deadline){const s=readKalshiBrtiShadowStatus();feedDiagnostic={state:s.state,fastState:s.fastState,lastError:s.lastError,fastLastError:s.fastLastError,fastMessageGaps:s.fastMessageGaps,hasFastTick:s.fastIndex!==null,connectionEstablishedAtMs:s.connectionEstablishedAtMs};throw Error('worker_probe_authenticated_feed_unavailable');}await delay(100);}
  probeStage='worker_assembly';const account='orders-disabled-brti-'+bootId,owner=randomUUID();
  const source=DirectEntrySource.marketObservation({accountId:account,ownerId:owner,worker:{holderId:'orders-disabled-image-proof',fencingToken:'1',credentialFingerprint:'a'.repeat(64),releaseSha:sha}});
  const fixture={query:async(sql:string,args?:unknown[])=>{
   assert.match(sql.trim(),/^SELECT /,'worker_probe_database_write_denied');assert.equal(args?.[0],account);
   if(sql.startsWith('SELECT id,market,side,quantity_hundredths::text FROM v13_production_position'))return {rows:[]};
   if(sql.startsWith('SELECT l.execution_account_id FROM private.kalshi_account_worker_lease'))return {rows:[{execution_account_id:account}]};
   throw Error('worker_probe_unexpected_fixture_query');
  }};
  const executor={ledger:{pool:fixture,accountId:account},exchange:{mode:'LIVE'},accountOwnerUserId:owner,
   independentSourceBound:true,now:Date.now,reconcile:async()=>undefined,
   captureIndependentEntry:()=>source.capture(fixture as unknown as Parameters<typeof source.capture>[0]),
   prepareEntry:async()=>{prepareCalls++;throw Error('worker_probe_order_preparation_denied');},
   dispatch:async()=>{dispatchCalls++;throw Error('worker_probe_order_dispatch_denied');}};
  const worker=new ProductionWorker(executor as unknown as import('./lib/v13-production/executor').ProductionExecutor,2500,()=>{},()=>true,async()=>{},undefined,null,true);
  probeStage='fresh_tick';const requestedAtMs=Date.now();await worker.tick();const consumed=source.readConsumedBrtiDiagnostic();
  assert.ok(consumed?.current&&consumed.providerAtMs>requestedAtMs&&consumed.providerAtMs>bootedAtMs,'worker_probe_no_fresh_consumption');
  assert.equal(prepareCalls,0);assert.equal(dispatchCalls,0);
  // Withhold real 5Hz frames, without inventing a price or moving any clock.
  probeStage='stale_tick';withheld=true;await delay(3500);assert.equal(source.readConsumedBrtiDiagnostic()?.current,false,'worker_probe_expiry_not_enforced');
  let staleReason='';const staleAt=Date.now();try{await worker.tick();}catch(e){staleReason=e instanceof Error?e.message:'';}
  assert.match(staleReason,/brti_decision_(timeout|unavailable|continuity_lost|stale_or_replayed)/,'worker_probe_stale_feed_not_blocked');
  const staleElapsedMs=Date.now()-staleAt;assert.ok(staleElapsedMs<5500&&droppedFastFrames>0);
  probeStage='missing_tick';stream.stop();let missingReason='';try{await worker.tick();}catch(e){missingReason=e instanceof Error?e.message:'';}
  assert.match(missingReason,/brti_decision_(unavailable|continuity_lost)/,'worker_probe_missing_feed_not_blocked');
  assert.equal(prepareCalls,0);assert.equal(dispatchCalls,0);
  console.log(JSON.stringify({event:'brti_worker_image_child_receipt',version:1,releaseSha:sha,sourceSha256:BUILD_PROVENANCE!.sourceSha256,
   bootId,bootedAtMs,pid:process.pid,scope:'ISOLATED_WORKER_PORTS_REAL_AUTHENTICATED_FEED',path:'ProductionWorker.tick -> DirectEntrySource.capture -> authenticated BRTI reader',
   fixtureAccount:true,customerAccountStarted:false,feeAuthorityEvaluated:false,consumed,staleReason,staleElapsedMs,missingReason,
   droppedFastFrames,httpGets,signedFeedConnections,prepareCalls,dispatchCalls,outboundOrders:0,outboundTransfers:0,databaseWrites:0,tradingAuthority:false}));
 }finally{stream.stop();await pool.end();}
}
async function main(){
 const args=process.argv.slice(2),isChild=args[0]==='--child';
 assert.equal(args.length,3);assert.equal(args[0],isChild?'--child':'--orders-disabled-worker-proof');assert.equal(args[1],'--expected-sha');
 const sha=args[2]!;assert.match(sha,/^[a-f0-9]{40}$/);assert.ok(BUILD_PROVENANCE);assert.equal(BUILD_PROVENANCE.revision,sha);assert.equal(process.env.RAILWAY_GIT_COMMIT_SHA,sha);assert.equal(process.env.NODE_ENV,'production');
 for(const key of ['STRATA_LIVE_BRTI_ENABLED','STRATA_CF_BRTI_SHADOW_ENABLED','STRATA_CF_BRTI_5HZ_SHADOW_ENABLED'])assert.equal(process.env[key],'true');assert.equal(process.env.STRATA_LIVE_BRTI_SHA,sha);
 if(isChild){await child(sha);return;}
 const allowed=['PATH','Path','SystemRoot','WINDIR','TEMP','TMP','NODE_ENV','KALSHI_API_ENVIRONMENT','KALSHI_INDEX2_API_KEY_ID','KALSHI_INDEX2_PRIVATE_KEY','RAILWAY_GIT_COMMIT_SHA','STRATA_LIVE_BRTI_ENABLED','STRATA_LIVE_BRTI_SHA','STRATA_CF_BRTI_SHADOW_ENABLED','STRATA_CF_BRTI_5HZ_SHADOW_ENABLED'];
 const env=Object.fromEntries(allowed.filter(k=>process.env[k]).map(k=>[k,process.env[k]!]));const receipts:Record<string,unknown>[]=[];
 for(let n=0;n<2;n++){
  const output=await new Promise<string>((resolve,reject)=>{const p=spawn(process.execPath,[process.argv[1]!,'--child','--expected-sha',sha],{env,stdio:['ignore','pipe','pipe']});let stdout='';let stderr='';p.stdout.on('data',b=>{stdout+=String(b);if(stdout.length>131072)p.kill();});p.stderr.on('data',b=>{stderr+=String(b);if(stderr.length>131072)p.kill();});const timer=setTimeout(()=>p.kill(),45000);p.once('error',reject);p.once('exit',code=>{clearTimeout(timer);code===0?resolve(stdout):reject(Object.assign(Error('worker_probe_child_failed'),{childDiagnostic:stderr.split(/\r?\n/).flatMap(line=>{try{const v=JSON.parse(line);return v.event==='brti_worker_image_proof_failed'?[{reason:v.reason,stage:v.stage,errorType:v.errorType,feed:v.feed}]:[];}catch{return [];}})}));});});
  const rows=output.split(/\r?\n/).flatMap(line=>{try{const value=JSON.parse(line);return value.event==='brti_worker_image_child_receipt'?[value]:[];}catch{return [];}});
  assert.equal(rows.length,1,'worker_probe_receipt_missing');receipts.push(rows[0]);
 }
 assert.notEqual(receipts[0]!.bootId,receipts[1]!.bootId);assert.notEqual(receipts[0]!.pid,receipts[1]!.pid);
 console.log(JSON.stringify({event:'brti_worker_image_restart_receipt',version:1,releaseSha:sha,sourceSha256:BUILD_PROVENANCE.sourceSha256,restartedProcesses:2,
  receipts,outboundOrders:0,outboundTransfers:0,productionDatabaseAccess:false,customerWorkerStarted:false,tradingAuthority:false}));
}
const timer=setTimeout(()=>{console.error(JSON.stringify({event:'brti_worker_image_proof_failed',reason:'deadline'}));process.exit(1);},100000);
main().catch(e=>{console.error(JSON.stringify({event:'brti_worker_image_proof_failed',reason:e instanceof Error&&/^(worker_probe_|brti_decision_|direct_entry_|direct_live_)[a-z_]+$/.test(e.message)?e.message:'scope_or_release_or_probe_check_failed',stage:probeStage,...(feedDiagnostic?{feed:feedDiagnostic}:{}),errorType:e instanceof Error?e.name:'unknown',...(e.childDiagnostic?{child:e.childDiagnostic}:{}),tradingAuthority:false}));process.exitCode=1;}).finally(()=>clearTimeout(timer));
