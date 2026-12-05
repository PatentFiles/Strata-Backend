export type BrtiDisplayTick={price:number;time:number};
const object=(x:unknown):x is Record<string,unknown>=>x!==null&&typeof x==='object'&&!Array.isArray(x);
/** A server-attested display snapshot, never a strategy input or settlement verdict. */
export function readBrtiDisplayTick(value:unknown,now:number):BrtiDisplayTick|null{
 if(!object(value)||value.producer!=='KALSHI_AUTHENTICATED_CF_BENCHMARKS'||value.sourceIndex!=='BRTI'||
    value.readOnly!==true||value.tradingAuthority!==false||value.fastState!=='CONFIRMED'||
    value.fastSourceFresh!==true||!object(value.fastIndex)||!Number.isSafeInteger(now))return null;
 const {indexId,source,valueUsd,sourceTimestampMs,receivedAtMs,settlementAuthority,tradingAuthority}=value.fastIndex;
 if(indexId!=='BRTI'||source!=='KALSHI_CF_BENCHMARKS_5HZ'||settlementAuthority!==false||tradingAuthority!==false||
    typeof valueUsd!=='string'||!/^\d{1,10}(\.\d{1,8})?$/.test(valueUsd)||
    typeof sourceTimestampMs!=='number'||typeof receivedAtMs!=='number'||
    !Number.isSafeInteger(sourceTimestampMs)||!Number.isSafeInteger(receivedAtMs)||
    sourceTimestampMs<=0||receivedAtMs<sourceTimestampMs||receivedAtMs>now||now-sourceTimestampMs>3000)return null;
 const price=Number(valueUsd);
 return price>0?{price,time:sourceTimestampMs}:null;
}
