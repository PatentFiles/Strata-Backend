import test from 'node:test';
import {runEconomicDischargeFullCycle} from './heldSupervisorDispatch.postgres.fixture';
// No production credentials or network: canonical disposable runner is required.
test('Discharged history stays accounted while a new held position survives ordinary BRTI moves',
 {timeout:120000},()=>runEconomicDischargeFullCycle("ordinary_hold"));
