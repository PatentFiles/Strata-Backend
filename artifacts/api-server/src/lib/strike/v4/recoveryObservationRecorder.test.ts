import test from "node:test";
import assert from "node:assert/strict";
import {recoveryObservationRecorder} from "./recoveryObservationRecorder";
test("recovery coalescing retains transitions and counts while never hiding an evaluated trade",()=>{
 const record=recoveryObservationRecorder(),base={key:"owner:account",nowMs:1000,reason:"ACCOUNT_RECONCILIATION_PENDING",
  phase:"RECOVERING",market:null,coalesce:true,facts:{refusalReason:"personal_exchange_history_unreconciled",historyMappingStage:"settlement_both_sides_open"}};
 assert.equal(record(base).persist,true);
 for(let i=1;i<30;i++)assert.equal(record({...base,nowMs:1000+i*1000,facts:{...base.facts,retryAtMs:99999}}).persist,false);
 const heartbeat=record({...base,nowMs:31000});
 assert.equal(heartbeat.persist,true);assert.equal(heartbeat.facts.coalescedRecoveryObservations,29);
 assert.equal(record({...base,key:"other:account",nowMs:31001}).persist,true);
 assert.equal(record({...base,nowMs:32000,facts:{...base.facts,historyMappingStage:"fill_fee_missing"}}).persist,true);
 assert.equal(record({...base,nowMs:33000,coalesce:false,reason:"RECOVERED"}).persist,true);
 assert.equal(record({...base,nowMs:33001,coalesce:false,reason:"EXIT"}).persist,true);
 assert.equal(record({...base,nowMs:33002,coalesce:false,reason:"EXIT"}).persist,true);
 assert.equal(record({...base,nowMs:34000}).persist,true);
 assert.equal(record({...base,nowMs:1}).persist,true,"a clock rollback cannot silence recovery forever");
});
