import test from 'node:test';import assert from 'node:assert/strict';
import {requiredTradingCapitalCents,protectedTransferCash,automaticTransferAmount,exactCashMicros,fundedCapitalBasis} from './cashTransferPolicy';
for(const stake of [500,1500,2500,5000,10000,15000,20000,25000,50000])test(`saved ${stake} cent stake protects its own capital without arbitrary 5x multiplier`,()=>{
 assert.equal(requiredTradingCapitalCents(stake),stake);
 const cash=BigInt(stake)*10000n+1234567n;
 const r=protectedTransferCash({stakeCents:stake,ownerRetainCents:0,cashMicros:String(cash),reservedMicros:'0'});
 assert.equal(r.minimumRetainedCents,stake);assert.equal(r.maximumCents,123);
 assert.equal(automaticTransferAmount('excess',100,r.maximumCents),123);
});
test('full-cash $50 and $25,000 keep no fabricated 5x margin',()=>{
 for(const stake of [5000,2500000]){
  assert.equal(requiredTradingCapitalCents(stake),stake);
  const amount=String(BigInt(stake)*10000n);
  assert.equal(protectedTransferCash({stakeCents:stake,ownerRetainCents:0,cashMicros:amount,reservedMicros:'0'}).maximumCents,0);
 }
});
test('reserved cash and a higher owner minimum are never swept; fractional cents remain',()=>{
 assert.deepEqual(protectedTransferCash({stakeCents:500,ownerRetainCents:3000,cashMicros:'35012345',reservedMicros:'2000000'}),{requiredCapitalCents:500,minimumRetainedCents:3000,maximumCents:301});
 assert.equal(protectedTransferCash({stakeCents:25000,ownerRetainCents:0,cashMicros:'250000000',reservedMicros:'0'}).maximumCents,0);
 assert.equal(automaticTransferAmount('fixed_amount',200,199),0);
});
test('invalid evidence never becomes a zero floor',()=>{
 for(const v of [undefined,null,0,0.5,500.5,NaN,Infinity,'5e2','0500',-500])assert.throws(()=>requiredTradingCapitalCents(v));
 assert.throws(()=>protectedTransferCash({stakeCents:500,ownerRetainCents:0,cashMicros:'1',reservedMicros:'2'}));
});
test('nested/outer account contradictions and sub-micro dollars fail closed',()=>{
 assert.equal(exactCashMicros({subaccount:0,balance:{subaccount:1,balance_dollars:'5.00'}},1,2),null);
 assert.equal(exactCashMicros({balance_dollars:'25.123456'},1,2),25123456n);
 assert.equal(exactCashMicros({balance_dollars:'25.1234567'},1,2),null);
 assert.equal(exactCashMicros({balance_dollars:25},1,2),null);
});
test('deposits and withdrawals change net capital, never original opening basis or trading P&L',()=>{
 assert.equal(fundedCapitalBasis({initial_cash_micros:'25000000',net_funding_micros:'100000000'}),125000000n);
 assert.equal(fundedCapitalBasis({initial_cash_micros:'100000000',net_funding_micros:'-75000000'}),25000000n);
});

test('stopped manual withdrawal may return ALL $50 to Kalshi cashier but automatic retains the saved stake',()=>{
 const item={stakeCents:5000,ownerRetainCents:0,cashMicros:'50000000',reservedMicros:'0'};
 const manual=protectedTransferCash({...item,manualFullWithdrawal:true});
 assert.deepEqual(manual,{requiredCapitalCents:0,minimumRetainedCents:0,maximumCents:5000});
 const automatic=protectedTransferCash(item);
 assert.deepEqual(automatic,{requiredCapitalCents:5000,minimumRetainedCents:5000,maximumCents:0});
 assert.deepEqual(protectedTransferCash({...item,manualFullWithdrawal:true,ownerRetainCents:700}),
   {requiredCapitalCents:0,minimumRetainedCents:700,maximumCents:4300});
 assert.equal(protectedTransferCash({...item,manualFullWithdrawal:true,reservedMicros:'1000000'}).maximumCents,4900);
 assert.throws(()=>protectedTransferCash({...item,manualFullWithdrawal:true,reservedMicros:'50000001'}));
});
test('manual cash back to cashier is unrelated to prior realized trading losses',()=>{
 const value={stakeCents:500,ownerRetainCents:0,cashMicros:'770000',reservedMicros:'0',manualFullWithdrawal:true};
 assert.equal(protectedTransferCash(value).maximumCents,77);
});

test('1-100% allocation below $5 is valid cash risk and never blocks all-cash manual exit',()=>{
 assert.equal(requiredTradingCapitalCents(120),120);
 assert.equal(requiredTradingCapitalCents(1),1);
 assert.deepEqual(protectedTransferCash({stakeCents:120,ownerRetainCents:0,
   cashMicros:'770000',reservedMicros:'0',manualFullWithdrawal:true}),
  {requiredCapitalCents:0,minimumRetainedCents:0,maximumCents:77});
 assert.deepEqual(protectedTransferCash({stakeCents:120,ownerRetainCents:0,
   cashMicros:'770000',reservedMicros:'0'}),
  {requiredCapitalCents:120,minimumRetainedCents:120,maximumCents:0});
});
