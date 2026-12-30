import test from 'node:test';
import assert from 'node:assert/strict';
import {createStoppedCashBracketAdapter,readStoppedCashDatabaseLeg} from './stoppedCashDiagnosticAdapters';

const owner='11111111-1111-4111-8111-111111111111',at=1_786_000_000_000;
const fp='b'.repeat(64),material={keyId:'fixture',privateKey:'never-export-this'};
const bal='/trade-api/v2/portfolio/balance';
test('each of two full scans and three scoped balances rebinds the verified owner',async()=>{
 const calls:string[]=[];let balances=0;
 const adapter=createStoppedCashBracketAdapter({now:()=>at,get:async(c,path,query,fetcher,host,bound,signal)=>{
  assert.equal(c,material);assert.equal(fetcher,undefined);assert.equal(host,undefined);assert.equal(bound,owner);
  assert.ok(signal);calls.push(path);
  if(path===bal){balances++;assert.equal(query,'?subaccount=1&exchange_index=2');return {balance:2500,balance_dollars:'25.0000',updated_ts:13};}
  assert.match(query??'',/subaccount=1&exchange_index=2/);
  const key=path.endsWith('/positions')?'positions':path.split('/').at(-1)!;
  return {[key]:[],cursor:''};
 }});
 const mapped=await adapter(owner,material,at,[],fp);
 assert.ok(mapped&&mapped.cashMicros==='25000000'&&mapped.authenticated===true&&mapped.complete===true);
 assert.equal(balances,3);
 assert.equal(calls.length,15);
 const paths=(suffixes:string[])=>suffixes.map(k=>'/trade-api/v2/'+k).sort();
 for(const start of [0,7]){
  assert.equal(calls[start],bal);
  assert.deepEqual(calls.slice(start+1,start+3).sort(),paths(['portfolio/fills','historical/fills']));
  assert.deepEqual(calls.slice(start+3,start+7).sort(),
   paths(['portfolio/orders','historical/orders','portfolio/positions','portfolio/settlements']));
 }
 assert.equal(calls[14],bal);
});
test('database leg uses REPEATABLE READ READ ONLY and releases safely on errors',async()=>{
 const calls:string[]=[];let failed=0;
 const connection=async()=>({query:async(sql:string)=>{calls.push(sql);if(sql==='SELECT broken')throw Error('db');return {rows:[{}]};},
  release:(discard?:boolean)=>{if(discard)failed++;}});
 assert.equal(await readStoppedCashDatabaseLeg(connection,async(q)=>(await q.query('SELECT 1')).rows.length),1);
 await assert.rejects(readStoppedCashDatabaseLeg(connection,q=>q.query('SELECT broken')),/stopped_cash_readonly/);
 assert.equal(failed,1);
 assert.equal(calls.filter(s=>s==='BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY').length,2);
 assert.equal(calls.at(-1),'ROLLBACK');
});
