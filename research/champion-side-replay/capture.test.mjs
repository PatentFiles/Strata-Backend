// esbuild bundles the existing #647 observation hook directly. No service, database or venue.
import assert from 'node:assert/strict';
import test from 'node:test';
import {pairedFinalRead, withPairedBooks} from '../../artifacts/api-server/src/lib/v13-production/pairedBookCapture';
import {switchBeforeSubmission} from './afterGate';
test('an observed pair goes through the opposite planner only on the same source',t=>{
 const saved=process.env.STRATA_PASSIVE_PAIRED_BOOKS;
 t.after(()=>{if(saved===undefined)delete process.env.STRATA_PASSIVE_PAIRED_BOOKS;else process.env.STRATA_PASSIVE_PAIRED_BOOKS=saved;});
 process.env.STRATA_PASSIVE_PAIRED_BOOKS='true';
 const ticker='KXBTC15M-26JAN011230-30',t0=1800000000000;
 t.mock.method(Date,'now',()=>t0+300);
 const record={owner_user_id:'paper',execution_account_id:'paper',release_commit_sha:'a'.repeat(40),
   direct_source_id:'sample',market_ticker:ticker,direction:'UP',stage:'OBSERVATION',
   observed_at:new Date(t0).toISOString(),outcome:'QUALIFIED',reason_code:'qualifying_live_trigger',facts:{}};
 const source={evaluationId:record.direct_source_id,marketTicker:ticker,evaluatedAtMs:t0};
 const scope={accountId:record.execution_account_id,ownerId:record.owner_user_id,releaseSha:record.release_commit_sha};
 function capture(release){
   withPairedBooks(record);
   pairedFinalRead(source,()=>({...scope,releaseSha:release}),{fee:{cashRisk:{side:'YES',marketTicker:ticker}},
    observedAtMs:t0+160,bestBidDollars:'0.5000',bestAskDollars:'0.5200',
    bids:[{priceDollars:'0.5000',availableContracts:'37.00'}],
    asks:[{priceDollars:'0.5200',availableContracts:'37.00'}]});
   return withPairedBooks({...record,observed_at:new Date(t0+300).toISOString(),stage:'DISPATCH',
    facts:{sourceObservationAtMs:t0}}).facts.pairedBooksV1.final;
 }
 const frame=capture(scope.releaseSha);
 assert.equal(frame.status,'OBSERVED');
 const row=[ticker,t0,1010,1000,-2,3,5200,4900,'SCOUT','UP','YES',5200,
   t0+110,5200,3700,5000,3700,5200,37,2000,2000,'DIRECT_CENTICENT_FRAGMENTS_V1',true,
   'standard-quadratic-0.07-v1',114,180,161,t0+600000,t0+60,5000,5000];
 const check=final=>switchBeforeSubmission([row],[{ticker,evaluatedMs:t0,gate:'ORIGINAL_PASS',
   admissionMs:t0+300,originalAsk:5200,final}])[0];
 assert.equal(check(frame).selectedSide,'NO');
 assert.equal(check(frame).reason,'paper_depth_only');
 assert.equal(check(frame).executionAuthority,'NONE');
 const wrong=capture('b'.repeat(40));
 assert.equal(wrong.status,'UNAVAILABLE');
 assert.throws(()=>check(wrong));
 assert.throws(()=>check(null),/incomplete_check/);
});
