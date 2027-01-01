import {addressOf,check,networks,sectors,usdc} from './mandate';
import {looksLikeTickerImpersonation} from './assets';

type Row=Record<string,unknown>;
export const record=(x:unknown):Row=>x!==null&&typeof x==='object'&&!Array.isArray(x)?x as Row:{};
const numeric=(x:unknown)=>typeof x==='number'&&Number.isFinite(x)&&x>=0?x:null;
export function tokenKey(chain:string,token:unknown){
  check(Object.hasOwn(networks,chain),'unknown_network');
  if(chain!=='solana')return addressOf(token);
  check(typeof token==='string'&&/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(token),'invalid_mint');
  const alphabet='123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  let n=0n;for(const ch of token)n=n*58n+BigInt(alphabet.indexOf(ch));
  check(n>0n&&Math.ceil(n.toString(2).length/8)+(token.match(/^1*/)?.[0].length??0)===32,'invalid_mint');
  return token;
}
const coinList='https://api.coingecko.com/api/v3/coins/list?include_platform=true';
const cache=new Map<string,{until:number;value:Promise<unknown>}>();
let windowStart=0,calls=0;
export async function readFeed(url:string,ttl=30000,headers:Record<string,string>={}):Promise<unknown>{
  const now=Date.now();
  const hit=cache.get(url);
  if(hit&&hit.until>now)return hit.value;
  if(now-windowStart>=60000){windowStart=now;calls=0;}
  check(++calls<=100,'provider_rate_limited');
  if(cache.size>=160)cache.delete(cache.keys().next().value!);
  const value=(async()=>{
    const res=await fetch(url,{headers,redirect:'error',signal:AbortSignal.timeout(5000)});
    check(res.ok&&res.body,'provider_unavailable');
    const reader=res.body.getReader(),decoder=new TextDecoder();
    let size=0,body='';
    try{
      for(;;){
        const chunk=await reader.read();if(chunk.done)break;
        size+=chunk.value.byteLength;check(size<=(url===coinList?8000000:2500000),'large_response');
        body+=decoder.decode(chunk.value,{stream:true});
      }
      return JSON.parse(body+decoder.decode()) as unknown;
    }finally{await reader.cancel().catch(()=>{});}
  })();
  if(ttl>0)cache.set(url,{until:now+ttl,value});
  try{return await value;}
  catch(error){
    // Coalesce concurrent requests, but never replay a failed fetch as a long-lived snapshot.
    if(cache.get(url)?.value===value)cache.delete(url);
    throw error;
  }
}

export type PoolObservation={
  network:string;address:string;symbol:string;venue:string;pair:string;price:string;
  liquidity:number|null;volume:number|null;change:number|null;ageHours:number|null;
  flags:string[];executionAllowed:false;
};
export function pools(input:unknown,network:string,now=Date.now()):PoolObservation[]{
  check(Array.isArray(input),'invalid_catalog');
  const out=new Map<string,PoolObservation>();
  for(const row of input.slice(0,120)){
    try{
      const x=record(row),chain=String(x.chainId),base=record(x.baseToken);
      if(network!=='all'&&chain!==network)continue;
      const address=tokenKey(chain,base.address);
      const pair=tokenKey(chain,x.pairAddress);
      const symbol=String(base.symbol??'').replace(/[^a-zA-Z0-9$._-]/g,'').slice(0,24);
      if(!symbol||typeof x.dexId!=='string'||typeof x.priceUsd!=='string'||!/^\d{1,20}(\.\d{1,40})?$/.test(x.priceUsd)||Number(x.priceUsd)<=0)continue;
      const liquidity=numeric(record(x.liquidity).usd),volume=numeric(record(x.volume).h24);
      const recent=numeric(record(x.volume).h1),stamp=numeric(x.pairCreatedAt);
      const change=record(x.priceChange).h24;
      const ageHours=stamp&&stamp<=now?(now-stamp)/3600000:null;
      const flags:string[]=[];
      if(liquidity===null||liquidity<50000)flags.push('low or missing liquidity');
      if(volume===null||volume===0)flags.push('volume unavailable');
      if(volume&&liquidity&&volume>liquidity*20)flags.push('abnormal turnover');
      if(ageHours===null||ageHours<24)flags.push('new or undated pool');
      if(numeric(record(x.boosts).active))flags.push('paid promotion');
      if(chain!=='solana'&&looksLikeTickerImpersonation(symbol,networks[chain]!,address))flags.push('symbol collision');
      if(ageHours!==null&&ageHours>720&&recent&&volume&&recent>volume/4)flags.push('volume revival');
      const key=chain+':'+address;
      if(out.has(key)&&(out.get(key)!.liquidity??-1)>=(liquidity??-1))continue;
      out.set(key,{network:chain,address,symbol,venue:x.dexId.slice(0,35),pair,price:x.priceUsd,liquidity,volume,
        change:typeof change==='number'&&Number.isFinite(change)?change:null,ageHours,flags,executionAllowed:false});
    }catch{ /* malformed addresses cannot be trusted, even for display */ }
  }
  return [...out.values()].sort((a,b)=>(b.liquidity??0)-(a.liquidity??0));
}
const dex='https://api.dexscreener.com';
const cgCategories:Record<string,string>={gaming:'gaming',ai:'artificial-intelligence',meme:'meme-token',defi:'decentralized-finance-defi'};
const platforms:Record<string,string>={ethereum:'ethereum',base:'base',avalanche:'avalanche',arbitrum:'arbitrum-one',optimism:'optimistic-ethereum',polygon:'polygon-pos',bsc:'binance-smart-chain',solana:'solana'};
async function categoryCoins(sector:string,get:typeof readFeed){
  const key=process.env.STRATA_CRYPTO_COINGECKO_DEMO_KEY;
  const h:Record<string,string>=key?{'x-cg-demo-api-key':key}:{};
  // One shared contract directory and one ranking request per category.
  // Join on the provider's canonical ID. Never infer an address from a ticker.
  const [ranking,directory]=await Promise.all([
    get('https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&category='+cgCategories[sector]+'&per_page=10&order=volume_desc',300000,h),
    get(coinList,3600000,h),
  ]);
  check(Array.isArray(ranking)&&Array.isArray(directory),'categories_unavailable');
  const ids=ranking.slice(0,10).map(r=>record(r).id).filter((id):id is string=>typeof id==='string'&&/^[a-z0-9-]{1,90}$/.test(id));
  const found=new Map<string,Row>();
  for(const entry of directory){
    const {id,platforms:addresses}=record(entry);
    if(typeof id==='string'&&ids.includes(id))found.set(id,record(addresses));
  }
  return ids.flatMap(id=>found.has(id)?[found.get(id)!]:[]);
}

// Exact contracts only. Bound each URL, omit unrelated pools and report gaps
// rather than letting a partial response silently shrink a saved watchlist.
export async function watchPools(network:string,contracts:string[],get=readFeed){
  check(Object.hasOwn(networks,network)&&network!=='solana'&&contracts.length>0&&contracts.length<=100,'invalid_list');
  const addresses=[...new Set(contracts.map(addressOf))];
  const batches:string[][]=[];
  for(let i=0;i<addresses.length;i+=20)batches.push(addresses.slice(i,i+20));
  const replies=await Promise.allSettled(batches.map(async batch=>{
    const url=dex+'/tokens/v1/'+network+'/'+batch.join(',');
    return pools(await get(url),network).filter(row=>batch.includes(row.address));
  }));
  const rows=replies.flatMap(r=>r.status==='fulfilled'?r.value:[]);
  return {rows,issues:rows.length===addresses.length?[]:['missing contracts'],executionEnabled:false};
}
export async function discover(network:string,q:string,sector:string,get=readFeed){
  check(network==='all'||Object.hasOwn(networks,network),'invalid_network');
  check(sectors.some(v=>v===sector)&&/^[a-zA-Z0-9 ._$-]{0,65}$/.test(q),'invalid_filter');
  let rows:PoolObservation[]=[];
  const issues:string[]=[];
  if(Object.hasOwn(cgCategories,sector)){
    const coins=await categoryCoins(sector,get);
    const links=coins.flatMap(c=>Object.entries(platforms).flatMap(([chain,id])=>{
      if(network!=='all'&&network!==chain)return [];
      try{return [{chain,token:tokenKey(chain,c[id])}]}catch{return []}
    })).slice(0,8);
    const results=await Promise.allSettled(links.map(async({chain,token})=>pools(await get(dex+'/token-pairs/v1/'+chain+'/'+token),chain).filter(p=>p.address===token)));
    for(const r of results)if(r.status==='fulfilled')rows.push(...r.value);else issues.push('pool feed incomplete');
    if(q)rows=rows.filter(r=>r.symbol.toLowerCase().includes(q.toLowerCase())||r.address===(r.network==='solana'?q:q.toLowerCase()));
  }else if(network==='avalanche'&&(/^w?avax$/i.test(q)||!q&&sector==='all')){
    // Search by contract to avoid similarly named assets on unrelated chains.
    const wrapped='0xb31f66aa3c1e785363f0875a1b74e27b85fd66c7';
    rows=pools(await get(dex+'/token-pairs/v1/avalanche/'+wrapped),'avalanche').filter(r=>r.address===wrapped);
  }else if(q&&network!=='all'&&(q.startsWith('0x')||network==='solana'&&q.length>=32)){
    const token=tokenKey(network,q);
    rows=pools(await get(dex+'/token-pairs/v1/'+network+'/'+token),network).filter(p=>p.address===token);
  }else if(!q&&sector==='new'){
    const latest=await get(dex+'/token-profiles/latest/v1',90000);
    check(Array.isArray(latest),'profiles_unavailable');
    const targets=latest.filter(x=>network==='all'||record(x).chainId===network).slice(0,6);
    const results=await Promise.allSettled(targets.map(async x=>{
      const chain=String(record(x).chainId),token=tokenKey(chain,record(x).tokenAddress);
      return pools(await get(dex+'/token-pairs/v1/'+chain+'/'+token),chain).filter(p=>p.address===token);
    }));
    for(const r of results)if(r.status==='fulfilled')rows.push(...r.value);else issues.push('profile incomplete');
  }else{
    const query=q||({avalanche:'WAVAX',bsc:'WBNB',solana:'SOL',polygon:'WPOL',ethereum:'WETH USDC',optimism:'WETH OP',arbitrum:'WETH ARB',base:'WETH Base'} as Record<string,string>)[network]||'WETH USDC';
    rows=pools(record(await get(dex+'/latest/dex/search?q='+encodeURIComponent(query))).pairs,network);
    if(!q&&network!=='all'&&usdc[networks[network]!]){
      const more=await get(dex+'/token-pairs/v1/'+network+'/'+usdc[networks[network]!]).catch(()=>null);
      if(Array.isArray(more))rows.push(...pools(more,network));
    }
  }
  if(sector==='new')rows=rows.filter(r=>r.ageHours!==null&&r.ageHours<=24);
  if(sector==='revival')rows=rows.filter(r=>r.flags.includes('volume revival'));
  return {rows:[...new Map(rows.map(x=>[x.network+':'+x.address,x])).values()].slice(0,30),issues:[...new Set(issues)],executionEnabled:false};
}
export function inspectSecurity(raw:unknown,token:string){
  const r=record(record(record(raw).result)[addressOf(token)]),flags:string[]=[];
  for(const name of ['is_honeypot','cannot_sell_all','is_blacklisted','is_proxy','is_mintable','hidden_owner','can_take_back_ownership','transfer_pausable','slippage_modifiable']){
    if(r[name]!=='0')flags.push(name+(r[name]==='1'?' flagged':' unknown'));
  }
  if(r.is_open_source!=='1')flags.push('unverified source');
  for(const name of ['buy_tax','sell_tax'])if(typeof r[name]!=='string'||!/^0(\.0+)?$/.test(r[name]))flags.push(name+' positive or unknown');
  if(typeof r.owner_percent!=='string'||!/^(0(\.\d+)?|1(\.0+)?)$/.test(r.owner_percent)||Number(r.owner_percent)>0.1)flags.push('owner concentration or unknown');
  if(!Array.isArray(r.holders)||!r.holders.length||r.holders.some(h=>{
    const fraction=record(h).percent;
    return typeof fraction!=='string'||!/^(0(\.\d+)?|1(\.0+)?)$/.test(fraction)||Number(fraction)>0.2;
  }))flags.push('holder concentration or unknown');
  return {flags,executionEnabled:false};
}
export async function security(network:string,token:string){
  const id=networks[network];check(typeof id==='number'&&id>0,'evm_required');
  const address=addressOf(token);
  const r=await readFeed('https://api.gopluslabs.io/api/v1/token_security/'+id+'?contract_addresses='+address,120000);
  return inspectSecurity(r,address);
}
