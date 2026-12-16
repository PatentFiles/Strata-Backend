import assert from 'node:assert/strict';

/** Test-only minimum elapsed delay. Recheck the original wall clock after timer
 * wakeups; never advance timestamps, relax production limits or replace evidence. */
export async function waitForFixtureElapsed(from:number,milliseconds:number,now:()=>number=Date.now,
 sleep:(ms:number)=>Promise<void>=ms=>new Promise(resolve=>setTimeout(resolve,ms))):Promise<void>{
 assert.ok(Number.isSafeInteger(from)&&from>0&&Number.isSafeInteger(milliseconds)&&milliseconds>=0&&milliseconds<=30000,'fixture_delay_invalid');
 const deadline=from+milliseconds;
 assert.ok(Number.isSafeInteger(deadline),'fixture_delay_invalid');
 let previous=now();
 assert.ok(Number.isSafeInteger(previous)&&previous>=from,'fixture_delay_clock_invalid');
 for(let wakes=0;previous<deadline;wakes++){
  assert.ok(wakes<10000,'fixture_delay_clock_not_advancing');
  await sleep(Math.max(1,Math.ceil(deadline-previous)));
  const current=now();
  assert.ok(Number.isSafeInteger(current)&&current>=previous,'fixture_delay_clock_regressed');
  previous=current;
 }
}
