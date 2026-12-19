import test from 'node:test';
import assert from 'node:assert/strict';
import {createProviders,USDC} from './providers.mjs';
import {makeServer} from './server.mjs';
const M='So11111111111111111111111111111111111111112';
const W='11111111111111111111111111111111';
const A='0x'+'a'.repeat(40);
const NOW=1800000000000;
const env={BIRDEYE_API_KEY:'bird-test',HELIUS_API_KEY:'helius-test',JUPITER_API_KEY:'jup-test'};
const ok=data=>({ok:true,json:async()=>data});
const provider=(fetcher,options={})=>createProviders({fetcher,env,clock:()=>NOW,...options});
test('market joins correct base token, chooses deepest pool, preserves paid promotion and missing data',async()=>{
 const calls=[];
 const p=provider(async u=>{calls.push(String(u));if(String(u).includes('boosts'))return ok([{chainId:'solana',tokenAddress:M,totalAmount:10},{chainId:'solana',tokenAddress:M,totalAmount:8},{chainId:'base',tokenAddress:A,totalAmount:5},{chainId:'solana',tokenAddress:A,totalAmount:99}]);
 if(String(u).includes('/base/'))return ok([]);
 const row={chainId:'solana',baseToken:{address:M,symbol:'TEST'},pairAddress:'pool',priceUsd:'2',liquidity:{usd:100}};
 return ok([row,{...row,pairAddress:'deep',liquidity:{usd:1000}},{...row,baseToken:{address:W},liquidity:{usd:99999}}]);});
 const result=await p.market();
 assert.equal(calls.length,3);assert.equal(result.items.length,2);assert.equal(result.items[0].market.pairAddress,'deep');assert.equal(result.items[1].market,null);assert.match(result.selection,/paid/);
});
test('top traders uses documented PnL sort and refuses fabricated copy eligibility',async()=>{
 const p=provider(async(u,init)=>{assert.match(String(u),/sort_by=realized_pnl/);assert.equal(init.headers['X-API-KEY'],'bird-test');return ok({success:true,data:{items:[{owner:M,realizedPnl:200,volumeUsd:1000,tags:['insider']},{owner:W,realizedPnl:-5},{owner:M,realizedPnl:999},{owner:A,realizedPnl:50}]}});});
 const r=await p.topTraders(M);assert.equal(r.items.length,2);assert.equal(r.items[0].realizedPnlUsd,200);assert.equal(r.items[0].qualifiedForCopy,false);assert.deepEqual(r.items[0].tags,['insider']);
 await assert.rejects(p.topTraders(A),/invalid Solana/);
});
test('Helius scan limits credits and rejects undecoded activity as a swap',async()=>{
 const sig='a'.repeat(88),sig2='b'.repeat(88);
 const p=provider(async(u,init)=>{assert.equal(new URL(u).searchParams.get('api-key'),'helius-test');const b=JSON.parse(init.body);assert.equal(b.budget.maxScannedTransactions,1000);assert.equal(b.address,W);return ok({data:[{signature:sig,blockTime:NOW/1000,summary:{type:'swap',parsedData:{input_mint:M,output_mint:USDC,in_amount:'5',actual_out_amount:'3'}}},{signature:sig},{signature:sig2,summary:{type:'swap',parsedData:{}}}],paginationToken:'page'});});
 const r=await p.walletActivity(W);assert.equal(r.items.length,2);assert.equal(r.items[0].type,'provider-decoded swap');assert.equal(r.items[1].type,'other matching activity');assert.equal(r.items[0].copyEligible,false);assert.equal(r.partial,true);
});
test('social exact mint, time bounds, deduplication and unique authors',async()=>{
 const row={uri:'a',author:{did:'did:a'},record:{createdAt:new Date(NOW-100).toISOString(),text:M}};
 const p=provider(async()=>ok({posts:[row,row,{...row,uri:'b'},{...row,uri:'c',author:{did:'did:b'}},{...row,uri:'d',record:{...row.record,text:'unrelated'}},{...row,uri:'old',record:{...row.record,createdAt:new Date(NOW-7200000).toISOString()}}]}));
 const r=await p.social(M);assert.equal(r.posts,3);assert.equal(r.uniqueAuthors,2);
});
test('Jupiter round trip uses atomic units, exact output amount, no taker or transaction',async()=>{
 const calls=[];
 const p=provider(async u=>{const q=new URL(u).searchParams;calls.push(q);return ok({inputMint:q.get('inputMint'),outputMint:q.get('outputMint'),inAmount:q.get('amount'),outAmount:calls.length===1?'12345':'990000',router:'metis'});});
 const r=await p.roundTrip(M,'1000000');
 assert.equal(r.grossDeltaAtomic,'-10000');assert.equal(r.executable,false);assert.equal(calls[1].get('amount'),'12345');assert.equal(calls[0].has('taker'),false);assert.equal(calls[1].get('outputMint'),USDC);
 await assert.rejects(p.roundTrip(M,'1000000001'),/capped/);
});
test('missing API keys, provider failures and invalid quote fail closed',async()=>{
 const p=provider(async()=>{throw Error('SECRET should not escape');},{env:{}});
 await assert.rejects(p.topTraders(M),/credential not configured/);
 await assert.rejects(p.market(),e=>e.message==='dexscreener: request or JSON failed');
 const bad=provider(async u=>{const q=new URL(u).searchParams;return ok({inputMint:q.get('inputMint'),outputMint:q.get('outputMint'),inAmount:q.get('amount'),outAmount:'1',transaction:'unexpected'});});
 await assert.rejects(bad.roundTrip(M,'100'),/unexpected transaction/);
});
test('private HTTP boundary authenticates, blocks writes, rate limits and does not expose provider keys',async t=>{
 const token='x'.repeat(32);
 const server=makeServer({token,clock:()=>NOW,providers:{market:async()=>({items:[]})}});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
 const origin='http://127.0.0.1:'+server.address().port;
 const headers={Authorization:'Bearer '+token};
 assert.equal((await fetch(origin+'/health')).status,200);
 assert.equal((await fetch(origin+'/v1/market')).status,401);
 assert.equal((await fetch(origin+'/v1/market',{method:'POST',headers})).status,405);
 const response=await fetch(origin+'/v1/market',{headers});assert.equal(response.status,200);assert.deepEqual(await response.json(),{execution:false,data:{items:[]}});
 assert.equal((await fetch(origin+'/v1/market',{headers})).status,429);
 assert.equal((await fetch(origin+'/v1/execute',{headers})).status,404);
});
