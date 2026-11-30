import test from 'node:test';
import {runEconomicDischargeFullCycle} from './heldSupervisorDispatch.postgres.fixture';
const selected=process.env.STRATA_OFFLINE_SWING_CASE;
const scenario=selected==='mixed-reviewed'?'mixed':selected;
if(scenario!=='mixed'&&scenario!=='partial'&&scenario!=='worse')throw Error('missing offline swing scenario');
test('direct worker quote swing '+selected,{timeout:120000},()=>runEconomicDischargeFullCycle(false,'overlap',selected!=='mixed-reviewed','protective_cycle',false,false,false,scenario));
