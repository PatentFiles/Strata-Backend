import test from 'node:test';
import assert from 'node:assert/strict';
import { marketRegime, quantSwarmReport } from './swarm';
import { currentIntelligence, replaceIntelligence, type IntelligenceSnapshot } from './intelligence';
import { evaluateAllStrategies, type StrategySignal } from './strategies';
import { walkForwardMomentum } from './validation';
const now=100_000;
const history=Array.from({length:16},(_,i)=>100000n+BigInt(i)*100n);
const snapshot: IntelligenceSnapshot={
  observedAt:now, health:'ok', missing:[], history:history.map(String),
  prices:[{asset:'ETH-USD',chainId:null,priceUsdMicros:history[15]!,source:'fixture',observedAt:now,stale:false,executable:false}],
  gas:[{chainId:8453,baseFeeWei:1n,priorityFeeWei:1n,observedAt:now,stale:false,source:'fixture'}],
  quotes:[],whales:[],social:null,
};
const signal: StrategySignal={strategyId:'crypto-smart-swing-v1',version:'1',modeled:true,executed:false,side:'buy',asset:'ETH',chainId:8453,confidenceBps:3000,expectedNetEdgeBps:20,rationale:'fixture',blockers:[]};
test('regime validates positive history and detects trend',()=>{
  assert.equal(marketRegime(history),'uptrend');
  assert.equal(marketRegime([0n,...history.slice(1)]),'unavailable');
});
test('swarm is free descriptive evidence and never authorizes execution',()=>{
  const report=quantSwarmReport(snapshot,[signal,{...signal,expectedNetEdgeBps:null},{...signal,blockers:['test']}],now);
  assert.equal(report.candidates.length,1); assert.equal(report.paidRequests,0);
  assert.equal(report.executionAuthorized,false); assert.equal(report.profitabilityClaimed,false);
  assert.equal(quantSwarmReport(snapshot,[signal],now+30_001).candidates.length,0);
});
test('expired observations invalidate gas, social and whale evidence',()=>{
  replaceIntelligence(snapshot);
  const old=currentIntelligence(now+30_001);
  assert.equal(old.gas[0]?.stale,true); assert.equal(old.prices[0]?.stale,true);
  assert.equal(old.social,null); assert.ok(old.missing.includes('snapshot_stale'));
});
test('bad prices fail closed rather than dividing by zero',()=>{
  const result=evaluateAllStrategies({history:[0n,...history.slice(-7)],whales:[],social:{mentions:0,priorMentions:0,uniqueAuthors:0,promotionalRepeats:0,liquidityUsdMicros:null,verifiedContract:false},arb:null,snapshot});
  assert.equal(result[0]?.side,'hold'); assert.ok(result[0]?.blockers.includes('invalid_price_history'));
  assert.equal(walkForwardMomentum([0n,...history]).trades,0);
});
