// Browser only. This page has an independent MFA login. The web server only
// transports opaque JOSE messages to one isolated service. No cookies, URL
// state, imported Wallets session, bearer header or shared persistent keys.
import {CompactEncrypt,compactDecrypt,importJWK,base64url} from 'jose';

const origin='https://strata-backend-production-e38b.up.railway.app';
const issuer='https://wqsmfbzfbiilhtzpqbrb.supabase.co/auth/v1';
const operations=new Set(['held-stake/current','held-stake/preview','held-stake/confirm','preview','confirm','revoke']);
const codec=new TextEncoder(),utf8=new TextDecoder('utf-8',{fatal:true});
function requireTrue(value:unknown):asserts value {
 if(value!==true)throw Error('owner_channel_unavailable');
}
function checkPage(){
 requireTrue(isSecureContext&&location.origin===origin&&location.pathname==='/c52/'&&
  location.search===''&&location.hash===''&&window.top===window.self);
}
const options={credentials:'omit',mode:'same-origin',cache:'no-store',referrerPolicy:'no-referrer',redirect:'error'} as const;
export async function ownerChannel(){
 checkPage();
 const cfg=await fetch('/c52/config',{...options,signal:AbortSignal.timeout(8000)});
 requireTrue(cfg.status===200&&cfg.headers.get('content-type')?.split(';')[0]==='application/json');
 const {revision,auth,key,publicKey}=await cfg.json();
 requireTrue(auth===issuer&&typeof revision==='string'&&/^[0-9a-f]{40}$/.test(revision)&&
  typeof key==='string'&&/^sb_publishable_[A-Za-z0-9_-]{16,160}$/.test(key)&&
  publicKey?.kty==='RSA'&&publicKey.e==='AQAB'&&typeof publicKey.n==='string'&&
  /^[A-Za-z0-9_-]{512}$/.test(publicKey.n)&&Object.keys(publicKey).every(k=>['kty','e','n','alg'].includes(k))&&
  (publicKey.alg===undefined||publicKey.alg==='RSA-OAEP-256'));
 const recipient=await importJWK(publicKey,'RSA-OAEP-256');
 const request=async(path:string,token:string,body:unknown)=>{
  checkPage();
  if(path==='channel/check'){
   requireTrue(token===''&&!!body&&typeof body==='object'&&Object.getPrototypeOf(body)===Object.prototype&&
    Reflect.ownKeys(body).length===0);
  }else{
   requireTrue(operations.has(path)&&typeof token==='string'&&token.length>0&&token.length<=6144);
  }
  const nonce=crypto.randomUUID(),secret=crypto.getRandomValues(new Uint8Array(32));
  try{
   const payload=codec.encode(JSON.stringify({revision,nonce,issuedAt:Date.now(),path,token,body,replyKey:base64url.encode(secret)}));
   const compact=await new CompactEncrypt(payload).setProtectedHeader({alg:'RSA-OAEP-256',enc:'A256GCM'}).encrypt(recipient);
   requireTrue(compact.length<=16384);
   // Fetch can serialize Origin as null for same-origin POST with no-referrer.
   // Disclose only this site's origin. No referrer path, credentials or redirects.
   const response=await fetch('/c52/action',{...options,method:'POST',referrerPolicy:'origin',headers:{'Content-Type':'application/jose'},
    signal:AbortSignal.timeout(32000),body:compact});
   requireTrue(response.status===200&&response.headers.get('content-type')?.split(';')[0]==='application/jose');
   const result=await response.text();
   requireTrue(result.length>0&&result.length<=65536);
   const {plaintext,protectedHeader:h}=await compactDecrypt(result,secret,
    {keyManagementAlgorithms:['dir'],contentEncryptionAlgorithms:['A256GCM']});
   requireTrue(Object.keys(h).sort().join(',')==='alg,enc'&&h.alg==='dir'&&h.enc==='A256GCM');
   const reply=JSON.parse(utf8.decode(plaintext));
   requireTrue(reply?.revision===revision&&reply.nonce===nonce&&Number.isInteger(reply.status)&&
    reply.status>=200&&reply.status<=599&&!!reply.data&&typeof reply.data==='object'&&!Array.isArray(reply.data));
   return {status:reply.status as number,data:reply.data};
  }finally{secret.fill(0)}
 };
 // A readable public configuration alone does not prove POST connectivity.
 const {status,data}=await request('channel/check','',{});
 requireTrue(status===200&&data.ok===true&&data.executionAuthority==='NONE'&&
  data.tradingAuthorized===false&&data.releaseAuthorized===false);
 return Object.freeze({auth:issuer,key,revision,request});
}
