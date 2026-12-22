import test from "node:test";
import assert from "node:assert/strict";
import {ownerArmBotBinding} from "./ownerArmBotBinding";
import {STRIKE_WARREN_BOT,STRIKE_WARREN_BOT_HASH} from "../strategies/warrenStrikeIdentity";
const base={ok:true,currentBotId:STRIKE_WARREN_BOT,selectionRevision:37,
  bots:[{id:STRIKE_WARREN_BOT,parameterHash:STRIKE_WARREN_BOT_HASH,status:"LIVE_QUALIFIED"}]};
test("an immutable risk-SAVE approval permits one same-Warren selection revision",()=>{
 const r=ownerArmBotBinding({...base,currentPolicyVerified:false,
  releaseOnlyReauthorization:false,savedPolicyReauthorization:true});
 assert.equal(r.botId,STRIKE_WARREN_BOT);
 assert.equal(r.botRevision,38);
 assert.equal(r.botSpecHash,STRIKE_WARREN_BOT_HASH);
 assert.equal(r.approvedPolicyChange,true);
});
test("missing risk-SAVE evidence cannot authorize changed policy",()=>{
 assert.throws(()=>ownerArmBotBinding({...base,currentPolicyVerified:false,
  releaseOnlyReauthorization:false,savedPolicyReauthorization:false}),/owner_arm_bot_selection_unverified/);
});
test("another algorithm cannot borrow Warren's approved policy renewal",()=>{
 const champion={...base,currentBotId:"v13-champion-2-c52-confirm53"};
 assert.throws(()=>ownerArmBotBinding({...champion,currentPolicyVerified:false,
  savedPolicyReauthorization:true}),/owner_arm_bot_selection_unverified/);
});
test("unchanged approved terms do not increment the selection revision",()=>{
 assert.equal(ownerArmBotBinding({...base,currentPolicyVerified:true}).botRevision,37);
});
