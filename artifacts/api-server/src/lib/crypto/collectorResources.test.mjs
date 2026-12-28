import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import ts from 'typescript';

// Exercise the real modules with a private clock, fake HTTP and no database.
function load(file, modules, globals={}) {
  const source = readFileSync(new URL(file+'.ts', import.meta.url), 'utf8');
  const js = ts.transpileModule(source, {compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS,
  }}).outputText;
  const exports = {};
  const inject = {fetch: async () => assert.fail('unexpected network'), ...globals};
  compileFunction(js, ['exports','require', ...Object.keys(inject)])(
    exports, name => {assert.ok(Object.hasOwn(modules,name),name);return modules[name];}, ...Object.values(inject));
  return exports;
}

function rpcFixture() {
  let cache;
  class ObservedMap extends Map {constructor(){super();cache=this;}}
  const api=load('rpc',{'./chains':{rpcUrlsFor:()=>['https://example.invalid']}},{Map:ObservedMap});
  let calls=0;
  const read=(method, params, now, value='0x01', maxAgeMs=4000) =>
    api.jsonRpc(8453, method, params, {now, maxAgeMs,fetchImpl:async()=>{
      calls++;return {ok:true,json:async()=>({result:value})};
    }});
  return {cache,read,calls:()=>calls,reset:api.resetRpcCache};
}

test('moving log ranges return all data without retaining previous block payloads',async()=>{
  const f=rpcFixture();
  for(let i=0;i<120;i++){
    const logs=Array.from({length:100},(_,j)=>({blockNumber:i,data:String(j)}));
    const response=await f.read('eth_getLogs',[{fromBlock:i,toBlock:i+5}],20_000*i,logs,8_000);
    assert.equal(response.value,logs);
  }
  assert.equal(f.calls(),120);
  assert.equal(f.cache.size,0);
});
test('expiry prunes unrelated keys and a shorter requested age wins',async()=>{
  const f=rpcFixture();
  await f.read('eth_call',[1],1000);
  await f.read('eth_call',[1],1010);
  assert.equal(f.calls(),1);
  assert.equal((await f.read('eth_call',[1],1020,'0x02',10)).value,'0x02');
  await f.read('eth_call',[2],8000);
  assert.equal(f.cache.size,1);
  await f.read('eth_call',[2],8001,'0x03',0);
  assert.equal(f.calls(),4);
  f.reset();assert.equal(f.cache.size,0);
});
test('same-tick fanout has a hard limit and oversized cache inputs are bypassed',async()=>{
  const f=rpcFixture();
  await Promise.all(Array.from({length:400},(_,i)=>f.read('eth_call',[i],100)));
  assert.ok(f.cache.size<=128);
  f.reset();
  const large='a'.repeat(70000);
  assert.equal((await f.read('eth_getCode',[1],100,large)).value,large);
  await f.read('eth_call',[large],100);
  assert.equal(f.cache.size,0);
});
test('a late older response cannot replace a newer cached observation',async()=>{
  let settle;
  const api=load('rpc',{'./chains':{rpcUrlsFor:()=>['https://example.invalid']}});
  const read=(now,fetchImpl)=>api.jsonRpc(1,'eth_blockNumber',[],{now,fetchImpl});
  const ok=result=>({ok:true,json:async()=>({result})});
  const old=read(10,()=>new Promise(r=>{settle=r;}));
  await read(20,async()=>ok('newer'));
  settle(ok('older'));await old;
  assert.equal((await read(30,async()=>ok('unexpected'))).value,'newer');
});

const flush=()=>new Promise(r=>setImmediate(r));
function workerFixture(){
  const pending=[],writes=[],warn=[];
  let tick;
  const api=load('worker',{
    '@workspace/db':{pool:{}},
    './identities':{liveCryptoExecutionEnabled:()=>false},
    './intelligence':{collectIntelligence:()=>new Promise((resolve,reject)=>pending.push({resolve,reject}))},
    './persistence':{persistEvidence:async(_db,_kind,row)=>{writes.push(row);}},
  },{
    setInterval:f=>{tick=f;return {unref(){}};},clearInterval:()=>{},
    console:{warn:(...args)=>warn.push(args)},
  });
  return {api,pending,writes,warn,tick:()=>tick()};
}
test('slow polls never overlap, stop fences stale completions and restart recovers',async()=>{
  const {api,pending,writes,tick}=workerFixture();
  api.startCryptoIntelligenceWorker();
  for(let i=0;i<5;i++)tick();
  assert.equal(pending.length,1);
  api.stopCryptoIntelligenceWorker();api.startCryptoIntelligenceWorker();
  assert.equal(pending.length,1);
  pending[0].resolve('obsolete');await flush();
  assert.deepEqual(writes,[]);
  tick();pending[1].resolve('current');await flush();
  assert.deepEqual(writes,['current']);
  api.stopCryptoIntelligenceWorker();
});
test('failed polls emit bounded diagnostics and release the next interval',async()=>{
  const {api,pending,writes,warn,tick}=workerFixture();
  api.startCryptoIntelligenceWorker();
  pending[0].reject(new Error('secret fixture'));await flush();
  assert.equal(warn.length,1);
  assert.doesNotMatch(JSON.stringify(warn),/secret fixture/);
  tick();pending[1].resolve('retry');await flush();
  assert.deepEqual(writes,['retry']);
  api.stopCryptoIntelligenceWorker();
});

// Model cold requests to the public market endpoint during worker startup.
function observations(clock=Date) {
  const waiting=[];
  const api=load('intelligence',{
    './amounts':{},'./chains':{activatedChains:()=>[]},
    './quotes':{collectExecutableQuotes:async()=>[]},'./rpc':{},
    './whales':{collectWhaleEvents:async()=>({events:[],missing:[]})},
    './social':{collectSocialObservation:async()=>({observation:null,missing:[]})},
  },{Date:clock,fetch:()=>new Promise(r=>waiting.push(r))});
  return {api,waiting};
}
test('concurrent default collection shares a single public sweep and releases it after completion',async()=>{
  const {api,waiting}=observations();
  const first=api.collectIntelligence(),second=api.collectIntelligence();
  assert.equal(waiting.length,3);
  const resolvePrice=r=>r({ok:true,json:async()=>({data:{amount:'3'}})});
  waiting.splice(0).forEach(resolvePrice);
  const [a,b]=await Promise.all([first,second]);
  assert.equal(a.observedAt,b.observedAt);
  assert.equal(api.ethPriceHistory().length,1);
  const next=api.collectIntelligence();
  assert.equal(waiting.length,3);
  waiting.splice(0).forEach(resolvePrice);await next;
  assert.equal(api.ethPriceHistory().length,2);
});
test('expired and future-dated snapshots cannot supply fresh gas, quotes or prices',()=>{
  const {api}=observations();
  const original={observedAt:1000,history:[],gas:[{stale:false}],prices:[{stale:false,executable:true}],
    quotes:[{stale:false,executable:true}],health:'ok'};
  api.replaceIntelligence(original);
  assert.equal(api.currentIntelligence(31000).gas[0].stale,false);
  for(const now of [31001,999,NaN]){
    const result=api.currentIntelligence(now);
    assert.equal(result.gas[0].stale,true);
    assert.equal(result.prices[0].executable,false);
    assert.equal(result.quotes[0].executable,false);
  }
  assert.equal(original.gas[0].stale,false);
  api.replaceIntelligence({...original,health:'unavailable'});
  assert.equal(api.currentIntelligence(32000).health,'unavailable');
  assert.equal(api.executablePrice({observedAt:1000,stale:false,executable:true,priceUsdMicros:5n},999),false);
});
test('error responses are released before using the next provider',async()=>{
  let cancels=0;
  const api=load('rpc',{'./chains':{rpcUrlsFor:()=>['https://first.invalid','https://second.invalid']}});
  const result=await api.jsonRpc(1,'eth_blockNumber',[],{now:1,fetchImpl:async url=>{
    if(url.includes('first'))return {ok:false,status:429,body:{cancel:async()=>{cancels++;}}};
    return {ok:true,json:async()=>({result:'ok'})};
  }});
  assert.equal(result.value,'ok');assert.equal(cancels,1);
});

test('a cold collection already past its freshness window never reports live prices',async()=>{
  let now=1000;
  const {api,waiting}=observations({now:()=>now});
  const first=api.collectIntelligence();
  now+=30001;
  for(const r of waiting)r({ok:true,json:async()=>({data:{amount:'3'}})});
  const value=await first;
  assert.equal(value.prices[0].stale,true);
  assert.equal(value.health,'degraded');
});
