import test from 'node:test';
import {runEconomicDischargeFullCycle} from './heldSupervisorDispatch.postgres.fixture';

test('prior canonical discharge, new owner accounting, verified receipt and unchanged exit',
 {timeout:120000},()=>runEconomicDischargeFullCycle(false,undefined,false,undefined,false,true));
