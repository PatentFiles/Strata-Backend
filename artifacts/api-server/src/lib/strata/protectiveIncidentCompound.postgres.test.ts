import test from 'node:test';
import {runEconomicDischargeFullCycle} from './heldSupervisorDispatch.postgres.fixture';
test('compound protective incident: moved book, pre-wire expiry, zero fill, signed close, and fresh worker', {timeout:150000}, ()=>
 runEconomicDischargeFullCycle(false,undefined,false,undefined,false,false,false,undefined,true));
