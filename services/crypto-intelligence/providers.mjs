// Independent research adapters. All requests are read-only provider calls.
const DEX='https://api.dexscreener.com';
const BIRD='https://public-api.birdeye.so';
const JUP='https://api.jup.ag/swap/v2/order';
const HELIUS='https://mainnet.helius-rpc.com/v1/parsed-events/scan';
const SOCIAL='https://public.api.bsky.app/xrpc/app.bsky.feed.searchPosts';
export const USDC='EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const CHAINS=['solana','base','avalanche'];
const SOL=/^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const EVM=/^0x[0-9a-fA-F]{40}$/;
const UINT=/^[0-9]{1,30}$/;
export class ProviderError extends Error {
  constructor(source,reason){super(source+': '+reason);this.source=source;this.reason=reason;}
}
function assert(ok,source,reason){if(!ok)throw new ProviderError(source,reason);}
const number=(n)=>typeof n==='number'&&Number.isFinite(n)?n:null;
const nonnegative=(n)=>number(n)!==null&&n>=0?n:null;
const positive=(n)=>typeof n==='string'&&/^[0-9]+(?:\.[0-9]+)?$/.test(n)&&Number.isFinite(Number(n))&&Number(n)>0?Number(n):null;
export function validAddress(chain,a){return typeof a==='string'&&(chain==='solana'?SOL.test(a):['base','avalanche'].includes(chain)&&EVM.test(a));}
const canonical=(chain,a)=>chain==='solana'?a:a.toLowerCase();
function mint(a){assert(validAddress('solana',a),'input','invalid Solana address');return a;}
function units(a){assert(typeof a==='string'&&UINT.test(a)&&BigInt(a)>0n,'input','invalid positive atomic amount');return BigInt(a);}
function array(x,source){assert(Array.isArray(x),source,'invalid response schema');return x;}
function key(value,source){assert(typeof value==='string'&&value.trim()!=='',source,'API credential not configured');return value;}
export function createProviders({fetcher=globalThis.fetch,env=process.env,clock=Date.now}={}){
  // Never expose provider error bodies (which can include secrets or token metadata).
  async function json(source,url,init={}){
    try {
      const response=await fetcher(url,{...init,redirect:'error',signal:AbortSignal.timeout(12000)});
      if(!response.ok)throw new ProviderError(source,'HTTP '+response.status);
      return await response.json();
    } catch(e){if(e instanceof ProviderError)throw e;throw new ProviderError(source,'request or JSON failed');}
  }
  async function market(){
    const raw=array(await json('dexscreener',DEX+'/token-boosts/top/v1'),'dexscreener');
    const seen=new Set(), candidates=[];
    for(const row of raw){
      if(!validAddress(row?.chainId,row?.tokenAddress)||nonnegative(row.totalAmount)===null)continue;
      const address=canonical(row.chainId,row.tokenAddress), id=row.chainId+':'+address;
      if(seen.has(id))continue;seen.add(id);
      candidates.push({chain:row.chainId,address,paidBoost:row.totalAmount});
    }
    const selected=candidates.sort((a,b)=>b.paidBoost-a.paidBoost).slice(0,20);
    const result=[];
    // Batch by network (maximum 20 addresses, below DEX Screener's 30-address limit).
    for(const chain of CHAINS){
      const group=selected.filter(r=>r.chain===chain);
      if(!group.length)continue;
      const pairs=array(await json('dexscreener',DEX+'/tokens/v1/'+chain+'/'+group.map(r=>r.address).join(',')),'dexscreener');
      for(const r of group){
        const matches=pairs.filter(p=>p?.chainId===chain&&validAddress(chain,p.baseToken?.address)&&canonical(chain,p.baseToken.address)===r.address&&typeof p.pairAddress==='string'&&positive(p.priceUsd)!==null&&nonnegative(p.liquidity?.usd)!==null)
          .sort((a,b)=>b.liquidity.usd-a.liquidity.usd);
        const p=matches[0];
        result.push({...r,market:p?{symbol:typeof p.baseToken.symbol==='string'?p.baseToken.symbol.slice(0,40):null,pairAddress:p.pairAddress,dex:typeof p.dexId==='string'?p.dexId:null,priceUsd:positive(p.priceUsd),liquidityUsd:nonnegative(p.liquidity.usd),volume24h:nonnegative(p.volume?.h24),change1h:number(p.priceChange?.h1),change5m:number(p.priceChange?.m5),change24h:number(p.priceChange?.h24),pairCreatedAt:nonnegative(p.pairCreatedAt),buys1h:nonnegative(p.txns?.h1?.buys),sells1h:nonnegative(p.txns?.h1?.sells),poolCount:matches.length}:null});
      }
    }
    return {source:'DEX Screener',observedAt:clock(),selection:'paid promotion; not organic popularity',items:result};
  }
  async function topTraders(token){
    mint(token);
    const query=new URLSearchParams({address:token,time_frame:'7d',sort_by:'realized_pnl',sort_type:'desc',limit:'10'});
    const response=await json('birdeye',BIRD+'/defi/v2/tokens/top_traders?'+query,{headers:{'X-API-KEY':key(env.BIRDEYE_API_KEY,'birdeye'),'x-chain':'solana'}});
    assert(response?.success===true,'birdeye','unsuccessful response');
    const seen=new Set(),items=[];
    for(const row of array(response.data?.items,'birdeye')){
      if(!validAddress('solana',row?.owner)||seen.has(row.owner)||number(row.realizedPnl)===null)continue;
      seen.add(row.owner);
      items.push({wallet:row.owner,realizedPnlUsd:row.realizedPnl,volumeUsd:nonnegative(row.volumeUsd),tags:Array.isArray(row.tags)?row.tags.filter(t=>typeof t==='string').slice(0,20):[],scope:'single token, 7 days',qualifiedForCopy:false});
    }
    return {source:'Birdeye',token,observedAt:clock(),items:items.sort((a,b)=>b.realizedPnlUsd-a.realizedPnlUsd).slice(0,10),warning:'Provider-reported token P&L; not whole-wallet results or independently verified profitability.'};
  }
  async function walletActivity(wallet){
    mint(wallet);
    const url=new URL(HELIUS);url.searchParams.set('api-key',key(env.HELIUS_API_KEY,'helius'));
    const response=await json('helius',url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({address:wallet,match:{programs:[{programId:'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4'},{programId:'6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P'}]},time:{gte:Math.floor(clock()/1000)-3600},status:'successful',limit:20,budget:{maxScannedTransactions:1000}})});
    const seen=new Set(),items=[];
    for(const row of array(response?.data,'helius')){
      if(typeof row?.signature!=='string'||! /^[1-9A-HJ-NP-Za-km-z]{64,100}$/.test(row.signature)||seen.has(row.signature))continue;
      seen.add(row.signature);
      const p=row.summary?.parsedData;
      const swap=row.summary?.type==='swap'&&validAddress('solana',p?.input_mint)&&validAddress('solana',p?.output_mint)&&p.input_mint!==p.output_mint&&typeof p.in_amount==='string'&&UINT.test(p.in_amount)&&typeof p.actual_out_amount==='string'&&UINT.test(p.actual_out_amount);
      items.push({signature:row.signature,blockTime:number(row.blockTime),type:swap?'provider-decoded swap':'other matching activity',inputMint:swap?p.input_mint:null,outputMint:swap?p.output_mint:null,inputAmount:swap?p.in_amount:null,outputAmount:swap?p.actual_out_amount:null,copyEligible:false});
    }
    return {source:'Helius Parsed Events',wallet,observedAt:clock(),items,partial:Boolean(response?.paginationToken),warning:'Matching activity does not prove this wallet was the beneficial trader. No copy order is authorized.'};
  }
  async function social(token){
    mint(token);
    const now=clock(),since=new Date(now-3600000).toISOString();
    const query=new URLSearchParams({q:token,sort:'latest',since,limit:'100'});
    const raw=await json('bluesky',SOCIAL+'?'+query);
    const authors=new Set(),posts=new Set();
    for(const row of array(raw?.posts,'bluesky')){
      const timestamp=Date.parse(row?.record?.createdAt);
      if(typeof row?.record?.text!=='string'||!row.record.text.includes(token)||typeof row?.author?.did!=='string'||typeof row?.uri!=='string'||!Number.isFinite(timestamp)||timestamp<now-3600000||timestamp>now+1000)continue;
      posts.add(row.uri);authors.add(row.author.did);
    }
    return {source:'Bluesky public search',token,observedAt:now,posts:posts.size,uniqueAuthors:authors.size,partial:typeof raw.cursor==='string',warning:'Exact mint mentions in one sampled network; not sentiment, unique humans or verified organic demand.'};
  }
  async function quote(input,output,amount){
    mint(input);mint(output);const n=units(amount);
    assert(input!==output,'input','identical mints');
    const params=new URLSearchParams({inputMint:input,outputMint:output,amount:n.toString()});
    const data=await json('jupiter',JUP+'?'+params,{headers:env.JUPITER_API_KEY?{'x-api-key':env.JUPITER_API_KEY}:{}});
    assert(data?.inputMint===input&&data?.outputMint===output&&data?.inAmount===n.toString()&&typeof data.outAmount==='string'&&UINT.test(data.outAmount)&&BigInt(data.outAmount)>0n&&!data.error&&!data.errorCode,'jupiter','invalid quote');
    // Do not accept or forward any assembled transaction; this endpoint has no taker.
    assert(!data.transaction,'jupiter','unexpected transaction');
    return {input,output,inAmount:n.toString(),outAmount:data.outAmount,observedAt:clock(),router:typeof data.router==='string'?data.router:null,signatureFeeLamports:nonnegative(data.signatureFeeLamports),priorityFeeLamports:nonnegative(data.prioritizationFeeLamports),rentFeeLamports:nonnegative(data.rentFeeLamports)};
  }
  async function roundTrip(token,amount){
    mint(token);const n=units(amount);
    assert(n<=1000000000n,'input','research quote capped at 1000 USDC');
    const first=await quote(USDC,token,n.toString());
    const second=await quote(token,USDC,first.outAmount);
    return {source:'Jupiter Swap V2',observedAt:clock(),first,second,grossDeltaAtomic:(BigInt(second.outAmount)-n).toString(),executable:false,warning:'Sequential indicative quotes only; no atomic execution guarantee, fee reconciliation or net arbitrage claim.'};
  }
  return {market,topTraders,walletActivity,social,roundTrip};
}
