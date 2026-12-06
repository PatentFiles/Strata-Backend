import test from 'node:test';
import {runEconomicDischargeFullCycle} from './heldSupervisorDispatch.postgres.fixture';
test('Reviewed fee held position survives ordinary moves with the opposite ladder empty',{timeout:150000},()=>runEconomicDischargeFullCycle("ordinary_hold",undefined,false,undefined,false,false,false,undefined,true,true));
