import test from 'node:test';
import assert from 'node:assert/strict';
import {validatePlan,allocate,methods,micros,confirmedUSDC,usdc} from './mandate';
import {watchPools,readFeed,tokenKey,pools,inspectSecurity,discover} from './catalog';
import {compareDepth,parseBook,pairFor} from './venues';
import {inspectSeries,observePool} from './marketLens';
import {parseReview,reviewMarket} from './advisory';
import {currentIntelligence} from './intelligence';
import {jsonRpc,resetRpcCache} from './rpc';
import {readFileSync} from 'node:fs';
const token='0x'+'ab'.repeat(20),pair='0x'+'cd'.repeat(20);
const plan=validatePlan({selection:'manual',sector:'all',tokens:[token],excluded:[],watched:[],rules:methods.map(id=>({id,enabled:id==='swing',percent:80,budget:id==='swing'||id==='whales'?'100':'0',compound:id==='swing',ceiling:'200'}))});
const pool={chainId:'base',pairAddress:pair,dexId:'dex',baseToken:{symbol:'GAME',address:token},liquidity:{usd:100000},volume:{h24:40000},priceUsd:'0.012'};
test('envelopes cannot borrow paused budgets, pending or unsettled capital',()=>{
 const first=allocate(plan,micros('200'),[]);assert.equal(first.lines[0]!.entry,'80');assert.equal(first.unassigned,'0');
 assert.equal(allocate(plan,null,[]).lines[0]!.entry,'0');
 assert.equal(allocate(plan,micros('199.999999'),[]).lines[0]!.entry,'0');
 const ledger={strategy:'swing' as const,delta:'100000000',net:'100000000',held:'0',open:false};
 assert.equal(allocate(plan,micros('300'),[ledger]).lines[0]!.entry,'160');
 assert.equal(allocate(plan,micros('300'),[{...ledger,open:true}]).lines[0]!.entry,'0');
 assert.equal(allocate(plan,micros('300'),[{...ledger,delta:'-50000000',net:'-50000000'}]).lines[0]!.entry,'40');
});
test('input cannot supply ledger, duplicate strategies or negative amounts',()=>{
 assert.throws(()=>validatePlan({...plan,rules:methods.map(()=>plan.rules[0])}));
 for(const v of ['-1','10e3','0.0000001',5])assert.throws(()=>validatePlan({...plan,rules:plan.rules.map(r=>({...r,budget:v}))}));
 assert.throws(()=>validatePlan({...plan,excluded:[token]}));
 assert.deepEqual(validatePlan({...plan,profit:100}),plan);
 assert.equal(Object.keys(usdc).length,6);
});
test('only a scoped contract identifies the token, including case-sensitive mints',()=>{
 const mint='So11111111111111111111111111111111111111112';
 assert.equal(tokenKey('solana',mint),mint);
 assert.throws(()=>tokenKey('base',mint));assert.throws(()=>tokenKey('solana',token));
 assert.throws(()=>tokenKey('__proto__',token));
 const rows=pools([pool,{...pool,chainId:'ethereum'},pool,{...pool,priceUsd:'-1'}],'all');
 assert.equal(rows.length,2);assert.ok(rows.every(r=>r.executionAllowed===false));
 assert.equal(pools([pool],'avalanche').length,0);
});
test('AVAX contract lookup cannot select a token with a matching ticker on another chain',async()=>{
 const result=await discover('avalanche','AVAX','all',async url=>{
   assert.ok(url.includes('/avalanche/0xb31f66'));return [pool,{...pool,chainId:'avalanche',baseToken:{address:url.split('/').at(-1),symbol:'WAVAX'}}];
 });
 assert.equal(result.rows[0]?.symbol,'WAVAX');assert.equal(result.rows.length,1);
});
test('unknown security and sell restrictions do not pass as safe',()=>{
 assert.ok(inspectSecurity({},token).flags.length>0);
 assert.ok(inspectSecurity({result:{[token]:{is_honeypot:'1'}}},token).flags.includes('is_honeypot flagged'));
});
test('insufficient depth, stale snapshots, auctions and net negative spreads',()=>{
 const a=parseBook('a',{bids:[['99','2']],asks:[['100','1'],['102','2']]},10000,50);
 const b=parseBook('b',{bids:[['101','3']],asks:[['102','2']]},10000,50);
 assert.ok(Number(compareDepth(a,b,micros('100'),50,50,10,0n,10100).net)<0);
 assert.equal(compareDepth(a,b,micros('202'),0,0,0,0n,10100).net,'0');
 assert.throws(()=>compareDepth(a,b,micros('400'),0,0,0,0n,10100),/depth/);
 assert.throws(()=>compareDepth(a,b,micros('100'),1,1,1,0n,14000),/stale/);
 assert.throws(()=>parseBook('a',{auction_mode:true},1,1));
});
test('per-pool observation windows deduplicate, reset and do not short',()=>{
 const row=pools([pool],'base')[0]!;
 for(let i=0;i<20;i++)observePool(row,100+i);
 assert.equal(observePool(row,50000).length,2);assert.equal(observePool(row,200000).length,1);
 assert.equal(inspectSeries([...Array(14).fill(100),95,96],'swing'),'rebound below average');
 assert.equal(inspectSeries([...Array(15).fill(100),104],'trend'),'upward breakout');
 assert.equal(inspectSeries([1,2,3],'grid'),'warming up');
});
test('model outputs have no transaction fields and defaults never call any model',async()=>{
 assert.throws(()=>parseReview('{"assessment":"buy","note":"unsafe"}','astra',1));
 const result=parseReview('{"assessment":"risk","note":"news","action":"buy"}','local',1);
 assert.equal('action' in result,false);
 let sent=0;
 await reviewMarket({} as never,currentIntelligence(),{},async()=>{sent++;throw new Error('unexpected');});
 assert.equal(sent,0);
});
test('crypto feature modules do not import prediction, stock or signing code',()=>{
 for(const name of ['advisory','planStore','mandate','marketLens','catalog','venues','swarm']){
   assert.doesNotMatch(readFileSync('src/lib/crypto/'+name+'.ts','utf8'),/warren-runtime|v13-production|lib\/strike|lib\/stocks|eth_send|signTransaction|child_process/i);
 }
});

test('both spot markets must be unique and online with compatible lot rules',()=>{
 const product={id:'AVAX-USD',base_currency:'AVAX',quote_currency:'USD',base_increment:'0.00000001',min_market_funds:'1',status:'online',cancel_only:false,trading_disabled:false,limit_only:false,post_only:false,auction_mode:false};
 const pair={wsname:'AVAX/USD',altname:'AVAXUSD',status:'online',lot_decimals:5,ordermin:'0.5',costmin:'0.5'};
 const markets={error:[],result:{AVAXUSD:pair}};
 assert.equal(pairFor('AVAX',[product],markets).limits.step,10n**13n);
 assert.throws(()=>pairFor('AVAX',[{...product,auction_mode:true}],markets),/offline/);
 assert.throws(()=>pairFor('AVAX',[product,product],markets),/unique/);
 assert.throws(()=>pairFor('AVAX',[product],{error:[],result:{AVAXUSD:{...pair,wsname:'AVAX/USDT'}}}),/unique/);
 assert.throws(()=>pairFor('AVAX/../',[product],markets));
});
test('sub-cent tokens keep quote precision, round lots down and require minimums',()=>{
 const data={bids:[['0.00000199','150000000']],asks:[['0.00000201','150000000']]};
 const a=parseBook('first',data,2000,20),b=parseBook('second',data,2000,20);
 const limits={step:10n**18n,minimum:10n**24n,minCost:1000000n};
 const out=compareDepth(a,b,micros('100'),10,10,5,0n,2100,limits);
 assert.ok(micros(out.spent)<=micros('100'));assert.ok(out.net.startsWith('-'));
 assert.throws(()=>compareDepth(a,b,micros('1'),10,10,5,0n,2100,limits),/minimum/);
});
test('a direct wallet read cannot reuse a prior RPC observation',async()=>{
 resetRpcCache();let n=0;
 const fetchImpl=async()=>new Response(JSON.stringify({result:++n}));
 const a=await jsonRpc<number>(137,'eth_chainId',[],{fetchImpl,now:100});
 const b=await jsonRpc<number>(137,'eth_chainId',[],{fetchImpl,now:101,maxAgeMs:0});
 assert.equal(a.value,1);assert.equal(b.value,2);resetRpcCache();
});

test('all 100 saved contracts are checked in bounded batches and missing pools are explicit',async()=>{
 const tokens=Array.from({length:100},(_,i)=>'0x'+(i+1).toString(16).padStart(40,'0'));
 let reads=0;
 const results=await watchPools('base',tokens,async url=>{
   reads++;
   const addresses=url.split('/').at(-1)!.split(',');
   assert.ok(addresses.length<=20);
   return [...addresses.map(address=>({...pool,baseToken:{symbol:'ALT',address}})),pool];
 });
 assert.equal(reads,5);assert.equal(results.rows.length,100);assert.deepEqual(results.issues,[]);
 assert.deepEqual(results.rows.map(x=>x.address).sort(),[...tokens].sort());
 assert.ok((await watchPools('base',tokens,async()=>[pool])).issues.length);
});
test('category lookup joins by ID with one address directory and fails closed on symbol clones',async()=>{
 let calls=0;
 const result=await discover('base','','gaming',async url=>{
   calls++;
   if(url.includes('/coins/list?'))return [{id:'game',platforms:{base:token}},{id:'other',platforms:{base:pair}}];
   if(url.includes('/coins/markets?'))return [{id:'game'}];
   return [pool,{...pool,baseToken:{address:pair,symbol:'GAME'}}];
 });
 assert.equal(calls,3);assert.equal(result.rows.length,1);assert.equal(result.rows[0]?.address,token);
});
test('one public provider refusal cannot poison the hour-long cache',async()=>{
 const send=globalThis.fetch;let calls=0;
 try{
   globalThis.fetch=async()=>++calls===1?new Response(null,{status:429}):Response.json({ok:true});
   const get=()=>readFeed('https://test.invalid/public-cache',3600000);
   await assert.rejects(get,/unavailable/);assert.deepEqual(await get(),{ok:true});
   assert.deepEqual(await get(),{ok:true});assert.equal(calls,2);
 }finally{globalThis.fetch=send;}
});
