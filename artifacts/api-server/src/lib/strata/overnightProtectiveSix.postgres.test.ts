import test from 'node:test';
import {runEconomicDischargeFullCycle} from './heldSupervisorDispatch.postgres.fixture';
const durable=false;
test('orders-disabled six protective expiry replay ('+(durable?'durable':'reviewed')+')',{timeout:150000},()=>runEconomicDischargeFullCycle(false,undefined,durable,undefined,false,false,false,undefined,'no_52_45',true,undefined,true));
