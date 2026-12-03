import test from 'node:test';
import {runEconomicDischargeFullCycle} from './heldSupervisorDispatch.postgres.fixture';
test('unused early protective fee transport is canceled after a committed prepare and independent depth refusal',{timeout:150000},()=>runEconomicDischargeFullCycle(false,undefined,false,undefined,false,false,false,undefined,false,false,'cleanup'));
