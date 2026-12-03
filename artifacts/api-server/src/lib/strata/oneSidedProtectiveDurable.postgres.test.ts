import test from 'node:test';
import {runEconomicDischargeFullCycle} from './heldSupervisorDispatch.postgres.fixture';
test('one-sided owned YES full protective lifecycle oneSidedProtectiveDurable',{timeout:150000},()=>runEconomicDischargeFullCycle(false,undefined,true,undefined,false,false,false,undefined,true,true));
