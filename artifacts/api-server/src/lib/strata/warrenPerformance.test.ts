import test from 'node:test';import assert from 'node:assert/strict';
import {summarizeWarrenPerformance} from '../warren-runtime/v1/experiments/performance';
import {WARREN_PROFILES,experimentDigest} from '../warren-runtime/v1/experiments/profiles';
const selection={version:'WARREN_EXPERIMENT_SELECTION_V1',profile:WARREN_PROFILES.persistent_exit_v1,profileHash:experimentDigest(WARREN_PROFILES.persistent_exit_v1),revision:1,selectionId:'11111111-1111-4111-8111-111111111111',policyHash:'a'.repeat(64),calibrationDigest:null};
const row=(id:string,net:string,experiment:unknown=selection,fees:string|null='10000')=>({id,net_micros:net,experiment,fees_micros:fees,closed_at:'2026-12-17T00:00:00Z',holding_ms:'2000'});
test('actual net P&L is not reduced by fees a second time; microdollars and closed drawdown stay exact',()=>{
 const r=summarizeWarrenPerformance([row('a','1000000'),row('b','-2000000'),row('c','500000')]);assert.equal(r.length,1);
 assert.equal(r[0].netPnlMicros,'-500000');assert.equal(r[0].feesMicros,'30000');assert.equal(r[0].closedTradeDrawdownMicros,'2000000');assert.equal(r[0].wins,2);assert.equal(r[0].losses,1);assert.equal(r[0].meanHoldingMs,2000);
});
test('old unversioned results cannot inflate the new experiment baseline',()=>{
 const r=summarizeWarrenPerformance([row('a','99900000',null),row('b','-1000000')]);assert.equal(r.length,2);assert.equal(r[0].profileId,'historical_unversioned');assert.equal(r[1].netPnlMicros,'-1000000');
});
test('missing fees remain missing and duplicate/invalid events are not accepted',()=>{
 assert.equal(summarizeWarrenPerformance([row('a','100',selection,null)])[0].feesMicros,null);
 assert.throws(()=>summarizeWarrenPerformance([row('a','100'),row('a','100')]));assert.throws(()=>summarizeWarrenPerformance([row('a','NaN')]));
 assert.throws(()=>summarizeWarrenPerformance([row('a','100',{...selection,profileHash:'0'.repeat(64)})]));
});
