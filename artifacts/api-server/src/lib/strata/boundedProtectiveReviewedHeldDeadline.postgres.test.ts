import test from "node:test";
import {runEconomicDischargeFullCycle} from "./heldSupervisorDispatch.postgres.fixture";
test("one preparation deadline through Reviewed held capture, obsolete response unusable",{timeout:150000},
 ()=>runEconomicDischargeFullCycle(false,undefined,false,undefined,false,false,false,undefined,false,false,"held_deadline"));
