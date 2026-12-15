import test from 'node:test';import assert from 'node:assert/strict';
import {prepareOwnerCashTransferLock,OWNER_CASH_TRANSFER_LOCK_CONFIRM} from './ownerCashTransferLock';
const owner='11111111-1111-4111-8111-111111111111',body={confirmation:OWNER_CASH_TRANSFER_LOCK_CONFIRM};
const fields=['positions','intents','exits','preparing','withdrawals','maintenance','topups','shards','pilots'];
function fixture(options:{block?:string;missing?:string;active?:boolean;unknownCommit?:boolean;rollbackCommit?:boolean;locked?:boolean;missingAccount?:boolean}={}){
 const calls:string[]=[];let discarded=false;
 const db={connect:async()=>({query:async(sql:string,args?:unknown[])=>{
  calls.push(sql);assert.doesNotMatch(sql,/DELETE|TRUNCATE|SET ROLE/);
  if(sql.includes('FROM public.v13_production_account WHERE owner_user_id=')){
   assert.deepEqual(args,[owner]);return {rows:options.missingAccount?[]:[{id:'funding-owner',commissioned:true,cash_precision_verified:true,blocked_reason:null,reserved_micros:'0',execution_enabled:!options.locked,kill_switch:!!options.locked,epoch:'3'}]};
  }
  if(sql.includes('FROM private.kalshi_account_worker_lease'))return {rows:[{state:options.active?'owned':'released',arm_requested:!!options.active,account_kill:false}]};
  if(sql.startsWith('SELECT\n   EXISTS'))return {rows:[Object.fromEntries(fields.filter(k=>k!==options.missing).map(k=>[k,k===options.block]))]};
  if(sql.startsWith('UPDATE public.v13_production_account')){
   assert.deepEqual(args,["funding-owner",owner,'3']);
   assert.doesNotMatch(sql,/SET[\s\S]*(cash_micros\s*=|policy_id\s*=|blocked_reason\s*=)/);
   return {rows:[{id:'funding-owner'}]};
  }
  if(sql==='COMMIT'){
   if(options.unknownCommit)throw Error('private connection detail');
   return {rows:[],command:options.rollbackCommit?'ROLLBACK':'COMMIT'};
  }
  if(sql==='BEGIN'||sql==='ROLLBACK'||sql.startsWith('SET LOCAL')||sql.startsWith('INSERT INTO public.v13_production_observation'))return {rows:[]};
  throw Error('unhandled fixture SQL');
 },release:(error?:Error)=>{discarded=!!error;}})};
 return {db,calls,discarded:()=>discarded};
}
test('cash transfer lock denies malformed requests without touching storage',async()=>{
 const prior=process.env.STRATA_OWNER_CASH_TRANSFERS_V1_ENABLED;process.env.STRATA_OWNER_CASH_TRANSFERS_V1_ENABLED='true';
 try{for(const bad of [null,{},[],{confirmation:'wrong'},{...body,owner_user_id:owner},{...body,amountCents:7500}]){
  const f=fixture();const r=await prepareOwnerCashTransferLock(owner,bad,f.db);assert.equal(r.ok,false);assert.equal(f.calls.length,0);assert.equal(r.transferAttempted,false);
 }}finally{if(prior===undefined)delete process.env.STRATA_OWNER_CASH_TRANSFERS_V1_ENABLED;else process.env.STRATA_OWNER_CASH_TRANSFERS_V1_ENABLED=prior;}
});
test('each independent exposure or operation gate and missing evidence prevents the safety transition',async()=>{
 const prior=process.env.STRATA_OWNER_CASH_TRANSFERS_V1_ENABLED;process.env.STRATA_OWNER_CASH_TRANSFERS_V1_ENABLED='true';
 try{for(const key of fields)for(const mode of ['block','missing'] as const){const f=fixture({[mode]:key});const r=await prepareOwnerCashTransferLock(owner,body,f.db);
  assert.equal(r.ok,false,key+':'+mode);assert.ok(!f.calls.some(s=>s.startsWith('UPDATE')));assert.ok(f.calls.includes('ROLLBACK'));
 }}finally{if(prior===undefined)delete process.env.STRATA_OWNER_CASH_TRANSFERS_V1_ENABLED;else process.env.STRATA_OWNER_CASH_TRANSFERS_V1_ENABLED=prior;}
});
test('only acknowledged COMMIT reports a lock; ambiguous commit never retries or grants transfer authority',async()=>{
 const prior=process.env.STRATA_OWNER_CASH_TRANSFERS_V1_ENABLED;process.env.STRATA_OWNER_CASH_TRANSFERS_V1_ENABLED='true';
 try{
  const f=fixture();assert.equal((await prepareOwnerCashTransferLock(owner,body,f.db)).ok,true);
  for(const options of [{unknownCommit:true},{rollbackCommit:true}]){const f=fixture(options);const r=await prepareOwnerCashTransferLock(owner,body,f.db);
   assert.equal(r.reason,'funding_commit_unconfirmed');assert.equal(r.locked,false);assert.equal(r.transferAttempted,false);assert.equal(f.discarded(),true);assert.equal(f.calls.filter(s=>s==='COMMIT').length,1);
  }
  const locked=fixture({locked:true});assert.equal((await prepareOwnerCashTransferLock(owner,body,locked.db)).reason,'funding_lock_already_set');
  assert.ok(!locked.calls.some(s=>s.startsWith('UPDATE')||s.startsWith('INSERT')));
 }finally{if(prior===undefined)delete process.env.STRATA_OWNER_CASH_TRANSFERS_V1_ENABLED;else process.env.STRATA_OWNER_CASH_TRANSFERS_V1_ENABLED=prior;}
});