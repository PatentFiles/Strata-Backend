import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {pool} from '@workspace/db';
import {warrenQuoteEvidenceRefusal,WARREN_BUFFETT_SPEC,type WarrenCandidate,type WarrenQuote} from '../warren-runtime/v1/strategies/warrenBuffett';
import {normalizeLiveDecision} from '../warren-runtime/v1/v13-production/liveDecisionAnalytics';
assert.equal(process.env.NODE_ENV,'test');
assert.match(process.env.DATABASE_URL??'',/^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/);
after(()=>pool.end());
const now=Date.UTC(2026,11,15,17,0,10);
const c={observation:{market:'KXBTC15M-TEST',nowMs:now,providerAtMs:now-50,receivedAtMs:now,marketObservedAtMs:now-20,closeMs:now+40000},crossing:{expiresAtMs:now+15000}} as WarrenCandidate;
const q:WarrenQuote={market:'KXBTC15M-TEST',requestStartedAtMs:now,receivedAtMs:now+100,upOffer:.52,downOffer:.49};
test('each original refusal has a precise diagnostic without altering admission',()=>{
 assert.equal(warrenQuoteEvidenceRefusal(c,q,now+100),null);
 assert.equal(warrenQuoteEvidenceRefusal(c,q,now+5001),'source_expired');
 assert.equal(warrenQuoteEvidenceRefusal({...c,crossing:{...c.crossing,expiresAtMs:now+50}},q,now+100),'confirmation_window_expired');
 assert.equal(warrenQuoteEvidenceRefusal({...c,observation:{...c.observation,closeMs:now+50}},q,now+100),'market_closed');
 for(const [patch,code] of [[{market:'KXBTC15M-OTHER'},'market_mismatch'],[{requestStartedAtMs:NaN},'quote_clock_invalid'],
  [{requestStartedAtMs:now-1},'quote_started_before_observation'],[{requestStartedAtMs:now+101},'quote_clock_reversed'],
  [{receivedAtMs:now+101},'quote_after_evaluation'],[{upOffer:1},'offer_out_of_bounds'],[{upOffer:.4},'crossed_or_inconsistent_book']] as const){
  assert.equal(warrenQuoteEvidenceRefusal(c,{...q,...patch},now+100),code);
 }
});
test('classification is equivalent to the previous compound predicate over 576 deterministic boundary cases',()=>{
 const time=(v:number)=>Number.isSafeInteger(v)&&v>0,offer=(v:number)=>Number.isFinite(v)&&v>0&&v<1;
 let checked=0;
 for(const age of [0,1,4999,5000,5001,15000])for(const startOffset of [-1,0,1,100])
 for(const receiveOffset of [-1,0,100,5001])for(const prices of [[.52,.49],[.73,.28],[.4,.4],[0,.51],[1,0],[NaN,.5]]){
  const quote={...q,requestStartedAtMs:now+startOffset,receivedAtMs:now+receiveOffset,upOffer:prices[0]!,downOffer:prices[1]!};
  const at=now+age,oldest=Math.min(c.observation.nowMs,c.observation.providerAtMs,c.observation.receivedAtMs,c.observation.marketObservedAtMs);
  const old=at-oldest>WARREN_BUFFETT_SPEC.maximumSourceAgeMs||at>=c.crossing.expiresAtMs||at>=c.observation.closeMs||
   quote.market!==c.observation.market||!time(quote.requestStartedAtMs)||!time(quote.receivedAtMs)||quote.requestStartedAtMs<c.observation.nowMs||
   quote.receivedAtMs<quote.requestStartedAtMs||quote.receivedAtMs>at||!offer(quote.upOffer)||!offer(quote.downOffer)||quote.upOffer+quote.downOffer<1-Number.EPSILON;
  assert.equal(warrenQuoteEvidenceRefusal(c,quote,at)!==null,old);checked++;
 }
 assert.equal(checked,576);
});
test('quote diagnostics are allowlisted, Warren-only, observational and never arbitrary exception text',()=>{
 const input={ownerId:'10000000-0000-4000-8000-000000000001',accountId:'scope',releaseSha:'a'.repeat(40),observedAtMs:now,
  stage:'OBSERVATION' as const,outcome:'ERROR' as const,reasonCode:'warren_quote_or_source_evidence_invalid',botId:'warren-buffett-delayed-cross-v1',
  facts:{warrenQuoteRefusalCode:'confirmation_window_expired',warrenQuoteSourceAgeMs:40,warrenQuoteStartOffsetMs:-2,
   warrenConfirmationRemainingMs:-1,warrenQuoteReadElapsedMs:25}};
 const r=normalizeLiveDecision(input)!;assert.equal(r.facts.warrenQuoteRefusalCode,'confirmation_window_expired');
 assert.equal(r.facts.warrenQuoteStartOffsetMs,-2);
 assert.equal(normalizeLiveDecision({...input,botId:'v13-champion-2-c52-confirm53'})!.facts.warrenQuoteRefusalCode,undefined);
 assert.equal(normalizeLiveDecision({...input,stage:'DISPATCH'})!.facts.warrenQuoteRefusalCode,undefined);
 assert.equal(normalizeLiveDecision({...input,facts:{warrenQuoteRefusalCode:'password secret text',warrenQuoteReadElapsedMs:Infinity}})!.facts.warrenQuoteRefusalCode,undefined);
});