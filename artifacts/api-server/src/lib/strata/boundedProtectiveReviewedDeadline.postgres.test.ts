import test from 'node:test';
import {runEconomicDischargeFullCycle} from './heldSupervisorDispatch.postgres.fixture';
test('boundedProtectiveReviewed Deadline',{timeout:150000},()=>runEconomicDischargeFullCycle(false,undefined,false,undefined,false,false,false,undefined,false,false,'deadline'));
