import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PDF_FREE_API_RATE_REVIEW_DECISION_SHA256} from './apiFeeRateReference';
import {readHeldProtectiveMarketFee} from './heldProtectiveMarketFee';
import {API_SOURCE_POLICY_VERSION,API_SOURCE_FORMULA_VERSION} from './apiFeeSourceStage';
const input={ownerId:'owner',accountId:'account',market:'KXBTC15M-TEST',
 sourceUrl:'strata-api-reviewed://kxbtc15m/12345678-1234-1234-1234-123456789abc',
 policyVersion:API_SOURCE_POLICY_VERSION,formulaVersion:API_SOURCE_FORMULA_VERSION,digest:'a'.repeat(64)};
const proof={ok:true,reason:'verified',monetaryFeeAuthorized:true,marketTicker:input.market,
 sourceDigest:PDF_FREE_API_RATE_REVIEW_DECISION_SHA256,verifiedAt:'2026-11-09T13:00:00.000Z',policyApproved:false as const,tradingAuthorized:false as const};
test('held market uses protective evidence without requiring or renewing an entry grant',async()=>{
 let calls=0;const at=await readHeldProtectiveMarketFee(input,{verify:async(o,a,m)=>{
 calls++;assert.deepEqual([o,a,m],[input.ownerId,input.accountId,input.market]);return proof;},fresh:()=>true});
 assert.equal(at,Date.parse(proof.verifiedAt));assert.equal(calls,1);
 assert.notEqual(input.digest,proof.sourceDigest,'commissioned observation and reviewed rate model are distinct identities');
});
for(const [label,change] of Object.entries({refused:{ok:false},unauthorized:{monetaryFeeAuthorized:false},
 wrongMarket:{marketTicker:'KXBTC15M-OTHER'},wrongDigest:{sourceDigest:'b'.repeat(64)},invalidDate:{verifiedAt:'invalid'}})){
 test(`held market rejects ${label}`,async()=>{
 await assert.rejects(readHeldProtectiveMarketFee(input,{verify:async()=>({...proof,...change}),fresh:()=>true}),/evidence_unverified/);
 });
}
test('held market rejects stale proof and unsupported fee model before provider read',async()=>{
 await assert.rejects(readHeldProtectiveMarketFee(input,{verify:async()=>proof,fresh:()=>false}),/evidence_unverified/);
 for(const changed of [{sourceUrl:'https://example.com'},{policyVersion:'wrong'},{formulaVersion:'wrong'},{digest:'malformed'}]){
 await assert.rejects(readHeldProtectiveMarketFee({...input,...changed},{verify:async()=>{throw Error('must_not_read');}}),/source_unsupported/);
 }
});
test('actual protective verifier accepts fresh protective model without reading or renewing expired entry observation',async()=>{
 const {verifyReviewedProtectiveExitFee}=await import('./reviewedProtectiveExitFee');
 const at=Date.now(),queries:string[]=[];
 const scoped={...input,ownerId:'11111111-1111-4111-8111-111111111111'};
 const verified=await readHeldProtectiveMarketFee(scoped,{verify:(owner,account,market)=>
  verifyReviewedProtectiveExitFee(owner,account,market,{
   now:()=>at,sha:()=>'a'.repeat(40),
   db:{query:async sql=>{queries.push(sql);return {rows:sql.includes('AS standing_history')?
    [{standing_history:false}]:[{grant_id:'12345678-1234-1234-1234-123456789abc',legacy_valid:true,valid_for_ms:60000}]};}},
   readFee:async market=>({ok:true,marketTicker:market,marketOpen:true,observedAtMs:at,fingerprint:'b'.repeat(64)}),
  })});
 assert.equal(verified,at);assert.equal(queries.length,2);
 for(const sql of queries){assert.doesNotMatch(sql,/\b(INSERT|UPDATE|DELETE)\b/);assert.doesNotMatch(sql,/strata_api_fee_observation_leases/);}
 assert.doesNotMatch(queries[0]!,/g\.expires_at\s*>/);
});

test('owner V3 held risk-reducing exit accepts only fresh actual issuer-backed evidence',async()=>{
 const at=Date.now(),actualDigest='c'.repeat(64),market='KXBTC15M-TEST';
 const v3={ownerId:'11111111-1111-4111-8111-111111111111',
  accountId:'owner-account',market,
  sourceUrl:'strata-owner-fee-v3://kxbtc15m/44444444-4444-4444-8444-444444444444',
  policyVersion:'strata_owner_official_monetary_fee_v3',
  formulaVersion:'standard-quadratic-0.07-v1',digest:actualDigest};
 const result={ok:true as const,reason:'owner_protective_issuer_fee_verified' as const,
  sourceDigest:actualDigest,verifiedAtMs:at,monetaryFeeAuthorized:true as const,
  tradingAuthorized:false as const,ordersSubmitted:false as const,workerStarted:false as const};
 const passed=await readHeldProtectiveMarketFee(v3,{
  verifyV3:async(owner,account,source,ticker)=>{
   assert.deepEqual([owner,account,source,ticker],
    [v3.ownerId,v3.accountId,v3.sourceUrl,v3.market]);return result;
  },clock:()=>at+1000
 });
 assert.equal(passed,at);
 await assert.rejects(readHeldProtectiveMarketFee(v3,{
  verifyV3:async()=>result,clock:()=>at+5000
 }),/current_issuer_unverified/);
 await assert.rejects(readHeldProtectiveMarketFee({...v3,digest:'d'.repeat(64)},{
  verifyV3:async()=>result,clock:()=>at
 }),/current_issuer_unverified/);
 await assert.rejects(readHeldProtectiveMarketFee({...v3,policyVersion:'wrong'},{
  verifyV3:async()=>{throw Error('should_not_call')},clock:()=>at
 }),/policy_identity_invalid/);
});

test('owned exit preparation binds EXIT and sealed depth recheck is an exact signed orderbook GET, not ENTRY',()=>{
 const source=readFileSync('src/lib/strata/personalExecutionSupervisor.ts','utf8');
 const executor=readFileSync('src/lib/v13-production/executor.ts','utf8');
 assert.match(executor,/this\.exchange\.market\(parent\.market, parent\.side, undefined, "EXIT"\)/);
 assert.match(source,/const depthPath=\x60\/trade-api\/v2\/markets\/\$\{encodeURIComponent\(selection\.market\)\}\/orderbook\x60/);
 assert.match(source,/sealedFinancialProtectiveExitOrder\(selection,request,await refreshSealedExitDepth\(selection\.side,now,\s*\(\)=>get\(material,depthPath,"\?depth=100"\)\)\)/);
 assert.match(source,/window\?\{window,verifyDepth:\(\)=>verifySealedExitDepthWithinWindow\(order,request,now,window,\s*signal=>get\(material,depthPath,"\?depth=100",undefined,undefined,undefined,signal\)\)\}:undefined/);
 assert.doesNotMatch(source,/session\.executor\.exchange\.market\(selection\.market\s*,\s*selection\.side/);
 assert.match(source,/if\(heldRecoveryScope\|\|\(purpose==="EXIT"&&\(apiSource\|\|durableSource\)\)\)\{\s*const verifiedAt=await readHeldProtectiveMarketFee[\s\S]*?\}else if\(apiSource\)\{\s*const checked=await verifyReviewedApiFeeSourceStage/);
});

// Run the exact bound supervisor callback, but all authority, book and
// transport effects are spies. In particular there is no signer and no POST.
const callbackSource=readFileSync('src/lib/strata/personalExecutionSupervisor.ts','utf8');
const callbackStart=callbackSource.indexOf('readMarket: async (market,side,context,purpose)=>');
const callbackEnd=callbackSource.indexOf('      fetchImpl: measuredFetch,',callbackStart);
assert.ok(callbackStart>=0&&callbackEnd>callbackStart);
const actualMarketCallback=new Function('deps','const {directRounding,heldRecoveryScope,apiSource,durableSource,alternate,ownerV3Source,activeMetadata,metadataScope,finalPublicMetadata,timingObserver,timingContext,beginExecutionStage,createFeeVerificationTiming,readOwnedEntryMarket,readHeldProtectiveMarketFee,verifyReviewedApiFeeSourceStage,verifyDurableFeeStage,finalLedger,input,sourceUrl,policyVersion,formulaVersion,digest,now,configuredStake,policyHash,get,material,publicKalshiObject,protectivePreparationDeadline,protectivePreparationScope,joinAbortableProtectiveRead,boundedProtectiveMemberBudgetQuery,db}=deps;let feeVerifiedAt=0,feeCheckedAt=0;return '+
 callbackSource.slice(callbackStart+'readMarket: '.length,callbackEnd).trim().replace(/,$/,''));

for(const mode of ['reviewed_api','durable'] as const)test('exact owned market reader routes '+mode+' normal EXIT and revocation refusal without ENTRY fallback',async()=>{
 const txn={name:'fixture-transaction'},calls:string[]=[];
 const at=Date.now(),refusal=Error('protective_mode_revoked');
 let reject=false;
 const ownInput={userId:input.ownerId,accountId:input.accountId};
 const sourceUrl=mode==='reviewed_api'?input.sourceUrl:'strata-durable-owner-fee://12345678-1234-4123-8123-123456789abc';
 const deps={
  directRounding:null,heldRecoveryScope:null,apiSource:mode==='reviewed_api',durableSource:mode==='durable',
  activeMetadata:null,metadataScope:()=>assert.fail('unexpected metadata reuse'),now:()=>at,
  input:ownInput,sourceUrl,policyVersion:input.policyVersion,formulaVersion:input.formulaVersion,digest:input.digest,
  finalLedger:{currentTransaction:()=>txn},beginExecutionStage:()=>()=>{},
  createFeeVerificationTiming:()=>({snapshot:()=>[],probe:()=>assert.fail('fixture does not ask provider')}),
  readOwnedEntryMarket:async (opt:{purpose:string;verifyFee:(clock:number)=>Promise<number>})=>{
   assert.equal(opt.purpose,'EXIT');return opt.verifyFee(at);
  },
  readHeldProtectiveMarketFee:async (scope:unknown,_options:unknown,bound:unknown)=>{
   calls.push('PROTECTIVE_EXIT');
   assert.deepEqual(scope,{ownerId:input.ownerId,accountId:input.accountId,market:input.market,sourceUrl,
    policyVersion:input.policyVersion,formulaVersion:input.formulaVersion,digest:input.digest});
   assert.equal(bound,txn);if(reject)throw refusal;return at;
  },
  verifyReviewedApiFeeSourceStage:()=>assert.fail('normal EXIT must not renew reviewed ORDER_ENTRY'),
  verifyDurableFeeStage:()=>assert.fail('normal EXIT must not invoke durable ENTRY'),
 };
 const market=actualMarketCallback(deps);
 assert.equal(await market(input.market,'YES',undefined,'EXIT'),at);
 assert.equal(await market(input.market,'YES',undefined,'EXIT'),at);
 reject=true;
 await assert.rejects(market(input.market,'YES',undefined,'EXIT'),e=>e===refusal);
 assert.deepEqual(calls,['PROTECTIVE_EXIT','PROTECTIVE_EXIT','PROTECTIVE_EXIT']);
});

import {readOwnedEntryMarket} from './ownedEntryMarketRead';
test('EXIT purpose cannot acquire any entry metadata phase or direct rounding even with stale context',async()=>{
 const at=Date.now(),market=input.market,event=market+'-EVENT';
 const publicReads:string[]=[];
 const unexpected=()=>assert.fail('exit must not acquire/discard entry-owned evidence');
 const payloads:Record<string,unknown>={
  '/series/KXBTC15M':{series:{ticker:'KXBTC15M',exchange_index:2,fee_type:'quadratic',fee_multiplier:'1'}},
  ['/markets/'+market]:{market:{ticker:market,event_ticker:event,exchange_index:2,status:'active',price_level_structure:'deci_cent',
   price_ranges:[{start:'0.0000',end:'1.0000',step:'0.0010'}],
   close_time:new Date(at+900000).toISOString(),latest_expiration_time:new Date(at+960000).toISOString()}},
  ['/events/'+event]:{event:{event_ticker:event,series_ticker:'KXBTC15M',exchange_index:2,fee_type_override:null,fee_multiplier_override:null}},
  '/series/fee_changes?series_ticker=KXBTC15M&show_historical=false':{series_fee_change_arr:[],cursor:''},
  ['/events/fee_changes?event_ticker='+event+'&limit=100']:{event_fee_changes:[],cursor:''},
 };
 for(const apiSource of [true,false])for(const withContext of [false,true]){
  let feeCalls=0,bookCalls=0;publicReads.length=0;
  const got=await readOwnedEntryMarket({market,side:'YES',purpose:'EXIT',now:()=>at,
   ...(withContext?{context:{stage:'prepare' as const,evaluationId:'stale',marketTicker:market,evaluatedAtMs:at,btcProviderAgeMs:0,btcReceiveAgeMs:0,marketAgeMs:0}}:{}),
   apiSource,durableSource:!apiSource,activeMetadata:{source:{evaluationId:'stale'},consume:unexpected,discard:unexpected} as never,
   metadataScope:unexpected,finalPublicMetadata:unexpected,finalDurableMetadata:unexpected,publicFetch:unexpected,
   readDirectRounding:unexpected,
   verifyFee:async (...args)=>{feeCalls++;assert.deepEqual(args,[at,undefined,undefined,undefined,undefined]);return at;},
   readBook:async()=>{bookCalls++;return {orderbook_fp:{yes_dollars:[['0.4500','100']],no_dollars:[['0.4800','100']]}};},
   readPublic:async path=>{publicReads.push(path);assert.ok(path in payloads);return payloads[path];},
   configuredStakeCents:500,policyVersion:input.policyVersion,sourceUrl:input.sourceUrl,formulaVersion:input.formulaVersion,
   artifactDigest:input.digest,policyHash:'c'.repeat(64),
  });
  assert.equal(bookCalls,1);assert.equal(feeCalls,1);assert.equal(got.observedAtMs,at);assert.equal(got.fee.verifiedAtMs,at);
  assert.equal(got.bestBidDollars,'0.4500');assert.equal(got.publicMetadataCapture,undefined);
  assert.deepEqual(publicReads.sort(),Object.keys(payloads).sort());
 }
});


test('normal protective exit uses the committed sealed request with independent depth and signed fencing',()=>{
 const source=readFileSync('src/lib/strata/personalExecutionSupervisor.ts','utf8');
 const executor=readFileSync('src/lib/v13-production/executor.ts','utf8');
 const ledger=readFileSync('src/lib/v13-production/ledger.ts','utf8');
 const signed=readFileSync('src/lib/strata/ownerFeeEmergencyExitSignedDispatch.ts','utf8');
 const exit=source.slice(source.indexOf('dispatchProtectiveExit: async selection'),source.indexOf('recoverProtectiveExits: async'));
 const prepare=executor.slice(executor.indexOf('async prepareExitWithCommittedRequest'),executor.indexOf('dispatch(id: string)'));
 assert.doesNotMatch(exit,/SELECT request FROM public\.v13_production_intent/);
 // Do not start the held thesis clock during a slow independent quote/fee
 // request. Still rerun the actual held strategy and read its immutable ID
 // in the committed financial transaction.
 assert.match(prepare,/await this\.reconcile\(\);\s*deadline\?\.check\(\);\s*const \[market\]=await Promise\.allSettled\(\[\s*this\.exchange\.market\([^\n]+, "EXIT"\),\s*\]\);\s*if\(market.status==="rejected"&&market.reason instanceof ProtectivePreparationInterrupted\)throw market.reason;[\s\S]*?const \[held\]=await Promise\.allSettled\(\[\s*direct\.captureHeld/);
 assert.match(prepare,/held\.value!==directHeldId[\s\S]+direct\.readHeldExact\(tx,intentHeldId!,parentId,this\.now\(\)\)/);
 assert.match(prepare,/this\.now\(\) - book\.observedAtMs <= p\.maxQuoteAgeMs[\s\S]+this\.now\(\) - book\.fee\.verifiedAtMs <= p\.maxFeeEvidenceAgeMs/);
 const reserve=readFileSync('src/lib/strata/ownerFeeEmergencyExitReserve.ts','utf8');
 const sealed=readFileSync('src/lib/strata/ownedProtectiveFinancialIntent.ts','utf8');
 assert.match(exit,/await session\.executor\.prepareExitWithCommittedRequest[\s\S]+postCommitProtectiveWindow\(sealFreshness,now\)[\s\S]+sealFinancialProtectiveExitRequest\(selection,request\)[\s\S]+if\(window\)advisoryPublicRead=beginProtectiveAdvisoryPublicRead\([\s\S]+?\},window\.signal\)[\s\S]+await reserveOwnedEmergencyExitProof\([\s\S]+verifySealedExitDepthWithinWindow\(order,request,now,window/);
 assert.match(sealed,/refreshSealedExitDepth\(financial\.side,now,\(\)=>joinAbortableProtectiveRead\(window\.signal,\s*\(\)=>read\(window\.signal\)\)[\s\S]+window\.check\(\);\s*assertSealedFinancialProtectiveExitDepth\(order,financial,depth\)/);
 assert.match(reserve,/const \[depthResult,inspection\]=await Promise\.allSettled\(\[depth,proof\]\);\s*if\(depthResult\.status==="rejected"\)throw depthResult\.reason;\s*window\.check\(\);\s*if\(inspection\.status==="rejected"\)throw inspection\.reason;\s*inspected=inspection\.value;[\s\S]*?if\(inspected\.diagnosticEligible!==true\|\|inspected\.tradingAuthorized!==false\)\s*return deny\(inspected\.reason\);[\s\S]*?await checkoutWhileProtectiveWindowOpen\(db,independent\.window\)[\s\S]*?INSERT INTO private\.strata_emergency_exit_reservations/);
 assert.match(exit,/if \(!reservation\.reservationPrepared \|\| !reservation\.reservationId\) \{\s*throw new Error\(reservation\.reason\);\s*\}[\s\S]+await dispatchReviewedProtectiveExitOnce\(\{[\s\S]+reservationId: reservation\.reservationId,\s*material, order, lease,/);
 assert.match(prepare,/return this\.ledger\.transaction[\s\S]+INSERT INTO v13_production_intent[\s\S]+JSON\.stringify\(request\)[\s\S]+return Object\.freeze\(\{id, request:Object\.freeze\(request\),\s*\.\.\.\(direct\?\{\s*sealFreshness:Object\.freeze\(\{originalOldestMs:source\.original_oldest_ms,marketCloseMs:source\.market_close_ms,\s*maxQuoteAgeMs:p\.maxQuoteAgeMs\}\),/);
 assert.match(ledger,/await tx\.query\("COMMIT"\);[^\n]*\n\s*return result;/);
 assert.match(signed,/JOIN public\.v13_production_intent i ON i\.account_id=a\.id AND i\.client_order_id=r\.client_order_id/);
});
