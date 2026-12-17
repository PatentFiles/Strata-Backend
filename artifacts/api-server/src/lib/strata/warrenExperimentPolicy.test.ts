import test from 'node:test';import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {WARREN_PROFILES,experimentDigest,verifiedExperiment,experimentFromParent,type WarrenExperiment} from '../warren-runtime/v1/experiments/profiles';
import {WarrenExitHistory,evaluateWarrenExit,verifyWarrenExitProof,type ExitSample} from '../warren-runtime/v1/experiments/exitPolicy';
import {assessValueQuote,warrenPricePermission} from '../warren-runtime/v1/experiments/valuePolicy';
import {evaluateCalibration,verifyCalibrationArtifact,calibratedBounds,type CalibrationObservation} from '../warren-runtime/v1/experiments/calibration';
import {planV13IocEntry as planWarren} from '../warren-runtime/v1/v13ExecutionPlanner';
import {planV13IocEntry as planChampion} from '../v13ExecutionPlanner';
import {ownedWarrenExit} from '../warren-runtime/v1/experiments/bindings';
const now=Date.parse('2026-12-17T12:00:00Z');
function selection(profile='persistent_exit_v1'):WarrenExperiment{const p=WARREN_PROFILES[profile]!;return {version:'WARREN_EXPERIMENT_SELECTION_V1',profile:p,profileHash:experimentDigest(p),revision:1,selectionId:randomUUID(),policyHash:'a'.repeat(64),calibrationDigest:profile==='settlement_value_v1'?'c'.repeat(64):null};}
const sample=(offset=0,changes:Partial<ExitSample>={}):ExitSample=>({atMs:now+offset,providerAtMs:now+offset-100,
 market:'KXBTC15M-SYNTHETIC',positionId:'owned-position',side:'YES',target:50000,btc:49995,velocity:-10,closeMs:now+60000,
 sigma:null,holdLowMicros:null,holdHighMicros:null,sellNetMicros:null,calibrationDigest:null,...changes});
test('profiles cannot mutate or borrow a Champion identity',()=>{
 const e=selection();assert.ok(verifiedExperiment(e));assert.equal(verifiedExperiment({...e,profile:{...e.profile,persistenceMs:0}}),null);
 assert.throws(()=>{(WARREN_PROFILES.persistent_exit_v1 as any).persistenceMs=0;});assert.equal(experimentFromParent({}),null);
 assert.throws(()=>experimentFromParent({warrenExperiment:{...e,profileHash:'x'}}),/unrecognized/);
});
test('baseline decisions remain immediate while persistence needs distinct provider observations',()=>{
 assert.equal(evaluateWarrenExit([sample()],null)?.reason,'legacy_exit');const h=new WarrenExitHistory(),e=selection();
 assert.equal(h.observe(sample(),e),null);assert.equal(h.observe(sample(1000),e),null);
 assert.equal(h.observe(sample(2000),e)?.reason,'persistent_reversal');
});
for(const [name,changed] of [['gap',{atMs:now+7000,providerAtMs:now+6900}],['duplicate',{atMs:now+1001,providerAtMs:now+900}],
 ['recovered',{btc:50010,velocity:5}],['new position',{positionId:'another'}],['new market',{market:'KXBTC15M-NEXT'}]] as const)
 test('persistence does not bridge '+name,()=>{const h=new WarrenExitHistory(),e=selection();h.observe(sample(),e);h.observe(sample(1000),e);assert.equal(h.observe(sample(2000,changed),e),null);});
test('hard adverse move exits without waiting; NO is symmetric',()=>{
 for(const side of ['YES','NO'] as const){const s=sample(0,{side,btc:side==='YES'?49970:50030,velocity:side==='YES'?-10:10});assert.equal(evaluateWarrenExit([s],selection())?.reason,'hard_adverse_move');}
});
test('recovery signal does not inherit another position history or old policy',()=>{
 const e=selection(),proof=evaluateWarrenExit([sample(),sample(1000),sample(2000)],e)!;
 const last=proof.samples.at(-1)!;const current={market:last.market,positionId:last.positionId,side:last.side,target:last.target,btc:last.btc,velocity:last.velocity,atMs:last.atMs,closeMs:last.closeMs};
 assert.equal(verifyWarrenExitProof(proof,e,current),true);assert.equal(verifyWarrenExitProof({...proof,reason:'hard_adverse_move'},e,current),false);
 assert.equal(verifyWarrenExitProof(proof,e,{...current,positionId:'foreign'}),false);
 const source={warren_experiment:e,warren_exit_proof:proof,market_ticker:last.market,btc_price:last.btc,target:last.target,velocity:last.velocity,
  evaluated_at:new Date(last.atMs).toISOString(),market_close_ms:last.closeMs,up_offer:.5,down_offer:.5};
 assert.equal(ownedWarrenExit(source,{warrenExperiment:e},{id:last.positionId,market:last.market,side:last.side}).signal,'EXIT');
 assert.throws(()=>ownedWarrenExit(source,{warrenExperiment:selection('baseline_v1')},{id:'other',market:last.market,side:last.side}));
});
test('value exit uses upper bound for sell and lower bound for hold, never sunk purchase cost',()=>{
 const e=selection('settlement_value_v1');const good=sample(0,{holdLowMicros:620000,holdHighMicros:700000,sellNetMicros:550000,calibrationDigest:e.calibrationDigest});
 assert.equal(evaluateWarrenExit([good],e),null);
 assert.equal(evaluateWarrenExit([{...good,sellNetMicros:730000}],e)?.reason,'sale_value_dominates');
 assert.equal(evaluateWarrenExit([{...good,calibrationDigest:null}],e)?.reason,'model_unavailable_legacy_exit');
});
for(const changes of [{providerAtMs:now-4000},{btc:NaN},{closeMs:now},{providerAtMs:now+1},{target:0}])
 test('invalid source never proves an exit '+JSON.stringify(changes),()=>assert.equal(evaluateWarrenExit([sample(0,changes)],selection()),null));
test('calibrated value admits above 53 cents but exact costs still determine edge',()=>{
 const e=selection('settlement_value_v1'),b={yesLowMicros:800000,yesHighMicros:900000,calibrationDigest:e.calibrationDigest!};
 const q={side:'YES' as const,askMicros:650000,bidMicros:630000,feeMicros:20000,slippageMicros:0,depthHundredths:'1000',observedAtMs:now};
 assert.equal(assessValueQuote(e,b,q,now,now+60000).ok,true);
 for(const edit of [{feeMicros:350000},{askMicros:860000},{bidMicros:500000},{depthHundredths:'99'},{observedAtMs:now-3001}])assert.equal(assessValueQuote(e,b,{...q,...edit},now,now+60000).ok,false);
 assert.equal(assessValueQuote(e,b,{...q,side:'NO'},now,now+60000).ok,false);
});
test('only the Warren planner accepts a nonforgeable separate value-price permission',()=>{
 const e=selection('settlement_value_v1'),p=warrenPricePermission(e)!,input={signal:'SCOUT' as const,direction:'UP' as const,referenceOffer:.7,maxStakeCents:500,bestAskDollars:'0.7000',askLevels:[{priceDollars:'0.7000',availableContracts:'10.00'}]};
 assert.equal(planChampion(input).ok,false);assert.equal(planWarren(input).ok,false);assert.equal(planWarren({...input,warrenPricePermission:p}).ok,true);
 assert.equal(planWarren({...input,warrenPricePermission:{...p}}).ok,false);assert.equal(warrenPricePermission(selection()),null);
});
function calibrationRows(){const rows:CalibrationObservation[]=[];const start=now-30*86400000;
 for(let day=0;day<22;day++)for(let j=0;j<30;j++){const at=start+day*86400000+j*900000;
  rows.push({market:'KXBTC15M-TEST-'+day+'-'+j,observedAtMs:at,closeMs:at+60000,settledAtMs:at+65000,
   predictedYes:.7,marketYes:.5,resolvedYes:j%10<7,sourceDigest:'d'.repeat(64)});}return rows;}
test('chronological calibration recomputes a sealed report, rejects tampering and expires',()=>{
 const rows=calibrationRows(),split=rows[419]!.settledAtMs,report=evaluateCalibration(rows,split),artifact={rows,report},hash=experimentDigest(artifact),at=report.validationEndMs+1000;
 assert.equal(report.qualified,true,JSON.stringify(report.reasons));assert.equal(report.trainingMarkets,420);assert.equal(report.validationMarkets,240);
 const proof=verifyCalibrationArtifact(artifact,hash,at);assert.ok(proof);assert.ok(calibratedBounds(proof,.7,at,at+60000));assert.equal(calibratedBounds(proof,.2,at,at+60000),null);
 assert.equal(verifyCalibrationArtifact({...artifact,report:{...report,validationBrier:0}},hash,at),null);
 assert.equal(verifyCalibrationArtifact(artifact,hash,at+8*86400000),null);assert.equal(calibratedBounds({...proof},.7,at,at+60000),null);
 assert.throws(()=>{(proof.report.bins[17] as any).low=1;});
});
test('few trades, duplicate market and future outcomes never qualify calibration',()=>{
 const rows=calibrationRows();const report=evaluateCalibration(rows.slice(0,60),rows[29]!.settledAtMs);assert.equal(report.qualified,false);
 assert.throws(()=>evaluateCalibration([...rows,rows.at(-1)!],rows[419]!.settledAtMs),/duplicate/);
 assert.throws(()=>evaluateCalibration([{...rows[0]!,observedAtMs:rows[0]!.closeMs},...rows.slice(1)],rows[419]!.settledAtMs),/future/);
});
