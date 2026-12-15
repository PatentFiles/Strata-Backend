import test from 'node:test';
import {runEconomicDischargeFullCycle} from './heldSupervisorDispatch.postgres.fixture';
test('Warren protective path tolerates database and provider delay without widening evidence age',{timeout:150000},()=>
 runEconomicDischargeFullCycle(false,undefined,true,'protective_cycle',false,false,false,undefined,false,false,undefined,false,undefined,true,50,5));