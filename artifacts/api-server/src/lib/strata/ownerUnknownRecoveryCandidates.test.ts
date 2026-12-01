import test from 'node:test';
import assert from 'node:assert/strict';
import {createOwnerUnknownRecoveryService} from './ownerUnknownRecoveryService';

const OWNER='11111111-1111-4111-8111-111111111111';
const OTHER='22222222-2222-4222-8222-222222222222';
const INTENT='33333333-3333-4333-8333-333333333333';
const candidate={intent_id:INTENT,market:'KXBTC15M-26NOV281730-30',
 side:'NO',reserved_micros:'6000000',created_at:new Date('2026-11-28T22:16:00Z')};
function make(rows:Record<string,unknown>[],broken=false){
 const calls:{sql:string;args:unknown[]}[]=[];
 const service=createOwnerUnknownRecoveryService({
  db:{query:async(sql:string,args:unknown[])=>{
   calls.push({sql,args});
   if(broken)throw Error('private_connection_string_secret');
   return {rows};}},
  now:()=>Date.now(),isScheduled:()=>false,
  material:async()=>{throw Error('signer_must_not_run');},
  readFeeds:async()=>{throw Error('exchange_must_not_run');}
 } as never);
 return {service,calls};
}
test('owner finds exactly their UNKNOWN entry using scoped read-only SQL',async()=>{
 const h=make([candidate]);
 const result=await h.service.candidates(OWNER);
 assert.equal(result.ok,true);
 assert.deepEqual(result.candidates,[{
  intentId:INTENT,market:'KXBTC15M-26NOV281730-30',side:'NO',
  reservedMicros:'6000000',createdAt:'2026-11-28T22:16:00.000Z'
 }]);
 assert.equal(result.ordersSubmitted,false);
 assert.equal(result.workerStarted,false);
 assert.equal(result.tradingAuthorized,false);
 assert.equal(result.riskFreezeCleared,false);
 assert.equal(h.calls.length,1);
 assert.deepEqual(h.calls[0].args,[OWNER]);
 assert.match(h.calls[0].sql,/a\.owner_user_id=\$1::uuid/);
 assert.match(h.calls[0].sql,/a\.subaccount=1 AND a\.exchange_index=2/);
 assert.match(h.calls[0].sql,/i\.kind='ENTRY' AND i\.state='UNKNOWN'/);
 assert.doesNotMatch(h.calls[0].sql,/\b(UPDATE|DELETE|INSERT|TRUNCATE|FOR UPDATE)\b/);
});
test('foreign owner only reads its own account even with the same candidate ID',async()=>{
 const h=make([]);
 const r=await h.service.candidates(OTHER);
 assert.equal(r.ok,true);assert.deepEqual(r.candidates,[]);
 assert.deepEqual(h.calls.map(x=>x.args),[[OTHER]]);
});
test('multiple UNKNOWN entries require explicit selection and six or more refuse',async()=>{
 const same=[candidate,candidate];
 const r=await make(same).service.candidates(OWNER);
 assert.equal(r.ok,true);assert.equal(r.candidates.length,2);
 const six=await make(Array.from({length:6},()=>candidate)).service.candidates(OWNER);
 assert.equal(six.ok,false);assert.equal(six.reason,'unknown_accounting_candidates_ambiguous');
 assert.deepEqual(six.candidates,[]);
});
test('malformed/negative candidate or DB error never exposes provider or permits recovery',async()=>{
 for(const rows of [[{...candidate,reserved_micros:'0'}],[{...candidate,intent_id:'unknown'}],[{...candidate,created_at:'1'}],[{...candidate,created_at:'2026-02-30T00:00:00.000Z'}],[{...candidate,created_at:'2026-11-28T22:16:00Z'}]]){
  const r=await make(rows).service.candidates(OWNER);
  assert.equal(r.ok,false);assert.deepEqual(r.candidates,[]);
 }
 const bad=await make([],true).service.candidates(OWNER);
 assert.equal(bad.ok,false);assert.equal(bad.reason,'unknown_accounting_candidates_unavailable');
 assert.equal(JSON.stringify(bad).includes('private_connection_string_secret'),false);
 const invalid=make([]);
 assert.equal((await invalid.service.candidates('invalid')).ok,false);
 assert.equal(invalid.calls.length,0);
});
