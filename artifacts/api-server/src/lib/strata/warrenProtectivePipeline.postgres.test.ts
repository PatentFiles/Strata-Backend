import test from 'node:test';
import {runEconomicDischargeFullCycle} from './heldSupervisorDispatch.postgres.fixture';
// Canonical runner: isolated PG, ephemeral signing keys, intercepted transport.
// Real source custody, Warren evaluator, financial ledger, final sender guards
// and settlement/reconciliation code. No real venue request or live account.
test('Warren BRTI entry and protective exit complete through the actual supervisor',{timeout:150000},()=>
 runEconomicDischargeFullCycle(false,undefined,true,'protective_cycle',false,false,false,undefined,false,false,undefined,false,undefined,true));