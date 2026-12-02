import test from 'node:test';
import {runEconomicDischargeFullCycle} from './heldSupervisorDispatch.postgres.fixture';
test('one-sided owned YES full protective lifecycle oneSidedProtectiveReviewed',{timeout:150000},()=>runEconomicDischargeFullCycle(false,undefined,false,undefined,false,false,false,undefined,true,true));
