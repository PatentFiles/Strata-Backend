import test from 'node:test';
import {runEconomicDischargeFullCycle} from './heldSupervisorDispatch.postgres.fixture';

// Exercise the actual Warren-selected supervisor, immutable no-order receipt,
// database two-generation source fence, signed fills, protective exit and restart.
// The fixture uses only a new loopback PostgreSQL cluster and offline transport.
test('Warren: committed pre-intent price refusal permits one fresh crossing, never a replay',{timeout:120000},()=>
 runEconomicDischargeFullCycle(true,undefined,false,undefined,false,false,false,
   undefined,false,false,undefined,false,undefined,true));
