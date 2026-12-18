import test from 'node:test';import assert from 'node:assert/strict';import express from 'express';import {once} from 'node:events';import type {AddressInfo} from 'node:net';
import {warrenKnownSettlementRouter} from './warrenKnownSettlement';
const owner='11111111-1111-4111-8111-111111111111',id='22222222-2222-4222-8222-222222222222';
test('known settlement HTTP boundary derives owner from authenticated middleware and never from caller fields',async()=>{
 const calls:Array<{method:string;owner:string;body:unknown}>=[];
 const port=Object.fromEntries(['preview','apply','cancel','outcome'].map(method=>[method,async(o:string,b:unknown)=>{calls.push({method,owner:o,body:b});return {ok:false,reason:'synthetic_service_refusal',ordersSubmitted:false,workerStarted:false};}]));
 const app=express();app.use(express.json());app.use('/known',warrenKnownSettlementRouter((req,res,next)=>{
  if(req.get('authorization')!=='Bearer synthetic-verified-aal2')return void res.status(401).json({error:'Unauthorized'});res.locals.strata={subject:owner};next();
 },port as never));const server=app.listen(0,'127.0.0.1');await once(server,'listening');const base='http://127.0.0.1:'+(server.address() as AddressInfo).port+'/known';
 try{
  for(const path of ['preview','apply','cancel'])assert.equal((await fetch(base+'/'+path,{method:'POST',headers:{'content-type':'application/json'},body:'{}'})).status,401);
  assert.equal(calls.length,0);
  const headers={authorization:'Bearer synthetic-verified-aal2','content-type':'application/json'};
  for(const body of [{ownerId:id},{targetUserId:id},{accountId:'foreign'}])assert.equal((await fetch(base+'/preview',{method:'POST',headers:{...headers,'X-Strata-Read-Intent':'inspect-known-warren-settlement'},body:JSON.stringify(body)})).status,400);
  assert.equal((await fetch(base+'/apply',{method:'POST',headers,body:'{}'})).status,400);assert.equal(calls.length,0);
  const preview=await fetch(base+'/preview',{method:'POST',headers:{...headers,'X-Strata-Read-Intent':'inspect-known-warren-settlement'},body:'{}'});assert.equal(preview.status,409);assert.equal(preview.headers.get('cache-control'),'private, no-store');
  assert.deepEqual(calls[0],{method:'preview',owner,body:undefined});
  for(const [path,intent] of [['apply','reconcile-known-warren-settlement'],['cancel','cancel-known-warren-settlement']]){
   const r=await fetch(base+'/'+path,{method:'POST',headers:{...headers,'X-Strata-Action-Intent':intent},body:JSON.stringify({ownerId:id})});assert.equal(r.status,409);assert.equal(calls.at(-1)!.owner,owner);
  }
  assert.equal((await fetch(base+'/outcome?requestId='+id+'&ownerId='+id,{headers})).status,400);
  assert.equal((await fetch(base+'/outcome?requestId='+id,{headers})).status,409);assert.equal(calls.at(-1)!.method,'outcome');
  assert.equal(calls.at(-1)!.owner,owner);
 }finally{server.close();await once(server,'close');}
});
