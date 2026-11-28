import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {pool} from '@workspace/db';
import {createOwnerUnknownRecoveryService} from './ownerUnknownRecoveryService';
after(async()=>{await pool.end();});
test('real disposable PostgreSQL schema supports owner-only UNKNOWN candidate query',async()=>{
 const service=createOwnerUnknownRecoveryService({
  db:pool,now:Date.now,isScheduled:()=>false,
  material:async()=>{throw Error('signing_not_authorized');},
  readFeeds:async()=>{throw Error('provider_not_authorized');}
 } as never);
 const first=await service.candidates('11111111-1111-4111-8111-111111111111');
 const other=await service.candidates('22222222-2222-4222-8222-222222222222');
 assert.equal(first.ok,true,JSON.stringify(first));
 assert.equal(other.ok,true,JSON.stringify(other));
 assert.deepEqual(first.candidates,[]);
 assert.deepEqual(other.candidates,[]);
 assert.equal(first.tradingAuthorized,false);
 assert.equal(first.ordersSubmitted,false);
});
