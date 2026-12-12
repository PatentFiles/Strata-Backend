/** Orders-off evidence contract. A capture is data, never execution authority. */
import {createHash} from 'node:crypto';
import {V13_CHAMPION_PARAMETER_HASH} from '@workspace/v13-strategy';

export const SCHEMA_VERSION=1;
export const SOURCE_MAX_AGE_MS=5_000;
export const WINDOW_MS=900_000;
export const VARIANTS=['CHAMPION','RETAIN_ALL','CLEAR_ALL','RETAIN_CONFIRM_ONLY','CLEAR_CONFIRM_ONLY','PERSISTENT_DELAYED'] as const;
export type Variant=typeof VARIANTS[number];
export type FeeMode='REVIEWED'|'DURABLE';
export type Side='yes'|'no';
export type JsonObject=Record<string,unknown>;
export const SHA=/^[a-f0-9]{64}$/;
export const TICKER=/^KXBTC15M-[A-Z0-9-]{1,90}$/;
export function reject(code:string):never {throw new Error(code);}
export function object(value:unknown):JsonObject {
 if(!value||typeof value!=='object'||Array.isArray(value))reject('OBJECT_REQUIRED');
 return value as JsonObject;
}
export function integer(value:unknown,min=0,max=Number.MAX_SAFE_INTEGER):number {
 if(typeof value!=='number'||!Number.isSafeInteger(value)||value<min||value>max)reject('INTEGER_INVALID');
 return value;
}
export function label(value:unknown,pattern=/^[A-Za-z0-9._:-]{1,128}$/):string {
 if(typeof value!=='string'||!pattern.test(value))reject('LABEL_INVALID');return value;
}
export function money(value:unknown):bigint {
 if(typeof value!=='string'||!/^(0|[1-9][0-9]{0,15})$/.test(value))reject('MONEY_INVALID');return BigInt(value);
}
/** Canonical hashing binds nested objects without relying on insertion order. */
export function canonical(value:unknown):string {
 if(value===null||typeof value==='string'||typeof value==='boolean')return JSON.stringify(value);
 if(typeof value==='number'&&Number.isFinite(value))return JSON.stringify(value);
 if(Array.isArray(value))return '['+value.map(canonical).join(',')+']';
 const item=object(value);
 return '{'+Object.keys(item).sort().map(k=>JSON.stringify(k)+':'+canonical(item[k])).join(',')+'}';
}
export const digest=(value:unknown)=>createHash('sha256').update(canonical(value)).digest('hex');

export type Experiment=Readonly<{
 schemaVersion:1;id:string;datasetKind:'EMPIRICAL'|'SYNTHETIC';baseCommit:string;
 championParameterHash:string;registeredAtMs:number;captureStartMs:number;captureEndMs:number;
 holdoutStartMs:number;settlementGraceMs:number;stakeMicros:string;initialCashMicros:string;
 latencyMs:readonly number[];liquidityHaircutPpm:number;primaryVariant:Exclude<Variant,'CHAMPION'>;
 minimumHoldoutMarkets:number;minimumHoldoutDays:number;
}>;
export function parseExperiment(raw:unknown):Experiment {
 const x=object(raw);
 const fields=['schemaVersion','id','datasetKind','baseCommit','championParameterHash','registeredAtMs',
  'captureStartMs','captureEndMs','holdoutStartMs','settlementGraceMs','stakeMicros','initialCashMicros',
  'latencyMs','liquidityHaircutPpm','primaryVariant','minimumHoldoutMarkets','minimumHoldoutDays'];
 if(Object.keys(x).length!==fields.length||fields.some(key=>!Object.hasOwn(x,key)))reject('EXPERIMENT_FIELDS_INVALID');
 if(x.schemaVersion!==1||!['EMPIRICAL','SYNTHETIC'].includes(String(x.datasetKind)))reject('EXPERIMENT_SCHEMA_INVALID');
 const start=integer(x.captureStartMs,1),end=integer(x.captureEndMs,start+1),registered=integer(x.registeredAtMs,1,start-1);
 const holdout=integer(x.holdoutStartMs,start,end-1);
 if(start%WINDOW_MS!==0||holdout%WINDOW_MS!==0||end%WINDOW_MS!==0||end-start>7*86_400_000)reject('EXPERIMENT_WINDOW_INVALID');
 const stake=money(x.stakeMicros),cash=money(x.initialCashMicros);
 if(stake<=0n||stake>5_000_000n||cash<stake||cash>1_000_000_000n)reject('RESEARCH_CASH_LIMIT_INVALID');
 if(x.championParameterHash!==V13_CHAMPION_PARAMETER_HASH)reject('CHAMPION_HASH_MISMATCH');
 const latency=x.latencyMs;
 if(!Array.isArray(latency)||latency.length<1||latency.length>8||new Set(latency).size!==latency.length)reject('LATENCY_SCENARIOS_INVALID');
 const primary=String(x.primaryVariant);
 if(!VARIANTS.slice(1).includes(primary as Exclude<Variant,'CHAMPION'>))reject('PRIMARY_VARIANT_INVALID');
 return Object.freeze({schemaVersion:1,id:label(x.id),datasetKind:x.datasetKind as Experiment['datasetKind'],
  baseCommit:label(x.baseCommit,/^[a-f0-9]{40}$/),championParameterHash:V13_CHAMPION_PARAMETER_HASH,
  registeredAtMs:registered,captureStartMs:start,captureEndMs:end,holdoutStartMs:holdout,
  settlementGraceMs:integer(x.settlementGraceMs,0,3_600_000),stakeMicros:String(stake),initialCashMicros:String(cash),
  latencyMs:Object.freeze(latency.map(v=>integer(v,0,10_000))),liquidityHaircutPpm:integer(x.liquidityHaircutPpm,1,1_000_000),
  primaryVariant:primary as Exclude<Variant,'CHAMPION'>,minimumHoldoutMarkets:integer(x.minimumHoldoutMarkets,1,10_000),
  minimumHoldoutDays:integer(x.minimumHoldoutDays,1,365)});
}

export type EventKind='START'|'MARKET'|'BTC'|'WS'|'FEE'|'GAP'|'END';
export type CaptureEvent=Readonly<{
 schemaVersion:1;seq:number;kind:EventKind;availableAtMs:number;receivedAtMs:number;monotonicNs:string;
 requestStartedAtMs?:number;payload:JsonObject;
}>;
export function parseEvent(raw:unknown):CaptureEvent {
 const x=object(raw),available=integer(x.availableAtMs,1),received=integer(x.receivedAtMs,1,available);
 if(x.schemaVersion!==1||!['START','MARKET','BTC','WS','FEE','GAP','END'].includes(String(x.kind)))reject('CAPTURE_SCHEMA_INVALID');
 const request=x.requestStartedAtMs===undefined?undefined:integer(x.requestStartedAtMs,1,received);
 return Object.freeze({schemaVersion:1,seq:integer(x.seq,1),kind:x.kind as EventKind,availableAtMs:available,
  receivedAtMs:received,monotonicNs:label(x.monotonicNs,/^[0-9]{1,24}$/),
  ...(request===undefined?{}:{requestStartedAtMs:request}),payload:object(x.payload)});
}

export type FeeTerms=Readonly<{
 market:string;mode:FeeMode;receiptId:string;publicationDigest:string;apiEvidenceDigest:string;
 observedAtMs:number;marketVerifiedAtMs:number;validFromMs:number;validUntilMs:number;
 entryRatePpm:number;exitRatePpm:number;entryMultiplierPpm:number;exitMultiplierPpm:number;
 settlementFeeMicrosPerHundredth:string;rounding:'CONSERVATIVE_CENTICONTRACT_CASH';
 provenance:'SUPPLIED_AUTHORITY_EXPORT'|'SYNTHETIC';termsDigest:string;
}>;
export function parseFees(raw:unknown,availableAtMs:number):FeeTerms {
 const x=object(raw),mode=x.mode,provenance=x.provenance;
 if(!['REVIEWED','DURABLE'].includes(String(mode))||
  !['SUPPLIED_AUTHORITY_EXPORT','SYNTHETIC'].includes(String(provenance))||
  x.rounding!=='CONSERVATIVE_CENTICONTRACT_CASH')reject('FEE_MODEL_UNSUPPORTED');
 const observed=integer(x.observedAtMs,1,availableAtMs),verified=integer(x.marketVerifiedAtMs,1,observed);
 const normalized={market:label(x.market,TICKER),mode:mode as FeeMode,receiptId:label(x.receiptId),
  publicationDigest:label(x.publicationDigest,SHA),apiEvidenceDigest:label(x.apiEvidenceDigest,SHA),
  observedAtMs:observed,marketVerifiedAtMs:verified,validFromMs:integer(x.validFromMs,1,observed),
  validUntilMs:integer(x.validUntilMs,observed+1),entryRatePpm:integer(x.entryRatePpm,0,1_000_000),
  exitRatePpm:integer(x.exitRatePpm,0,1_000_000),entryMultiplierPpm:integer(x.entryMultiplierPpm,0,100_000_000),
  exitMultiplierPpm:integer(x.exitMultiplierPpm,0,100_000_000),
  settlementFeeMicrosPerHundredth:String(money(x.settlementFeeMicrosPerHundredth)),
  rounding:'CONSERVATIVE_CENTICONTRACT_CASH' as const,provenance:provenance as FeeTerms['provenance']};
 const hash=digest(normalized);
 if(x.termsDigest!==hash)reject('FEE_DIGEST_MISMATCH');
 return Object.freeze({...normalized,termsDigest:hash});
}
export function feesCurrent(terms:FeeTerms|undefined,now:number):terms is FeeTerms {
 return Boolean(terms&&terms.validFromMs<=now&&now<terms.validUntilMs&&terms.observedAtMs<=now&&
  now-terms.marketVerifiedAtMs<=SOURCE_MAX_AGE_MS);
}
/** All financial accounting is integer micro-dollars. Split into minimum
 * 0.01-contract fills and round cash against the trader on EACH such fill.
 * This intentionally overstates fragmentation costs; it is not a fill claim. */
export function fillCash(terms:FeeTerms,action:'BUY'|'SELL',tick:number,quantityHundredths:number){
 integer(tick,0,10_000);integer(quantityHundredths,1,100_000_000);
 const rate=action==='BUY'?terms.entryRatePpm:terms.exitRatePpm;
 const multiplier=action==='BUY'?terms.entryMultiplierPpm:terms.exitMultiplierPpm;
 const top=BigInt(rate)*BigInt(multiplier)*BigInt(tick)*BigInt(10_000-tick);
 const feeUnit=(top+9_999_999_999_999_999n)/10_000_000_000_000_000n;
 const q=BigInt(quantityHundredths),gross=BigInt(tick)*q,fees=feeUnit*q;
 const raw=action==='BUY'?BigInt(tick)+feeUnit:BigInt(tick)-feeUnit;
 const floor=(n:bigint)=>n>=0n?n/100n*100n:-((-n+99n)/100n)*100n;
 const cashUnit=action==='BUY'?-floor(-raw):floor(raw);
 const cash=cashUnit*q;
 return {grossMicros:gross,feeMicros:fees,cashMicros:cash,
  roundingMicros:action==='BUY'?cash-gross-fees:gross-fees-cash};
}
