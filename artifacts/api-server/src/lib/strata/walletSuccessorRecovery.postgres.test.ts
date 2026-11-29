import test from 'node:test';
import {runEconomicDischargeFullCycle} from './heldSupervisorDispatch.postgres.fixture';

test('single new owner attempt invalidates old fence and preserves exactly-once accounting',
 {timeout:120000},()=>runEconomicDischargeFullCycle(false,undefined,false,undefined,false,true,true));
