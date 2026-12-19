import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';
import {WARREN_VALUE_V3 as S,WARREN_VALUE_SPEC_HASH,digest,canonical} from './spec';import {valueSettlement} from './model';
import {fillCash,cashReservation,verifyFees} from './fees';import {evaluateDecision,evaluateExit,riskBudget} from './economics';
import {evaluateQualification,verifyQualification,probabilityBounds} from './qualification';import {executionDiagnostics} from './telemetry';
import {input,fee,book,risk,dataset,START,CLOSE,AT,TICKER,ACCOUNT,ID,clone} from './fixtures.test-support';
function evidence(){const d=dataset('RECORDED_MARKET_OUTCOMES'),now=d.testEndMs+1,r=evaluateQualification(d,now),a={dataset:d,report:r};const p=verifyQualification(a,digest(a),now);assert.ok(p,JSON.stringify(r.reasons));return {proof:p,now};}
test('independent immutable version contains no inherited crossing or 52/53 policy',()=>{
 assert.equal(S.id,'warren-independent-value-v3');assert.equal(S.version,'1.0.0');assert.equal(S.initialMaxEntryContracts,1);assert.equal(S.minimumNetEdgeMicros,30000);
 for(const file of ['spec','model','fees','economics','qualification','lifecycle']){
  const source=readFileSync('src/lib/warren-value/v3/'+file+'.ts','utf8');assert.doesNotMatch(source,/from\s+['"][^'"]*(?:base-strategy|v13-strategy|warren-runtime|warrenBuffett)/);
 }
 for(const bad of [NaN,Infinity,undefined,new Date(),new Map(),{x:undefined}])assert.throws(()=>canonical(bad));
});
test('final average retains covariance and uses observed samples, not a spot crossing',()=>{
 const i=input(CLOSE-30000),v=valueSettlement(i);assert.equal(v.observedSamples,30);assert.equal(v.remainingSamples,30);
 const sum=i.ticks.filter(t=>t.sourceAtMs>CLOSE-60000).reduce((n,t)=>n+Number(t.priceUsd),0);
 assert.ok(Math.abs(v.requiredRemainingAverageUsd-(60*50000-sum)/30)<1e-7);
 assert.ok(Math.abs(v.settlementStdDevUsd-v.sigmaUsdPerSqrtSecond*Math.sqrt(30*31*61/6)/60)<1e-9);
 assert.equal(v.probabilityCalibrated,false);assert.equal(v.executionAuthority,'NONE');
});
for(const [name,mutate] of [
 ['future tick',(i:any)=>{i.ticks.at(-1).sourceAtMs=i.nowMs+1;}],['gap',(i:any)=>{i.ticks.splice(100,1);}],[ 'wrong market',(i:any)=>{i.market='OTHER';}],
 ['fake accumulator',(i:any)=>{i.window.averageUsd='99999';}],['wrong count',(i:any)=>{i.window.count++;}],['wrong source',(i:any)=>{i.reference='COINBASE';}],
 ['stale',(i:any)=>{i.nowMs+=4000;}],['finished',(i:any)=>{i.nowMs=i.closeMs;}],['unordered',(i:any)=>{i.ticks.reverse();}],
] as const)test('model rejects '+name,()=>{const i=input(CLOSE-30000);mutate(i);assert.throws(()=>valueSettlement(i));});
test('fees use exact microdollars and supported account grid; reserves are not sale fees',()=>{
 const f=fee();assert.equal(fillCash(f,'IOC','BUY',500000,100).cashMicros,'517500');assert.equal(fillCash(f,'IOC','SELL',500000,100).cashMicros,'482500');
 assert.equal(fillCash(f,'POST_ONLY_GTC','BUY',500000,100).cashMicros,'504400');
 assert.equal(fillCash(fee(AT+5,{precision:'NON_DIRECT_0_01'}),'IOC','BUY',500000,100).cashMicros,'520000');
 assert.equal(cashReservation(f,'IOC',500000,100).exitCashMicros,'10000');assert.equal(fillCash(f,'IOC','SELL',500000,100).netFeeMicros,'17500');
 assert.equal(fillCash(f,'IOC','BUY',500000,1).cashMicros,'5200');assert.equal(cashReservation(f,'IOC',500000,100).entryCashMicros,'520000');
});
test('fee evidence cannot switch account, clocks, precision or contents under the same digest',()=>{
 const f=fee();verifyFees(f,TICKER,ACCOUNT,AT+5);
 for(const change of [{accountBinding:'f'.repeat(64)},{takerRatePpm:0},{precision:'guessed'},{verifiedAtMs:AT+5000},{validUntilMs:AT}])assert.throws(()=>verifyFees({...f,...change} as never,TICKER,ACCOUNT,AT+5));
});
test('adaptive sizing lowers deployed cash only under explicit owner choice and never expands cap',()=>{
 assert.equal(riskBudget(risk(),AT+5).budgetMicros,'1000000');
 const reduced=risk(AT+5,{cashMicros:'53000000',liquidationEquityMicros:'53000000',highWaterEquityMicros:'55000000'});
 assert.equal(riskBudget(reduced,AT+5).budgetMicros,'530000');assert.equal(riskBudget({...reduced,sizing:'FIXED_OWNER_CAP'},AT+5).reason,'fixed_owner_budget_unfunded');
 for(const change of [{stop:true},{kill:true},{openOrders:1},{unknownOrders:1},{openPositions:1},{ownerSizingConfirmed:false},{dailyRemainingLossMicros:'0'}, {cashMicros:'50000000',liquidationEquityMicros:'50000000',highWaterEquityMicros:'100000000'}])assert.equal(riskBudget(risk(AT+5,change),AT+5).budgetMicros,'0');
 assert.throws(()=>riskBudget(risk(AT+5,{reservedMicros:'100000001'}),AT+5));
});
test('qualification requires distinct markets, independent days, costs and empirical data provenance',()=>{
 const d=dataset(),r=evaluateQualification(d,d.testEndMs+1);assert.equal(r.qualified,false);assert.ok(r.reasons.includes('synthetic_data_not_financial_evidence'));
 const schemaFixture=clone(d);schemaFixture.dataKind='RECORDED_MARKET_OUTCOMES';const r2=evaluateQualification(schemaFixture,d.testEndMs+1);
 assert.equal(r2.qualified,true,JSON.stringify(r2.reasons));assert.equal(r2.execution.every(e=>e.qualified),true);assert.equal(r2.executionAuthority,'NONE');assert.equal(r2.evidenceAuthenticity,'SOURCE_ARCHIVE_REQUIRED');
 const duplicate=clone(d);duplicate.rows[1]!.market=duplicate.rows[0]!.market;assert.throws(()=>evaluateQualification(duplicate,d.testEndMs+1));
 const future=clone(d);future.rows[0]!.settledAtMs=future.rows[0]!.closeMs-1;assert.throws(()=>evaluateQualification(future,d.testEndMs+1));
 const cost=clone(schemaFixture);for(const row of cost.rows)row.execution!.entryFeeMicros='1000000';assert.equal(evaluateQualification(cost,d.testEndMs+1).qualified,false);
});
test('qualification digest and supported cells cannot be forged or extended from synthetic data',()=>{
 const d=dataset(),r=evaluateQualification(d,d.testEndMs+1),a={dataset:d,report:r};assert.equal(verifyQualification(a,digest(a),d.testEndMs+1),null);
 const x=evidence();assert.equal(probabilityBounds({report:x.proof.report,artifactDigest:x.proof.artifactDigest},.96,x.now,x.now+120000),null);
 assert.equal(probabilityBounds(x.proof,.55,x.now,x.now+120000),null);assert.ok(probabilityBounds(x.proof,.96,x.now,x.now+120000));
 assert.equal(probabilityBounds(x.proof,.96,x.now+8*86400000,x.now+8*86400000+120000),null);
});
test('missing queue evidence independently disqualifies maker mode, not an assumed free fill',()=>{
 const d=dataset('RECORDED_MARKET_OUTCOMES');for(const r of d.rows)if(r.execution?.mode==='POST_ONLY_GTC')r.execution.queueEvidenceDigest=null;
 const report=evaluateQualification(d,d.testEndMs+1);assert.equal(report.execution.find(e=>e.mode==='POST_ONLY_GTC')!.qualified,false);assert.equal(report.execution.find(e=>e.mode==='IOC')!.qualified,true);
});
test('no order candidate solely because there is a crossing or 52-cent quote',()=>{
 const d=evaluateDecision(input(),book(),fee(),risk(),null);assert.equal(d.action,'PASS');assert.equal(d.plans.length,0);assert.equal(d.reason,'strategy_specific_probability_and_execution_evidence_required');
});
test('qualified value evaluates both sides, caps one contract, supports >53c and separates reserve from cost',()=>{
 const {proof}=evidence();const next=proof.report.testEndMs+900001,close=Math.ceil((next+120000)/900000)*900000,offset=close-CLOSE;
 const i=input();i.openMs+=offset;i.closeMs+=offset;i.nowMs+=offset;i.ticks.forEach(q=>{q.sourceAtMs+=offset;q.receivedAtMs+=offset;});
 assert.ok(valueSettlement(i).rawYesProbability>=.9);
 const b=book(i.nowMs,{yesBids:[{priceMicros:550000,quantityHundredths:1000}],noBids:[{priceMicros:400000,quantityHundredths:1000}]});
 const r=evaluateDecision(i,b,fee(i.nowMs),risk(i.nowMs),proof);assert.equal(r.action,'CANDIDATE',r.reason);assert.equal(r.plans.length,2);
 for(const p of r.plans){assert.equal(p.quantityHundredths,100);assert.equal(p.side,'YES');assert.ok(p.priceMicros>530000);assert.ok(BigInt(p.cashReservationMicros)>BigInt(p.expectedCostMicros));}
 const highFee=fee(i.nowMs,{takerRatePpm:1000000,makerRatePpm:1000000,settlementFeeMicrosPerHundredth:'1000'});assert.equal(evaluateDecision(i,b,highFee,risk(i.nowMs),proof).action,'PASS');
 const crossed=book(i.nowMs,{yesBids:[{priceMicros:600000,quantityHundredths:100}],noBids:[{priceMicros:450000,quantityHundredths:100}]});assert.equal(evaluateDecision(i,crossed,fee(i.nowMs),risk(i.nowMs),proof).action,'PASS');
});
test('latency and markouts report missing evidence as null, never interpolated profit',()=>{
 const at=AT;const r=executionDiagnostics({version:'WV3_EXECUTION_TRACE',specHash:WARREN_VALUE_SPEC_HASH,clientOrderId:'wv3-'+ID,decisionDigest:'a'.repeat(64),mode:'IOC',side:'YES',priceMicros:500000,
 points:[{stage:'DECISION',atMs:at,monotonicMs:10},{stage:'WIRE_STARTED',atMs:at+800,monotonicMs:810},{stage:'ACK',atMs:at+850,monotonicMs:860},{stage:'FIRST_FILL',atMs:at+900,monotonicMs:910}],
 futureBids:[{observedAtMs:at+1900,bidMicros:490000,bookDigest:'f'.repeat(64)}]});
 assert.equal(r.decisionToFillMs,900);assert.equal(r.preWireMs,800);assert.equal(r.wireToAckMs,50);assert.deepEqual(r.markouts.map(x=>x.priceChangeMicros),[-10000,null,null]);assert.equal(r.netProfitClaimed,false);
});

test('value-based exit compares executable net proceeds with holding value, not a momentum sign or risk reserve',()=>{
 const {proof}=evidence();const close=Math.ceil((proof.report.testEndMs+1020001)/900000)*900000,offset=close-CLOSE,i=input();
 i.openMs+=offset;i.closeMs+=offset;i.nowMs+=offset;i.ticks.forEach(t=>{t.sourceAtMs+=offset;t.receivedAtMs+=offset;});
 const position={market:TICKER,side:'YES' as const,quantityHundredths:100,accountBinding:ACCOUNT,parentSpecHash:WARREN_VALUE_SPEC_HASH,parentDecisionDigest:'a'.repeat(64)};
 const low=book(i.nowMs);assert.equal(evaluateExit(i,low,fee(i.nowMs),position,proof).action,'HOLD');
 const rich=book(i.nowMs,{yesBids:[{priceMicros:960000,quantityHundredths:100}],noBids:[{priceMicros:30000,quantityHundredths:100}]});
 const exit=evaluateExit(i,rich,fee(i.nowMs),position,proof);assert.equal(exit.action,'EXIT');assert.equal(exit.netSaleMicros,fillCash(fee(i.nowMs),'IOC','SELL',960000,100).cashMicros);
 assert.equal(evaluateExit(i,rich,fee(i.nowMs),{...position,parentSpecHash:'f'.repeat(64)},proof).action,'HOLD');
 assert.equal(evaluateExit(i,rich,fee(i.nowMs),position,null).action,'HOLD');
});
test('high adverse-selection maker markouts disqualify maker even with positive reported outcomes',()=>{
 const d=dataset('RECORDED_MARKET_OUTCOMES');for(const r of d.rows)if(r.execution?.mode==='POST_ONLY_GTC')r.execution.postFillMarkoutMicros=[-50000,-90000,-100000];
 const report=evaluateQualification(d,d.testEndMs+1);const maker=report.execution.find(e=>e.mode==='POST_ONLY_GTC')!;assert.equal(maker.qualified,false);assert.ok(maker.reasons.includes('adverse_selection_excessive'));
});
test('qualification keeps zero-trade test days in the daily stress denominator',()=>{
 const d=dataset('RECORDED_MARKET_OUTCOMES');for(const r of d.rows)if(r.observedAtMs>d.validationEndMs&&new Date(r.observedAtMs).getUTCDate()%2===0)r.execution=null;
 const report=evaluateQualification(d,d.testEndMs+1);for(const mode of report.execution){assert.equal(mode.days,report.testDays);assert.equal(mode.markets,60);assert.equal(mode.qualified,false);}
});
test('settlement fees cannot be charged again for an actual pre-settlement exit',()=>{
 const d=dataset();const r=d.rows[0]!;r.execution!.exitPriceMicros=600000;r.execution!.closedAtMs=r.closeMs-1000;r.execution!.settlementFeeMicros='1';
 assert.throws(()=>evaluateQualification(d,d.testEndMs+1),/double_counted_fee/);
});
