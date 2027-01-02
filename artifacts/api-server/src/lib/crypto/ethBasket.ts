import type {Pool} from '@workspace/db';
import {basketState,type Scope} from './planStore';
import {pools,readFeed,watchPools,security} from './catalog';
import {findVerifiedAsset} from './assets';
import {currentIntelligence,collectIntelligence} from './intelligence';
import {evaluateSocialMomentum} from './strategies';
import {jsonRpc} from './rpc';
import {inspectSeries,observePool} from './marketLens';
import {check,addressOf} from './mandate';
import {allocateEth,signalFor,swapActivity,listedDecimals,quoteSidePrices,type Strategy} from './ethBudget';

const allowed=['swing','whale','social','arbitrage','trend','grid'];
async function quantity(chainId:number,method:string,params:unknown[]){
  const r=await jsonRpc<string>(chainId,method,params,{maxAgeMs:0,timeoutMs:4000});
  check(r.ok&&!r.stale&&r.value&&/^0x[0-9a-f]{1,64}$/i.test(r.value),'balance_unavailable');
  return BigInt(r.value);
}

// Owner-bound reads only. No persisted signing capability or transaction data
// returned by the market feeds. The wallet constructs and signs its own call.
export async function basketFor(pool:Pool,scope:Scope,body:Record<string,unknown>){
  const {address,chainId}=scope;
  const network=chainId===1?'ethereum':'base';
  const method=body.method as Strategy;
  check(allowed.includes(method)&&[1,8453].includes(chainId),'invalid_rule');
  check(typeof body.amount==='string'&&(body.mode==='percent'||body.mode==='fixed'),'invalid_budget');
  const {reserved,control}=await basketState(pool,scope);
  const start=Date.now();
  const [cash,price,snap]=await Promise.all([
    quantity(chainId,'eth_getBalance',[address,'pending']),
    quantity(chainId,'eth_gasPrice',[]),
    Date.now()-currentIntelligence().observedAt<30000&&currentIntelligence().prices.some(x=>x.asset==='ETH-USD'&&!x.stale)?currentIntelligence():collectIntelligence()
  ]);
  const usd=snap.prices.find(x=>x.asset==='ETH-USD'&&!x.stale)?.priceUsdMicros;
  check(usd&&usd>0n&&reserved>=0n,'balance_unavailable');
  const budget=allocateEth({balance:cash>reserved?cash-reserved:0n,gasPrice:price,usdMicros:usd,
    tokens:body.tokens,mode:body.mode,amount:body.amount,chainId});
  const focus=body.focus?addressOf(body.focus):null;
  check(!focus||budget.tokens.includes(focus),'invalid_list');
  const tokens=focus?[focus]:budget.tokens;
  const weth=chainId===1?'0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2':'0x4200000000000000000000000000000000000006';
  const [{rows},pairs,registry]=await Promise.all([watchPools(network,tokens),
    readFeed('https://api.dexscreener.com/token-pairs/v1/'+network+'/'+weth).catch(()=>null),
    tokens.every(t=>findVerifiedAsset(chainId,t))?null:readFeed('https://tokens.uniswap.org',300000).catch(()=>null)]);
  const inverted=pools(quoteSidePrices(pairs,weth,tokens),network);
  const attention=snap.social?evaluateSocialMomentum(snap.social,snap).side==='buy':null;
  const offset=Math.floor(start/30000)*4%tokens.length;
  const observations=await Promise.all(tokens.map(async(token,index)=>{
    const row=inverted.find(x=>x.address===token)??rows.find(x=>x.address===token);
    const reasons=row?row.flags.filter(x=>x!=='volume revival'):['Missing market data'];
    // Signals compare the token to the asset actually funding the trade.
    // Separate the resulting time series from the USD market lens.
    const relative=row?{...row,network:network+'-eth',price:String(Number(row.price)*1e6/Number(usd))}:null;
    const pattern=relative?inspectSeries(observePool(relative,Date.now()),method==='whale'?'swing':method==='social'?'trend':method):'unavailable';
    let swaps=null;
    if(method==='whale'&&row&&(index+tokens.length-offset)%tokens.length<4){
      const net=chainId===1?'eth':'base';
      const url='https://api.geckoterminal.com/api/v2/networks/'+net+'/pools/'+addressOf(row.pair)+'/trades';
      swaps=await readFeed(url).then(x=>swapActivity(x,token,Date.now())).catch(()=>null);
    }
    // Known native assets have pinned identity. Screen other contracts again
    // on request for a specific quote. Discovery alone confers no permission.
    const pinned=findVerifiedAsset(chainId,token);
    const decimals=pinned?.decimals??listedDecimals(registry,chainId,token);
    if(decimals===null)reasons.push('No matching token on the verified list');
    if(focus&&!pinned){
      const screen=await security(network,token).catch(()=>null);
      reasons.push(...(screen?.flags??['Security data unavailable']));
    }
    if(control==='KILLED'||control==='STOPPED')reasons.push('Crypto '+control.toLowerCase());
    const action=reasons.length?'hold':signalFor(method,pattern,!!swaps?.buy,!!swaps?.sell,attention);
    return {token,decimals,symbol:row?.symbol??'Unknown',pattern,action,reasons,swaps,price:row?.price??null};
  }));
  check(Date.now()-start<20000&&Date.now()-snap.observedAt<60000,'balance_unavailable');
  if(focus){
    const last=await basketState(pool,scope);
    check(last.control===control&&last.reserved===reserved,'balance_unavailable');
  }
  return {...budget,observations,attention,address,chainId,reservedWei:String(reserved),observedAt:start};
}
