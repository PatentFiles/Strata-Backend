import {addressOf,check} from './mandate';

export type EthMode='fixed'|'percent';
export type Strategy='swing'|'whale'|'social'|'arbitrage'|'trend'|'grid';
const WEI=10n**18n;

// One total basket, never the full wallet percentage per asset. The gas
// allowance covers an entry and an exit per asset. Quotes still need a
// transaction-specific estimate, including L1 charges on Base.
export function allocateEth(input:{balance:bigint; gasPrice:bigint; usdMicros:bigint;
  amount:string; mode:EthMode; tokens:unknown; chainId:number}){
  const {balance,gasPrice,usdMicros,amount,mode,tokens,chainId}=input;
  check([1,8453].includes(chainId)&&balance>=0n&&gasPrice>0n&&usdMicros>0n,'balance_unavailable');
  check(mode==='fixed'||mode==='percent','invalid_budget');
  check(typeof amount==='string'&&/^(?:0|[1-9]\d{0,8})(?:\.\d{1,2})?$/.test(amount),'invalid_budget');
  const [whole,dec='']=amount.split('.');
  const units=BigInt(whole!+dec.padEnd(2,'0'));
  check(units>0n&&(mode!=='percent'||units<=10000n),'invalid_budget');
  check(Array.isArray(tokens)&&tokens.length>=1&&tokens.length<=100,'invalid_list');
  const ids=tokens.map(addressOf);
  check(new Set(ids).size===ids.length,'invalid_list');
  const n=BigInt(ids.length), reserve=n*(gasPrice*900000n+(chainId===8453?20_000_000_000_000n:0n));
  const free=balance>reserve?balance-reserve:0n;
  const target=mode==='fixed'?units*10_000n*WEI/usdMicros:free*units/10_000n;
  const covered=target>=n&&target<=free;
  const per=covered?target/n:0n;
  return {tokens:ids,availableWei:String(free),balanceWei:String(balance),gasReserveWei:String(reserve),
    budgetWei:String(target),perAssetWei:String(per),assignedWei:String(per*n),covered,
    usdMicros:String(usdMicros)};
}

export function signalFor(method:Strategy,pattern:string,largeBuy:boolean,largeSell:boolean,
    attention:boolean|null){
  const action=pattern==='rebound below average'||pattern==='lower range'||pattern==='upward breakout'
    ?'buy':pattern==='pullback above average'||pattern==='upper range'||pattern==='downward breakout'?'sell':'hold';
  if(method==='arbitrage')return 'quote';
  if(method==='whale')return action==='buy'&&largeBuy&&!largeSell?'buy':action==='sell'&&largeSell&&!largeBuy?'sell':'hold';
  if(method==='social')return attention===true?action:'hold';
  return action;
}

// Restrict attention to large, recent swaps of this exact asset on this pool.
// Raw transfers, a repeated hash or a large swap in another token give no signal.
export function swapActivity(raw:unknown,token:string,now:number){
  const rows=(raw as {data?:unknown})?.data;
  if(!Array.isArray(rows))return null;
  let buy=false,sell=false;
  for(const row of rows){
    const x=row?.attributes;
    if(!x||!/^0x[a-fA-F0-9]{64}$/.test(x.tx_hash)||typeof x.block_timestamp!=='string')continue;
    const at=Date.parse(x.block_timestamp);
    const value=Number(x.volume_in_usd);
    if(!Number.isFinite(at)||at>now||now-at>300000||!Number.isFinite(value)||value<50000)continue;
    if(['buy','sell'].includes(x.kind)&&String(x.to_token_address).toLowerCase()===token)buy=true;
    if(['buy','sell'].includes(x.kind)&&String(x.from_token_address).toLowerCase()===token)sell=true;
  }
  return {buy,sell};
}

export function listedDecimals(input:unknown,chainId:number,token:string){
  const list=(input as {tokens?:unknown})?.tokens;
  if(!Array.isArray(list))return null;
  const matches=list.filter(x=>x?.chainId===chainId&&typeof x.address==='string'&&x.address.toLowerCase()===token);
  if(matches.length!==1||!Number.isInteger(matches[0].decimals)||matches[0].decimals<0||matches[0].decimals>36)return null;
  return Number(matches[0].decimals);
}

// The venue lists most ETH/stablecoin pools with the requested token as
// quote. Invert the market observation only. Never invert a trade quote or
// assume a dollar peg. Calculate USD per token from the two WETH prices.
export function quoteSidePrices(raw:unknown,weth:string,targets:string[]){
  if(!Array.isArray(raw))return [];
  return raw.flatMap(x=>{
    const quote=x?.quoteToken;
    if(x?.dexId!=='uniswap'||!Array.isArray(x.labels)||!x.labels.includes('v3')||
       String(x.baseToken?.address).toLowerCase()!==weth||!targets.includes(String(quote?.address).toLowerCase()))return [];
    const fixed=(v:unknown)=>{
      const parts=typeof v==='string'&&/^(\d{1,20})(?:\.(\d{1,36}))?$/.exec(v);
      return parts?BigInt(parts[1]!+(parts[2]??'').padEnd(36,'0')):0n;
    };
    const usd=fixed(x.priceUsd),native=fixed(x.priceNative);
    if(usd<=0n||native<=0n)return [];
    const p=(usd*10n**24n/native).toString().padStart(25,'0');
    return [{...x,baseToken:quote,quoteToken:x.baseToken,priceUsd:p.slice(0,-24)+'.'+p.slice(-24),priceChange:{}}];
  });
}
