import {test} from "node:test";
import assert from "node:assert/strict";
import { ProductionWorker } from "./worker";
import type { ProductionExecutor } from "./executor";
import * as diagnostic from "./entryRefusalAudit";
import type { LiveDecisionInput } from "./liveDecisionAnalytics";

// Use the real independent tick. Reuse the thrown object intentionally. A
// transport can throw a previous refusal, even for another concurrent tick.
test("DISPATCH never counts an uncertain send as a proven refusal", async()=>{
  const shared = new Error("production_final_fee_or_quote_changed");
  const rows: LiveDecisionInput[]=[];
  let attempts=0;
  const executor={
    independentSourceBound:true,exchange:{mode:"LIVE"},
    accountOwnerUserId:"test-owner",ledger:{accountId:"test-account",pool:{query:async()=>({rows:[]})}},
    reconcile:async()=>({}),captureIndependentEntry:async()=>"source",
    prepareEntry:async()=>"intent",
    async dispatch(_id:string, audit?:object){
      attempts++;
      if(attempts===1) diagnostic.markPossibleEntryPost(audit);
      if(attempts===3){
        diagnostic.markPossibleEntryPost(audit);
        diagnostic.confirmEntryNotPosted(audit);
      }
      throw shared;
    },
  };
  class ObservedWorker extends ProductionWorker{
    protected override enqueueOwnedDecision(row:LiveDecisionInput){rows.push(row);}
  }
  const worker=new ObservedWorker(executor as unknown as ProductionExecutor);
  for(let n=0;n<3;n++){
    await assert.rejects(worker.tick(),e=>e===shared);
    assert.equal(attempts,n+1);
  }
  assert.deepEqual(rows.map(r=>[r.stage,r.outcome,r.reasonCode]),[
    ["DISPATCH","ERROR","production_post_uncertain"],
    ["DISPATCH","BLOCKED",shared.message],
    ["DISPATCH","BLOCKED",shared.message],
  ]);
  assert.equal(rows[0]?.sourceId,"source");
  assert.equal(rows[0]?.facts,undefined);
});
