import {test} from 'node:test';
import assert from 'node:assert/strict';
import {allocateEth,signalFor,swapActivity,listedDecimals,quoteSidePrices} from './ethBudget';

const unit=10n**18n;
const a={balance:unit,gasPrice:10n**9n,usdMicros:2000_000000n,amount:'100',mode:'fixed' as const,
  chainId:1,tokens:Array.from({length:100},(_,i)=>'0x'+(i+1).toString(16).padStart(40,'0'))};
test('fixed is a total across 100 assets, remainder stays in the wallet',()=>{
  const x=allocateEth(a);
  assert.equal(x.assignedWei,String(unit/20n));
  assert.equal(x.perAssetWei,String(unit/2000n));
  assert.equal(x.gasReserveWei,String(9n*unit/100n));
});
test('percentage compounds against changed ETH cash only after gas',()=>{
  for(const n of [1,10,100])for(const balance of [0n,unit/10n,unit,2n*unit]){
    const b=allocateEth({...a,balance,tokens:a.tokens.slice(0,n),mode:'percent',amount:'33.33'});
    const expected=BigInt(b.availableWei)*3333n/10000n;
    assert.ok(BigInt(b.assignedWei)<=expected&&expected-BigInt(b.assignedWei)<BigInt(n));
    assert.ok(BigInt(b.assignedWei)+BigInt(b.gasReserveWei)<=balance||!b.covered);
  }
});
test('zero cash, duplicate identity, missing quotes and bad sizes fail closed',()=>{
  assert.equal(allocateEth({...a,balance:0n}).covered,false);
  assert.equal(allocateEth({...a,balance:1n}).perAssetWei,'0');
  for(const override of [{tokens:[]},{tokens:[a.tokens[0],a.tokens[0]]},{tokens:[...a.tokens,a.tokens[0]]},
    {mode:'percent' as const,amount:'100.01'},{amount:'0'},{amount:'1e2'},{usdMicros:0n},{gasPrice:0n},{chainId:10}]){
    assert.throws(()=>allocateEth({...a,...override}));
  }
});
test('whale requires the correct side, token and recent timestamp',()=>{
  const now=Date.now(), token=a.tokens[0]!;
  const data=[{attributes:{tx_hash:'0x'+'a'.repeat(64),kind:'buy',to_token_address:token,volume_in_usd:'50000',block_timestamp:new Date(now).toISOString()}}];
  assert.equal(swapActivity({data},token,now)?.buy,true);
  assert.equal(swapActivity({data},a.tokens[1]!,now)?.buy,false);
  assert.equal(swapActivity({data},token,now+300001)?.buy,false);
  assert.equal(signalFor('whale','rebound below average',true,false,null),'buy');
  assert.equal(signalFor('whale','rebound below average',true,true,null),'hold');
  assert.equal(signalFor('social','upward breakout',true,false,null),'hold');
  assert.equal(signalFor('social','upward breakout',false,false,true),'buy');
  assert.equal(signalFor('trend','downward breakout',false,false,null),'sell');
  assert.equal(signalFor('arbitrage','warming up',false,false,null),'quote');
});

test('registry membership binds network, exact address and precision',()=>{
 const token=a.tokens[0]!,entry={chainId:1,address:token,decimals:6};
 assert.equal(listedDecimals({tokens:[entry]},1,token),6);
 assert.equal(listedDecimals({tokens:[entry]},8453,token),null);
 assert.equal(listedDecimals({tokens:[entry,entry]},1,token),null);
 assert.equal(listedDecimals(null,1,token),null);
});

test('a stablecoin quoted against WETH is priced without assuming a peg',()=>{
 const weth=a.tokens[0]!,token=a.tokens[1]!;
 const raw=[{baseToken:{address:weth},quoteToken:{address:token},dexId:'uniswap',labels:['v3'],priceUsd:'1998',priceNative:'2000'}];
 const result=quoteSidePrices(raw,weth,[token]);
 assert.equal(result[0].baseToken.address,token);
 assert.equal(result[0].priceUsd,'0.999000000000000000000000');
 assert.deepEqual(quoteSidePrices(raw,token,[weth]),[]);
});

import {basketState} from './planStore';
import type {Pool} from '@workspace/db';
test('basket authorization binds owner, wallet and network before reading holds',async()=>{
 const scope={owner:'test-owner',address:a.tokens[0]!,chainId:1};
 for(const verified of [false,true]){
   const statements:string[]=[];
   let released=false;
   const db={connect:async()=>({release:()=>{released=true;},query:async(sql:string,params?:unknown[])=>{
     statements.push(sql);
     if(sql.includes('verified_at')){
       assert.match(sql,/revoked_at IS NULL/);
       assert.deepEqual(params,[scope.owner,scope.address,scope.chainId]);
       return {rowCount:verified?1:0};
     }
     if(sql.includes('sum(amount_wei)')){
       assert.deepEqual(params,[scope.owner]);
       return {rows:[{reserved:'9007199254740993',control:'KILLED'}]};
     }
     return {};
   }})} as unknown as Pool;
   if(verified)assert.deepEqual(await basketState(db,scope),{reserved:9007199254740993n,control:'KILLED'});
   else await assert.rejects(basketState(db,scope),/verify_wallet/);
   assert.equal(statements.at(-1),verified?'COMMIT':'ROLLBACK');
   assert.ok(released);
 }
});
