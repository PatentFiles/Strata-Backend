// Private Strata custody port. The composition must inject a dedicated authority;
// this module never reads env, app/session creds, TradingApp credentials or Vault.
import {constants,createHash,createPublicKey,KeyObject,sign} from 'node:crypto';
const ORIGIN='https://external-api.kalshi.com', PATH='/trade-api/v2/api_keys';
const HEX=/^[a-f0-9]{64}$/;
const VKEY=/^[A-Za-z0-9-]{16,128}$/;
const SHAPE=['requestReference','publicKey','scopes','subaccount'];
const deny=()=>{throw Error('kalshi_read_enrollment_refused')};
const exactRead=sc=>Array.isArray(sc)&&sc.length===1&&sc[0]==='read';
const bounded=async(work,ms,signal)=>{
 const timer=new AbortController();
 const session=signal?AbortSignal.any([timer.signal,signal]):timer.signal;
 let id,abort;
 try{
   const expiry=new Promise((_,reject)=>{
     abort=()=>reject(Error('kalshi_read_enrollment_outcome_unknown'));
     session.addEventListener('abort',abort,{once:true});
     id=setTimeout(()=>timer.abort(),ms);
     if(session.aborted)abort();
   });
   return await Promise.race([Promise.resolve().then(()=>{session.throwIfAborted();return work(session)}),expiry]);
 }finally{clearTimeout(id);session.removeEventListener('abort',abort)}
};
async function smallJson(res,signal) {
 if(!res||res.status!==201||res.redirected||res.url!==ORIGIN+PATH)throw Error('kalshi_read_enrollment_outcome_unknown');
 const length=res.headers.get('content-length'); if(length!==null&&(!/^\d+$/.test(length)||Number(length)>4096))throw Error('kalshi_read_enrollment_outcome_unknown');
 const reader=res.body?.getReader();if(!reader)throw Error('kalshi_read_enrollment_outcome_unknown');
 let n=0;const chunks=[];
 try{
   for(;;){signal.throwIfAborted();const r=await reader.read();if(r.done)break;
     n+=r.value.length;if(n>4096)throw Error('kalshi_read_enrollment_outcome_unknown');chunks.push(r.value);}
   const json=JSON.parse(Buffer.concat(chunks).toString());
   if(!VKEY.test(json?.api_key_id??'')||Object.hasOwn(json,'private_key')||Object.hasOwn(json,'private_key_pem'))
     throw Error('kalshi_read_enrollment_outcome_unknown');
   return json.api_key_id;
 }finally{void reader.cancel().catch(()=>{})}
}
export function createPurposeLockedEnrollment({purposeCredential,resolveExactOwnerGrant,claimOnePost,transport=fetch,clock=Date.now,timeoutMs=1200}={}) {
 if(!purposeCredential||purposeCredential.role!=='dedicated_provider_provisioning'||
    typeof purposeCredential.id!=='string'||!VKEY.test(purposeCredential.id)||
    typeof purposeCredential.binding!=='string'||!HEX.test(purposeCredential.binding)||
    !(purposeCredential.key instanceof KeyObject)||purposeCredential.key.type!=='private'||
    purposeCredential.key.asymmetricKeyType!=='rsa'||(purposeCredential.key.asymmetricKeyDetails?.modulusLength??0)<2048||
    typeof resolveExactOwnerGrant!=='function'||typeof claimOnePost!=='function'||
    typeof transport!=='function'||!Number.isSafeInteger(timeoutMs)||timeoutMs<20||timeoutMs>5000)return null;
 const credential=Object.freeze({...purposeCredential});
 return async (intent,signal)=>{
   if(!intent||typeof intent!=='object'||Object.keys(intent).length!==SHAPE.length||
      !SHAPE.every(k=>Object.hasOwn(intent,k))||typeof intent.requestReference!=='string'||!HEX.test(intent.requestReference)||
      !Number.isSafeInteger(intent.subaccount)||intent.subaccount<1||intent.subaccount>63||
      typeof intent.publicKey!=='string'||intent.publicKey.length>4096||
      !intent.publicKey.startsWith('-----BEGIN PUBLIC KEY-----')||!exactRead(intent.scopes))return deny();
   const publicKey=createPublicKey(intent.publicKey);
   if(publicKey.asymmetricKeyType!=='rsa'||(publicKey.asymmetricKeyDetails?.modulusLength??0)<2048)return deny();
   const pem=publicKey.export({format:'pem',type:'spki'});
   if(intent.publicKey!==pem)return deny();
   const fingerprint=createHash('sha256').update(pem).digest('hex');
   const pin=Object.freeze({requestReference:intent.requestReference,fingerprint,subaccount:intent.subaccount,
     method:'POST',path:PATH,scope:'read',issuerBinding:credential.binding});
   const approved=await bounded(s=>resolveExactOwnerGrant(pin,s),timeoutMs,signal);
   // The trusted lookup must reconstruct exact owner/account scope, verified issuer,
   // AAL2 session/release and binding from its own custody; no request-field trust.
   if(approved?.purpose!=='KALSHI_READ_ONLY_PUBLIC_KEY_REGISTRATION'||approved.ordersDisabled!==true||
      !approved.ownerId||!approved.accountId||typeof approved.sessionDigest!=='string'||!HEX.test(approved.sessionDigest)||
      typeof approved.releaseSha!=='string'||!(/^[a-f0-9]{40}$/.test(approved.releaseSha))||
      !Number.isSafeInteger(approved.approvalUntil)||approved.approvalUntil<=clock()||
      Object.keys(pin).some(k=>approved[k]!==pin[k]))return deny();
   // Durable compare-and-set is the only permission to POST; mark outcome unknown
   // before invoking the transport; never release or retry on any failure.
   if(await bounded(s=>claimOnePost(Object.freeze({...approved}),s),timeoutMs,signal)!==true||
      clock()>=approved.approvalUntil||signal?.aborted)return deny();
   const timestamp=String(clock());
   const signature=sign('sha256',Buffer.from(timestamp+'POST'+PATH),{
     key:credential.key,padding:constants.RSA_PKCS1_PSS_PADDING,saltLength:32,
   }).toString('base64');
   const body=JSON.stringify({name:'strata-reader-'+intent.requestReference.slice(0,24),public_key:pem,subaccount:intent.subaccount,scopes:['read']});
   try{
     const id=await bounded(async(s)=>{
       const response=await transport(ORIGIN+PATH,{method:'POST',redirect:'error',cache:'no-store',signal:s,body,
         headers:{Accept:'application/json','Content-Type':'application/json','KALSHI-ACCESS-KEY':credential.id,
           'KALSHI-ACCESS-TIMESTAMP':timestamp,'KALSHI-ACCESS-SIGNATURE':signature}});
       return smallJson(response,s);
     },timeoutMs,signal);
     if(id===credential.id)throw Error('kalshi_read_enrollment_outcome_unknown');
     // Opaque venue key reference stays inside custody broker, not HTTP response.
     return Object.freeze({venueKeyRef:id});
   }catch{
     throw Error('kalshi_read_enrollment_outcome_unknown');
   }
 };
}
