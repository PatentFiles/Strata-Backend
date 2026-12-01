import assert from "node:assert/strict";
import test from "node:test";
import {directBookDepthAudit} from "./directBookDepthAudit";
test("near-rollover audit distinguishes empty, missing and oversized sides without quoting them",()=>{
 assert.deepEqual(directBookDepthAudit({yesBids:[],noBids:[{priceTicks:5200}]},1722.4),
  {bookYesBidLevelCount:0,bookNoBidLevelCount:1,bookMsToClose:1722});
 assert.deepEqual(directBookDepthAudit({yesBids:"malformed",noBids:Array(1250)},-2),
  {bookYesBidLevelCount:null,bookNoBidLevelCount:1001,bookMsToClose:-2});
 assert.deepEqual(directBookDepthAudit(null,NaN),
  {bookYesBidLevelCount:null,bookNoBidLevelCount:null,bookMsToClose:null});
});
import {normalizeLiveDecision,type LiveDecisionInput} from "./liveDecisionAnalytics";
test("durable diagnostics preserve only bounded scalars for an actual depth validation error",()=>{
 const original:LiveDecisionInput={accountId:"test",ownerId:"11111111-1111-4111-8111-111111111111",releaseSha:"a".repeat(40),
  observedAtMs:1000,stage:"OBSERVATION",outcome:"ERROR",reasonCode:"direct_entry_book_depth_invalid",
  facts:{bookYesBidLevelCount:0,bookNoBidLevelCount:null,bookMsToClose:1722}};
 const fields=(entry:LiveDecisionInput)=>Object.fromEntries(Object.entries(normalizeLiveDecision(entry)!.facts).filter(([key])=>key.startsWith("book")));
 assert.deepEqual(fields(original),original.facts);
 assert.deepEqual(fields({...original,reasonCode:"other"}),{});
 assert.deepEqual(fields({...original,outcome:"QUALIFIED"}),{});
 assert.deepEqual(fields({...original,facts:{bookYesBidLevelCount:9000,bookNoBidLevelCount:"bad",bookMsToClose:0.1}}),{});
});
