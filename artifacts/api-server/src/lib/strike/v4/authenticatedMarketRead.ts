import {constants,createPrivateKey,createSign} from 'node:crypto';
import {dedicatedSignerFingerprint} from '../../strata/commissioning';
import {reserveMemberRead,dispatchMemberRead,type MemberBudgetQuery} from '../../strata/kalshiMemberReadBudget';
import {createReadOnlyRateLimit,emitReadRateLimitDiagnostic,publicKalshiEndpoint} from '../../readOnlyRateLimit';
import {annotateFeeFailure} from '../../strata/feeFailureDiagnostics';

const ORIGIN='https://external-api-read.kalshi.com';
const PREFIX='/trade-api/v2';
const MAX_BYTES=1_048_576;
const gates=new WeakMap<typeof fetch,ReturnType<typeof createReadOnlyRateLimit>>();
export class StrikeMarketReadError extends Error {
 constructor(readonly status:number|null,readonly code:string){super(code);this.name='StrikeMarketReadError';}
}
export type StrikeMarketJsonReader=(path:string,signal?:AbortSignal)=>Promise<Record<string,unknown>>;

/** Only fixed BTC15M public-data GETs can use this owner-bound transport.
 * Sign once after the durable quota admission; never send credentials to a
 * redirect, switch hosts/keys after a refusal, cache a quote, or grant orders.
 * The same credential's cooldown survives newly opened exchange instances.
 */
export function createStrikeMarketJsonReader(input:{
 ownerId:string;credentials:{keyId:string;privateKey:string};fingerprint:string;
 fetchImpl?:typeof fetch;query?:MemberBudgetQuery;
}):StrikeMarketJsonReader {
 const fetchImpl=input.fetchImpl??fetch;
 if(!/^[a-f0-9-]{36}$/i.test(input.ownerId)||
   dedicatedSignerFingerprint(input.credentials.keyId,input.credentials.privateKey)!==input.fingerprint)
  throw Error('strike_market_reader_identity_unverified');
 let gate=gates.get(fetchImpl);if(!gate){gate=createReadOnlyRateLimit();gates.set(fetchImpl,gate);}
 return async(path,external)=>{
  const endpoint=publicKalshiEndpoint(path);
  const signal=external?AbortSignal.any([external,AbortSignal.timeout(8_000)]):AbortSignal.timeout(8_000);
  signal.throwIfAborted();
  const attempt=gate!.begin(input.fingerprint,endpoint);
  if(attempt.blocked){emitReadRateLimitDiagnostic(attempt.blocked);throw new StrikeMarketReadError(429,'signed_market_read_cooldown');}
  const split=path.indexOf('?'),pathname=split<0?path:path.slice(0,split),query=split<0?'':path.slice(split);
  const fullPath=PREFIX+pathname,url=ORIGIN+PREFIX+path;
  let response:Response|undefined;
  try{
   const ticket=await reserveMemberRead(fullPath,input.fingerprint,input.query,signal,{host:ORIGIN,query,ownerId:input.ownerId});
   signal.throwIfAborted();
   // Recheck after an awaited quota admission: another read may have returned 429.
   if(gate!.begin(input.fingerprint,endpoint).blocked)throw new StrikeMarketReadError(429,'signed_market_read_cooldown');
   const timestamp=String(Date.now()),signer=createSign('sha256');
   signer.update(timestamp+'GET'+fullPath);signer.end();
   const signature=signer.sign({key:createPrivateKey(input.credentials.privateKey),padding:constants.RSA_PKCS1_PSS_PADDING,saltLength:32}).toString('base64');
   response=await dispatchMemberRead(ticket,()=>fetchImpl(url,{method:'GET',redirect:'error',cache:'no-store',signal,
    headers:{Accept:'application/json','KALSHI-ACCESS-KEY':input.credentials.keyId,
     'KALSHI-ACCESS-TIMESTAMP':timestamp,'KALSHI-ACCESS-SIGNATURE':signature}}));
   if(response.status===429)emitReadRateLimitDiagnostic(attempt.limited!(response.headers.get('retry-after')));
   if(response.status!==200)throw new StrikeMarketReadError(response.status,'signed_market_http_rejected');
   if((response.url&&response.url!==url)||response.headers.get('content-type')?.split(';')[0]?.trim()!=='application/json')
    throw new StrikeMarketReadError(null,'signed_market_response_invalid');
   const size=Number(response.headers.get('content-length')??'0');
   if(!Number.isSafeInteger(size)||size<0||size>MAX_BYTES)throw new StrikeMarketReadError(null,'signed_market_response_invalid');
   const bytes=new Uint8Array(await response.arrayBuffer());signal.throwIfAborted();
   if(bytes.length<2||bytes.length>MAX_BYTES)throw new StrikeMarketReadError(null,'signed_market_response_invalid');
   const body:unknown=JSON.parse(new TextDecoder().decode(bytes));
   if(!body||typeof body!=='object'||Array.isArray(body))throw new StrikeMarketReadError(null,'signed_market_response_invalid');
   attempt.success!();return body as Record<string,unknown>;
  }catch(error){
   try{void response?.body?.cancel().catch(()=>{});}catch{/* closed body */}
   const safe=error instanceof StrikeMarketReadError?error:new StrikeMarketReadError(null,signal.aborted?'signed_market_read_timeout':'signed_market_read_unavailable');
   throw annotateFeeFailure(safe,{phase:'provider_transport',reason:signal.aborted?'provider_read_timeout':safe.status?'provider_http_rejected':'provider_request_failed',path,httpStatus:safe.status??undefined});
  }
 };
}
