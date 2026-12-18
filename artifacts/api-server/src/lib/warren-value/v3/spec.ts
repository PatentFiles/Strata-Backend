import {IMPLEMENTATION_SHA256} from './implementation';
import {createHash} from 'node:crypto';
/** Independent economic strategy. No C52 constants, crossing evaluator, 52/53
 * ceiling, velocity-stop or production authority is imported or inherited.
 * These starting assumptions are versioned, not claims of optimal parameters. */
export const WARREN_VALUE_V3=Object.freeze({
 id:'warren-independent-value-v3',version:'1.0.0',schema:'WARREN_VALUE_V3' as const,
 marketSeries:'KXBTC15M',durationMs:900000,settlementWindowMs:60000,
 decisionCadenceMs:1000,referenceMaxAgeMs:3000,bookMaxAgeMs:1000,feeMaxAgeMs:5000,
 minimumRemainingMs:10000,minimumVolatilitySamples:40,volatilityWindowMs:120000,
 volatilityFloorUsdPerSqrtSecond:0.5,
 minimumNetEdgeMicros:30000,probabilityHaircutMicros:20000,
 exitAdvantageMicros:20000,slippageAllowanceMicros:5000,
 initialMaxEntryContracts:1,bankrollFractionPpm:10000,aggregateLossFractionPpm:50000,
 maximumDrawdownPpm:100000,minimumReentryDelayMs:5000,maximumConcurrentOrders:1,
 passiveQuoteLifetimeMs:3000,passiveCancelBeforeCloseMs:10000,
 observedMarkoutHorizonsMs:Object.freeze([1000,5000,30000]),
 qualification:Object.freeze({trainingMarkets:400,validationMarkets:200,testMarkets:200,
  trainingDays:14,validationDays:7,testDays:7,selectedMarkets:100,minimumCellSamples:30,
  maximumCalibrationError:0.05,minimumMarketBrierImprovement:0.001,
  minimumSelectedEdgeMicros:10000,maximumAgeMs:7*86400000}),
});
export function canonical(value:unknown):string{
 if(value===null)return 'null';
 if(typeof value==='number'){if(!Number.isFinite(value))throw Error('wv3_nonfinite_json');return JSON.stringify(value);}
 if(typeof value==='string'||typeof value==='boolean')return JSON.stringify(value);
 if(Array.isArray(value))return '['+value.map(canonical).join(',')+']';
 if(typeof value!=='object'||value instanceof Date||value instanceof Map||value instanceof Set)throw Error('wv3_noncanonical_json');
 if(Object.getPrototypeOf(value)!==Object.prototype&&Object.getPrototypeOf(value)!==null)throw Error('wv3_nonplain_json');
 const v=value as Record<string,unknown>;return '{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}';
}
export const digest=(v:unknown)=>createHash('sha256').update(canonical(v)).digest('hex');
export const WARREN_VALUE_SPEC_HASH=digest({spec:WARREN_VALUE_V3,implementationSha256:IMPLEMENTATION_SHA256});
export const NO_AUTHORITY=Object.freeze({ordersSubmitted:0,financialWrites:0,workerStarted:false,executionAuthority:'NONE' as const,profitabilityEstablished:false});
export function requireThat(v:unknown,reason:string):asserts v{if(!v)throw Error('wv3_'+reason);}
export const hash=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
export const ticker=(v:unknown):v is string=>typeof v==='string'&&/^KXBTC15M-[A-Za-z0-9-]{1,80}$/.test(v);
export const int=(v:unknown,min=0,max=Number.MAX_SAFE_INTEGER):v is number=>Number.isSafeInteger(v)&&Number(v)>=min&&Number(v)<=max;
export const record=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.getPrototypeOf(v)===Object.prototype;
export const dollars=(v:unknown):bigint=>{requireThat(typeof v==='string'&&/^(0|[1-9][0-9]{0,15})$/.test(v),'unsigned_microdollars_invalid');return BigInt(v);};
export const signedDollars=(v:unknown):bigint=>{requireThat(typeof v==='string'&&/^(0|-?[1-9][0-9]{0,15})$/.test(v),'signed_microdollars_invalid');return BigInt(v);};
export const ceilDiv=(n:bigint,d:bigint)=>{requireThat(n>=0n&&d>0n,'division_domain');return (n+d-1n)/d;};
export const minMoney=(...values:bigint[])=>values.reduce((a,b)=>a<b?a:b);
export const maxMoney=(...values:bigint[])=>values.reduce((a,b)=>a>b?a:b);
export const fresh=(at:number,now:number,age:number)=>int(at,1)&&int(now,1)&&at<=now&&now-at<=age;
