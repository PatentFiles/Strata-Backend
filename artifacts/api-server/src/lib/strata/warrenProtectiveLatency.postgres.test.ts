import test from 'node:test';
import assert from 'node:assert/strict';
import {runEconomicDischargeFullCycle} from './heldSupervisorDispatch.postgres.fixture';
const mode=process.env.STRATA_DISPOSABLE_WARREN_LATENCY_CASE??'durable';
assert.ok(['durable','reviewed','slow','database','expiry'].includes(mode));
const getMs=mode==='slow'?200:100,sqlMs=mode==='database'?40:25;
// Native PostgreSQL, original wall clocks and cryptographically checked fixture
// BRTI/order transport. The runner blocks external sockets and strips secrets.
// Expiry introduces actual scheduling delay AFTER the financial intent COMMIT;
// it does not rewrite a timestamp, substitute evidence or extend a deadline.
test(`Warren ${mode}: original evidence lifetime, ${getMs}ms GET / ${sqlMs}ms SQL`,{timeout:150000},()=>
 runEconomicDischargeFullCycle(false,undefined,mode!=='reviewed','protective_cycle',false,false,false,
  undefined,false,false,undefined,false,undefined,true,getMs,sqlMs,mode==='expiry'));
