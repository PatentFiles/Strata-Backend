import test from 'node:test';
import {runEconomicDischargeFullCycle} from './heldSupervisorDispatch.postgres.fixture';
test('compound protective incident under the durable fee fixture',{timeout:150000},()=>
 runEconomicDischargeFullCycle(false,undefined,true,undefined,false,false,false,undefined,true));
