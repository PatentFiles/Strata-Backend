import test from 'node:test';
import {runEconomicDischargeFullCycle} from './heldSupervisorDispatch.postgres.fixture';
test('Price refusal and fresh retry enter once and hold through ordinary BRTI moves',{timeout:120000},()=>runEconomicDischargeFullCycle("ordinary_hold_price_retry"));
