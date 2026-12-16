import assert from 'node:assert/strict';
import test from 'node:test';
import {WarrenBuffettResearch,type WarrenCandidate} from './warrenBuffett';

// The frozen-runtime test loader replaces this constructor import. The mutable
// Champion copy intentionally does not expose the new Warren-only method.
const create=()=>new WarrenBuffettResearch() as WarrenBuffettResearch & {
 resumeAfterCommittedPriceRefusal(candidate:WarrenCandidate):boolean;
};
const start=1_800_000_000_000,target=42891.56;
function observation(offset:number,buffer:number){const at=start+offset;return {
 market:'KXBTC15M-INCIDENT-REGRESSION',target,btc:target+buffer,
 openMs:start-90000,closeMs:start+810000,nowMs:at,providerAtMs:at-10,receivedAtMs:at-5,marketObservedAtMs:at-20};}
function qualify(strategy:WarrenBuffettResearch,offset:number){
 strategy.observe(observation(offset,-3.79));
 const decision=strategy.observe(observation(offset+200,9.13));
 assert.equal(decision.outcome,'QUOTE_REQUIRED');const candidate=decision.candidate!;
 assert.equal(candidate.signal,'SCOUT');
 const priced=strategy.price(candidate,{market:candidate.observation.market,
 requestStartedAtMs:start+offset+200,receivedAtMs:start+offset+210,upOffer:.51,downOffer:.5},start+offset+210);
 assert.equal(priced.outcome,'QUALIFIED');assert.equal(priced.referenceOffer,.51);
 return candidate;
}
test('recorded C52/C53 crossing is already a Warren scout at the unchanged price ceiling',()=>{
 const strategy=create();qualify(strategy,0);
 assert.equal(strategy.observe(observation(400,-4)).reason,'market_signal_already_emitted');
});
test('only exact committed-refusal candidate releases latch; old crossing and quote remain consumed',()=>{
 const strategy=create(),first=qualify(strategy,0);
 assert.equal(strategy.resumeAfterCommittedPriceRefusal({...first} as WarrenCandidate),false);
 strategy.invalidate();assert.equal(strategy.observe(observation(500,10)).reason,'continuous_crossing_history_required');
 assert.equal(strategy.observe(observation(700,-3)).reason,'market_signal_already_emitted');
 assert.equal(strategy.resumeAfterCommittedPriceRefusal(first),true);
 assert.equal(strategy.resumeAfterCommittedPriceRefusal(first),false);
 assert.equal(strategy.price(first,{market:first.observation.market,requestStartedAtMs:start+800,receivedAtMs:start+810,upOffer:.51,downOffer:.5},start+810).reason,'candidate_custody_unverified');
 assert.equal(strategy.observe(observation(1000,10)).reason,'continuous_crossing_history_required');
 assert.equal(strategy.observe(observation(1200,11)).reason,'no_pending_cross');
 qualify(strategy,5000);
 assert.equal(strategy.resumeAfterCommittedPriceRefusal(first),false);
});
