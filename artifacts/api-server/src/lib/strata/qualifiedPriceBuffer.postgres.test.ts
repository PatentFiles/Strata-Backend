import test from 'node:test';
import assert from 'node:assert/strict';
import {runEconomicDischargeFullCycle} from './heldSupervisorDispatch.postgres.fixture';
const [mode, outcome] = (process.env.STRATA_OFFLINE_BUFFER_CASE ?? '').split('/');
assert.ok(mode === 'reviewed' || mode === 'durable');
assert.ok(outcome === 'unknown' || outcome === 'stale' || outcome === 'sizing' || outcome === 'sizing52' || outcome === 'terminal_zero_recross' || outcome === 'terminal_zero_v2_prepare');
// The runner strips ambient secrets, starts a disposable loopback database,
// and denies external sockets. The only simulated POST is caught in memory.
test(`same-intent price buffer ${mode} / ${outcome}`,{timeout:120000},()=>runEconomicDischargeFullCycle(
  false,'overlap',mode==='durable',outcome==='stale'?'wire_expiry':'protective_cycle',
  false,false,false,'mixed',false,false,undefined,false,outcome));
