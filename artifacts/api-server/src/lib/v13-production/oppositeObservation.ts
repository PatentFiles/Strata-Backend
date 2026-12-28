// Passive research. The signal keeps its observed direction. The comparison
// is a separate purchase candidate, never a change to an authorized request.
import {createHash} from 'node:crypto';

export type ObservationScope = Readonly<{
 ownerId:string; accountId:string; releaseSha:string; policyHash:string;
 evaluationId:string; intentId:string;
}>;
export type ObservationFrame = Readonly<{
 status:'OBSERVED';origin:'FINAL_MARKET_READ';start:number;returned:number;
 yesAsk:number;noAsk:number;yesBids:[number,number][];noBids:[number,number][];
 yesLevels:number;noLevels:number;truncated:boolean;
}>;
const id=(v:unknown)=>typeof v==='string'&&/^[A-Za-z0-9:_-]{1,128}$/.test(v)&&v!=='redacted';

// Canonical join checksum over the private source/intent tuple, local decision
// and complete retained ladders. JSONB can change key order. This detects mixing
// of records. A checksum alone does not authenticate a caller or authorize a buy.
export function observationJoin(s:ObservationScope){
 if(![s.ownerId,s.accountId,s.evaluationId,s.intentId].every(id)||
    !/^[a-f0-9]{40}$/.test(s.releaseSha)||!/^[a-f0-9]{64}$/.test(s.policyHash))return null;
 return createHash('sha256').update(JSON.stringify(['CHAMPION_JOIN_V1',s.ownerId,s.accountId,
  s.releaseSha,s.policyHash,s.evaluationId,s.intentId])).digest('hex');
}

export function observeOpposite(join:string|null,ticker:string,evaluatedMs:number,
 original:'YES'|'NO',admissionMs:number,limitTicks:number,f:ObservationFrame){
 if(!join||!/^[a-f0-9]{64}$/.test(join)||
    !['YES','NO'].includes(original)||!Number.isSafeInteger(limitTicks)||limitTicks<1||limitTicks>=10000||
    ![evaluatedMs,f.start,f.returned,admissionMs].every(t=>Number.isSafeInteger(t)&&t>0)||
    f.status!=='OBSERVED'||f.origin!=='FINAL_MARKET_READ'||evaluatedMs>f.start||
    f.start>f.returned||f.returned>admissionMs||admissionMs-evaluatedMs>3000||
    admissionMs-f.start>5000) return null;
 const originalAsk=original==='YES'?f.yesAsk:f.noAsk;
 if(!Number.isSafeInteger(originalAsk)||originalAsk<1||originalAsk>limitTicks)return null;
 const side=original==='YES'?'NO':'YES';
 const checksum=createHash('sha256').update(JSON.stringify([
  'CHAMPION_OPPOSITE_OBSERVATION_V1',join,ticker,evaluatedMs,original,side,admissionMs,limitTicks,
  f.start,f.returned,f.yesAsk,f.noAsk,f.yesLevels,f.noLevels,f.truncated,f.yesBids,f.noBids
 ])).digest('hex');
 return {kind:'PAPER_OBSERVATION_V1',side,admissionMs,limitTicks,originalAsk,checksum,
  executionAuthority:'NONE'} as const;
}
