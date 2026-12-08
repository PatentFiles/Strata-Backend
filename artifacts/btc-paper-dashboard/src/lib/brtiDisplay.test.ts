import assert from 'node:assert/strict';
import test from 'node:test';
import {readBrtiDisplayTick as read} from './brtiDisplay';
const tick={indexId:'BRTI',source:'KALSHI_CF_BENCHMARKS_5HZ',valueUsd:'99999.22',
 sourceTimestampMs:10001,receivedAtMs:10005,settlementAuthority:false,tradingAuthority:false};
const fresh={producer:'KALSHI_AUTHENTICATED_CF_BENCHMARKS',sourceIndex:'BRTI',
 readOnly:true,tradingAuthority:false,fastState:'CONFIRMED',fastSourceFresh:true,fastIndex:tick};
test('read-only BRTI snapshot expires and cannot substitute other inputs',()=>{
 assert.deepEqual(read(fresh,13001),{price:99999.22,time:10001});
 for(const bad of [null,{...fresh,fastSourceFresh:false},{...fresh,fastState:'DEGRADED'},
  {...fresh,fastIndex:null},{...fresh,fastIndex:{...tick,indexId:'OTHER'}},
  {...fresh,fastIndex:{...tick,tradingAuthority:true}},{...fresh,fastIndex:{...tick,valueUsd:'0'}},
  {...fresh,fastIndex:{...tick,receivedAtMs:13100}}])assert.equal(read(bad,13001),null);
 assert.equal(read(fresh,13002),null);
});
