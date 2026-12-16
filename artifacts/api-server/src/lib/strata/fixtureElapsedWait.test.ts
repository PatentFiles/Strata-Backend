import assert from 'node:assert/strict';
import test from 'node:test';
import {waitForFixtureElapsed} from './fixtureElapsedWait.fixture';
test('an early timer wake cannot undercut the original 2833ms delay',async()=>{
 const origin=100000,requested:number[]=[];let at=origin;
 await waitForFixtureElapsed(origin,2833,()=>at,async ms=>{requested.push(ms);at+=requested.length===1?ms-1:ms;});
 assert.deepEqual(requested,[2833,1]);assert.equal(at-origin,2833);assert.equal(origin,100000);
});
test('fee tail remains at least 448ms after premature callbacks',async()=>{
 let at=100000,calls=0;const origin=at;
 await waitForFixtureElapsed(origin,448,()=>at,async ms=>{calls++;at+=calls<3?Math.max(1,ms-1):ms;});
 assert.ok(at-origin>=448);assert.equal(calls,2);
});
test('already elapsed waits do not sleep and actual overshoots stay observable',async()=>{
 let sleeps=0;await waitForFixtureElapsed(100000,448,()=>100448,async()=>{sleeps++;});assert.equal(sleeps,0);
 let at=100000;await waitForFixtureElapsed(at,448,()=>at,async ms=>{at+=ms+100;});assert.equal(at,100548);
});
test('invalid durations and backwards or frozen clocks fail without forging time',async()=>{
 await assert.rejects(waitForFixtureElapsed(100000,NaN),/fixture_delay_invalid/);
 await assert.rejects(waitForFixtureElapsed(100000,30001),/fixture_delay_invalid/);
 let at=100000;
 await assert.rejects(waitForFixtureElapsed(at,448,()=>at,async()=>{at--;}),/fixture_delay_clock_regressed/);
 await assert.rejects(waitForFixtureElapsed(100000,1,()=>100000,async()=>{}),/fixture_delay_clock_not_advancing/);
});
