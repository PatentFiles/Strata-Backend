import test from 'node:test';
import {runEconomicDischargeFullCycle} from './heldSupervisorDispatch.postgres.fixture';
test('Warren protective exit preserves three-second BRTI freshness with delayed signed and public reads',{timeout:150000},()=>
 runEconomicDischargeFullCycle(false,undefined,true,'protective_cycle',false,false,false,undefined,false,false,undefined,false,undefined,true,180));