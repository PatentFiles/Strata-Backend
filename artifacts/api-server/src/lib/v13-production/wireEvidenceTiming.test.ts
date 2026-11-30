import test from "node:test";
import assert from "node:assert/strict";
import {beginExecutionStage,type StageTiming} from "./stageTiming";
test("wire sends fixed quote/timing scalars only after an eligible gate",async()=>{
 const seen:StageTiming[]=[];
 const context={mode:"SIMULATION" as const,accountId:"fixture"};
 const add=(e:Readonly<StageTiming>)=>{seen.push(e);};
 const fields={originalEvidenceAgeMs:3832,finalBookAgeMs:490,finalAskMicros:480000,pinnedLimitMicros:480000};
 beginExecutionStage(add,"wire_source_admission",context)("eligible",fields);
 beginExecutionStage(add,"wire_source_admission",context)("rejected",fields);
 beginExecutionStage(add,"prepare_entry",context)("completed",fields);
 beginExecutionStage(add,"wire_source_admission",context)("eligible",{...fields,finalAskMicros:1000001,finalBookAgeMs:-1});
 assert.equal(seen.length,0);
 await Promise.resolve();
 assert.equal(seen.length,4);
 for(const key of Object.keys(fields) as (keyof typeof fields)[]){
  assert.equal(seen[0]?.[key],fields[key]);
  assert.equal(seen[1]?.[key],undefined);
  assert.equal(seen[2]?.[key],undefined);
 }
 assert.equal(seen[3]?.finalAskMicros,undefined);
 assert.equal(seen[3]?.finalBookAgeMs,undefined);
});