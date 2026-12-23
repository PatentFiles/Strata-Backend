import assert from "node:assert/strict";
import test from "node:test";
import { assessV5ReleaseQualification, type V5ExecutedMarketOutcome } from "./qualification";
import { WARREN_V5_BOT_ID, WARREN_V5_PARAMETER_HASH } from "./spec";
import type { CalibrationArtifact } from "./probability";
const at=Date.parse("2026-12-23T12:00:00.000Z");
const digest="a".repeat(64);
function model(n=500):CalibrationArtifact {
 const score={markets:100,brier:0.08,logLoss:0.2,expectedCalibrationError:0.022};
 return {version:"WARREN_V5_CALIBRATION_1",method:"PLATT_LOGISTIC",
  inputDigest:digest,trainedThroughMs:at-60*24*900000,evaluatedThroughMs:at-900000,
  sampleCounts:{train:Math.floor(n*0.6),validation:Math.floor(n*0.2),
    test:n-Math.floor(n*0.6)-Math.floor(n*0.2)},
  intercept:0,slope:1,validation:{raw:score,calibrated:score},
  holdout:{raw:score,calibrated:score},admittedForOpportunityScreening:true,refusal:null};
}
function finished(n=120,rate=0.65):V5ExecutedMarketOutcome[]{
 return Array.from({length:n},(_,i)=>({
  ticker:"KXBTC15M-TEST-"+String(i).padStart(6,"0"),
  observedAtMs:at-(n-i)*900_000-30_000,
  closeMs:at-(n-i)*900_000,
  filledContracts:2,closedWin:i<n*rate,realizedNetMicros:i<n*rate?"150000":"-100000",
  actualTotalFeesMicros:"4000",cashLedgerDigest:digest,settlementReceiptDigest:digest,
  source:"SIGNED_KALSHI_FILL_AND_SETTLEMENT_V1" as const
 }));
}
test("V5 is independently versioned; cannot silently inherit V4/Champion authority",()=>{
 assert.equal(WARREN_V5_BOT_ID,"strike-quantitative-v5");
 assert.match(WARREN_V5_PARAMETER_HASH,/^[a-f0-9]{64}$/);
});
test("17-market observed directional win rate cannot qualify as profitable executed evidence",()=>{
 const result=assessV5ReleaseQualification({calibration:model(17),
  completedTrades:[],evidenceObservedAtMs:at});
 assert.equal(result.admitted,false);
 assert.equal(result.reason,"V5_MODEL_NOT_INDEPENDENTLY_QUALIFIED");
 assert.equal(result.actualWinRate,null);
});
test("model with no verified fills cannot qualify even if theoretical calibration passes",()=>{
 const result=assessV5ReleaseQualification({calibration:model(),
  completedTrades:[],evidenceObservedAtMs:at});
 assert.equal(result.admitted,false);
 assert.equal(result.reason,"V5_INSUFFICIENT_ACTUAL_CLOSED_FILLED_MARKETS");
});
test("positive gross win rate with negative net receipts still fails",()=>{
 const rows=finished(120,0.65).map(x=>({...x,realizedNetMicros:"-10000"}));
 const result=assessV5ReleaseQualification({calibration:model(),
  completedTrades:rows,evidenceObservedAtMs:at});
 assert.equal(result.admitted,false);
 assert.equal(result.reason,"V5_REALIZED_NET_PROFIT_NOT_ESTABLISHED");
});
test("synthetic qualified fixture requires positive real-outcome net, never claims 85% guarantee",()=>{
 const result=assessV5ReleaseQualification({calibration:model(),completedTrades:finished(),
  evidenceObservedAtMs:at});
 assert.equal(result.admitted,true);
 assert.equal(result.exceeds85PercentWith95PercentConfidence,false);
 assert.ok(result.lower95WinRate! > 0.5 && result.lower95WinRate! < 0.65);
});
test("duplicated markets, changed signed scope and fake timestamps fail qualification",()=>{
 const rows=finished();
 const duplicate=[...rows,rows[0]!];
 const bad=assessV5ReleaseQualification({calibration:model(),
  completedTrades:duplicate,evidenceObservedAtMs:at});
 assert.equal(bad.admitted,false);
 assert.equal(bad.reason,"V5_AUTHENTIC_COMPLETED_MARKET_EVIDENCE_INVALID");
 const foreign=assessV5ReleaseQualification({calibration:model(),
  completedTrades:rows.map((r,i)=>i? r:{...r,source:"SYNTHETIC" as any}),evidenceObservedAtMs:at});
 assert.equal(foreign.admitted,false);
 const future=assessV5ReleaseQualification({calibration:model(),
  completedTrades:rows.map((r,i)=>i? r:{...r,closeMs:at+1}),evidenceObservedAtMs:at});
 assert.equal(future.admitted,false);
});
test("underfilled sample or poor calibration cannot be substituted by 85% raw accuracy",()=>{
 const samples=finished(99,0.9);
 assert.equal(assessV5ReleaseQualification({calibration:model(),completedTrades:samples,evidenceObservedAtMs:at}).admitted,false);
 const m=model();m.holdout.calibrated.expectedCalibrationError=0.4;
 assert.equal(assessV5ReleaseQualification({calibration:m,completedTrades:finished(),evidenceObservedAtMs:at}).admitted,false);
});
