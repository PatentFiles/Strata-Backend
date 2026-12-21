import {constants,createCipheriv,createDecipheriv,createHash,createPrivateKey,createPublicKey,generateKeyPairSync,randomBytes,sign} from 'node:crypto';
import {mkdir,open,lstat,rename,unlink,rmdir} from 'node:fs/promises';
import {join} from 'node:path';

const H=/^[a-f0-9]{64}$/;
const KEY=/^[A-Za-z0-9-]{16,128}$/;
const TICKER=/^KXBTC15M-[A-Z0-9]{5,90}-[0-9]{2}$/;
const GET_KEYS='/trade-api/v2/api_keys', WS='/trade-api/ws/v2';
const PROVIDER='api.elections.kalshi.com';
const FIELDS=['ownerId','accountId','sessionDigest','releaseSha','subaccount','exchangeIndex','orderFingerprint','ticker','issuerBinding'];
const pairs=Object.freeze(['market_lifecycle_v2','orderbook_delta']);
const same=(a,b)=>a&&b&&FIELDS.every(k=>a[k]===b[k]);
const refuse=()=>{throw Error('reader_volume_signer_refused')};
const scopeValid=s=>s&&['ownerId','accountId','sessionDigest','releaseSha','orderFingerprint'].every(k=>
 typeof s[k]==='string'&&s[k].length&&s[k].length<=128)&&H.test(s.sessionDigest)&&H.test(s.orderFingerprint)&&
 Number.isSafeInteger(s.subaccount)&&s.subaccount>0&&s.subaccount<=63&&Number.isSafeInteger(s.exchangeIndex)&&s.exchangeIndex>=0&&
 typeof s.ticker==='string'&&TICKER.test(s.ticker)&&typeof s.issuerBinding==='string'&&H.test(s.issuerBinding);
const timeout=async (fn,ms,outer)=>{
 const local=new AbortController(), signal=outer?AbortSignal.any([local.signal,outer]):local.signal;
 let timer;const deadline=new Promise((_,rej)=>{timer=setTimeout(()=>{local.abort();rej(Error('reader_volume_timeout'))},ms)});
 let cancel;
 const cancelled=new Promise((_,rej)=>{cancel=()=>rej(Error('reader_volume_cancelled'));signal.addEventListener('abort',cancel,{once:true});if(signal.aborted)cancel()});
 try{return await Promise.race([Promise.resolve().then(()=>{signal.throwIfAborted();return fn(signal)}),deadline,cancelled])}
 finally{clearTimeout(timer);signal.removeEventListener('abort',cancel)}
};

export async function openVolumeSigner({directory,masterKey,authorize,providerIO,clock=Date.now,timeoutMs=750}={}) {
 if(!directory||!Buffer.isBuffer(masterKey)||masterKey.length!==32||typeof authorize!=='function'||
   typeof providerIO?.keyInventory!=='function'||typeof providerIO?.pairedFeed!=='function'||
   !Number.isSafeInteger(timeoutMs)||timeoutMs<20||timeoutMs>2000)return null;
 const master=Buffer.from(masterKey); // private copy; never surfaced by the adapter
 await mkdir(directory,{mode:0o700,recursive:true});
 const stats=await lstat(directory);
 if(!stats.isDirectory()||stats.uid!==process.getuid()||stats.mode&0o077)return refuse();
 const syncDir=async()=>{const h=await open(directory,'r');try{await h.sync()}finally{await h.close()}};
 const path=handle=>{if(typeof handle!=='string'||!H.test(handle))return refuse();return join(directory,handle+'.sealed')};
 const aad=handle=>Buffer.from('strata-reader-volume:v1:'+handle);
 const decrypt=async handle=>{
   const file=path(handle), h=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW);
   let plain;
   try{
     const st=await h.stat();
     if(!st.isFile()||st.uid!==process.getuid()||st.mode&0o077||st.nlink!==1||st.size>32000)return refuse();
     const bytes=await h.readFile(), r=JSON.parse(bytes.toString());
     if(r.v!==1||typeof r.iv!=='string'||typeof r.tag!=='string'||typeof r.body!=='string')return refuse();
     const iv=Buffer.from(r.iv,'base64'),tag=Buffer.from(r.tag,'base64'),encrypted=Buffer.from(r.body,'base64');
     if(iv.length!==12||tag.length!==16)return refuse();
     const dec=createDecipheriv('aes-256-gcm',master,iv);dec.setAAD(aad(handle));dec.setAuthTag(tag);
     plain=Buffer.concat([dec.update(encrypted),dec.final()]);
     // Length-prefix metadata separately from PKCS8 DER, to avoid retaining an immutable private-key string.
     const len=plain.readUInt32BE(0);if(len===0||len>=plain.length-4)return refuse();
     const meta=JSON.parse(plain.subarray(4,4+len).toString());
     if(meta.handle!==handle||!scopeValid(meta.scope))return refuse();
     const key=createPrivateKey({key:plain.subarray(4+len),format:'der',type:'pkcs8'});
     if(key.asymmetricKeyType!=='rsa'||(key.asymmetricKeyDetails?.modulusLength??0)<2048)return refuse();
     return {meta,key};
   }finally{plain?.fill(0);await h.close()}
 };
 const encrypt=async (handle,meta,key)=>{
   const info=Buffer.from(JSON.stringify(meta)),pkcs8=key.export({format:'der',type:'pkcs8'}),len=Buffer.alloc(4);
   len.writeUInt32BE(info.length);const clear=Buffer.concat([len,info,pkcs8]);pkcs8.fill(0);
   const iv=randomBytes(12),enc=createCipheriv('aes-256-gcm',master,iv);enc.setAAD(aad(handle));
   let body;
   try{body=Buffer.concat([enc.update(clear),enc.final()]);}finally{clear.fill(0)}
   const tmp=path(handle)+'.'+randomBytes(12).toString('hex')+'.tmp';
   const h=await open(tmp,'wx',0o600);
   try{await h.writeFile(JSON.stringify({v:1,iv:iv.toString('base64'),tag:enc.getAuthTag().toString('base64'),body:body.toString('base64')}));await h.sync();}
   finally{await h.close()}
   try{await rename(tmp,path(handle));await syncDir()}finally{await unlink(tmp).catch(()=>{})}
 };
 const guard=async(scope,signal)=>{
   if(!scopeValid(scope)||await timeout(s=>authorize(scope,s),timeoutMs,signal)!==true)return refuse();
 };
 const signHeaders=(key,venueRef,p)=>{
   const timestamp=String(clock());
   if(!/^\d{13}$/.test(timestamp))return refuse();
   return Object.freeze({'KALSHI-ACCESS-KEY':venueRef,'KALSHI-ACCESS-TIMESTAMP':timestamp,
    'KALSHI-ACCESS-SIGNATURE':sign('sha256',Buffer.from(timestamp+'GET'+p),{
      key,padding:constants.RSA_PKCS1_PSS_PADDING,saltLength:32
    }).toString('base64')});
 };
 const publicFrom=key=>createPublicKey(key).export({type:'spki',format:'pem'});
 async function use(scope,handle,venueRef,signal){
   if(typeof venueRef!=='string'||!KEY.test(venueRef))return refuse();
   await guard(scope,signal);
   const {meta,key}=await decrypt(handle);
   if(!same(meta.scope,scope))return refuse();
   const publicFingerprint=createHash('sha256').update(publicFrom(key)).digest('hex');
   if(scope.orderFingerprint===publicFingerprint||publicFingerprint!==meta.publicFingerprint)return refuse();
   return {meta,key};
 }
 async function proof(scope,handle,venueRef,signal){
   const {meta,key}=await use(scope,handle,venueRef,signal);
   const payload=await timeout(s=>providerIO.keyInventory(Object.freeze({origin:'https://'+PROVIDER,
     path:GET_KEYS, method:'GET', headers:signHeaders(key,venueRef,GET_KEYS), signal:s})),timeoutMs,signal);
   const rows=Array.isArray(payload?.api_keys)?payload.api_keys.filter(x=>x?.api_key_id===venueRef):[];
   if(rows.length!==1||rows[0].key_type!=='rsa'||rows[0].subaccount!==scope.subaccount||
     !Array.isArray(rows[0].scopes)||rows[0].scopes.length!==1||rows[0].scopes[0]!=='read')return refuse();
   await guard(scope,signal);return {meta,key};
 }
 return Object.freeze({
   async getOrCreateForReference(handle,scope,signal) {
     await guard(scope,signal);path(handle);
     const lock=join(directory,handle+'.lock');await mkdir(lock,{mode:0o700});
     try {
       try {
         const {meta,key}=await decrypt(handle);
         if(!same(meta.scope,scope))return refuse();
         return {handle,publicKey:publicFrom(key)};
       }catch(e){if(e.code!=='ENOENT')throw e}
       const {privateKey}=generateKeyPairSync('rsa',{modulusLength:2048});
       const publicKey=publicFrom(privateKey);
       const pin=Object.freeze(Object.fromEntries(FIELDS.map(k=>[k,scope[k]])));
       const publicFingerprint=createHash('sha256').update(publicKey).digest('hex');
       if(publicFingerprint===pin.orderFingerprint)return refuse();
       await guard(pin,signal);await encrypt(handle,{handle,scope:pin,publicFingerprint},privateKey);
       return {handle,publicKey};
     }finally{await rmdir(lock)}
   },
   async retireUnusedHandle(handle,scope,signal){
     await guard(scope,signal);path(handle);
     const lock=join(directory,handle+'.lock');await mkdir(lock,{mode:0o700});
     try {
       const {meta}=await decrypt(handle);
       if(!same(meta.scope,scope))return refuse();
       await unlink(path(handle));await syncDir();
       return true;
     }catch(e){if(e.code==='ENOENT')return true;throw e}
     finally{await rmdir(lock)}
   },
   async verifyReaderMetadata(scope,handle,venueRef,signal){
     const {meta}=await proof(scope,handle,venueRef,signal);
     return Object.freeze({scope:'read',keyType:'rsa',subaccount:scope.subaccount,publicFingerprint:meta.publicFingerprint});
   },
   async openExactPair(scope,handle,venueRef,ticker,signal,expectedFingerprint){
     if(ticker!==scope.ticker||typeof ticker!=='string'||!TICKER.test(ticker))return refuse();
     const {key,meta}=await proof(scope,handle,venueRef,signal);
     if(expectedFingerprint!==undefined&&meta.publicFingerprint!==expectedFingerprint)return refuse();
     let used=false;
     // Only a single status GET for this credential's exact ticker. No arbitrary
     // path, method, second market, or ability to repeat after the pair closes.
     let result;
     try {result=await timeout(s=>providerIO.pairedFeed(Object.freeze({origin:'wss://'+PROVIDER,path:WS,method:'GET',
       headers:signHeaders(key,venueRef,WS),ticker,exchangeIndex:scope.exchangeIndex,channels:pairs,signal:s,
       signExactStatus:async()=>{
         if(used||s.aborted)return refuse();
         used=true;
         await guard(scope,s);
         s.throwIfAborted();
         return signHeaders(key,venueRef,'/trade-api/v2/markets/'+ticker);
       }})),timeoutMs,signal);}finally{used=true;}
     await guard(scope,signal);
     // Only readiness metadata is exposed; no provider raw frame, key ID or header.
     return Object.freeze({paired:result?.exactTicker===ticker&&result?.bothAcks===true,
       observationsVerified:result?.observationQualified===true});
   }
 });
}
