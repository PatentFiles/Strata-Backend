import test from 'node:test';
import {runEconomicDischargeFullCycle} from './heldSupervisorDispatch.postgres.fixture';
test('boundedProtectiveDurable Stop',{timeout:150000},()=>runEconomicDischargeFullCycle(false,undefined,true,undefined,false,false,false,undefined,false,false,'STOP'));
