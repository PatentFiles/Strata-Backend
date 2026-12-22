// Single private broker instance per credential-store volume. Review candidate,
// not mounted in the web app. No API caller receives a Sign method or key bytes.
import {createHmac,timingSafeEqual,randomUUID,createHash,createPublicKey} from 'node:crypto';
import {mkdir,readFile,open,rename,rmdir,lstat,unlink} from 'node:fs/promises';
import {join} from 'node:path';

const HEX=/^[a-f0-9]{64}$/;
const SAFE=/^[A-Za-z0-9_-]{1,128}$/;
const armPins=['ownerId','accountId','sessionDigest','releaseSha','subaccount','exchangeIndex','orderFingerprint','ticker','issuerBinding'];
const same=(a,b)=>a&&b&&armPins.every(k=>a[k]===b[k]);
const digest=(x)=>createHash('sha256').update(x).digest('hex');
const deny=()=>{throw Error('reader_broker_refused')};
const timeout=async(work,ms)=>{
  const ctl=new AbortController();let timer;
  try{return await Promise.race([Promise.resolve().then(()=>work(ctl.signal)),
    new Promise((_,reject)=>{timer=setTimeout(()=>{ctl.abort();reject(Error('reader_broker_timeout'))},ms)})]);}
  finally{clearTimeout(timer)}
};
const validScope=(s)=>s&&[s.ownerId,s.accountId].every(v=>typeof v==='string'&&SAFE.test(v))&&
 [s.sessionDigest,s.orderFingerprint].every(v=>typeof v==='string'&&HEX.test(v))&&
 typeof s.releaseSha==='string'&&/^[a-f0-9]{40}$/.test(s.releaseSha)&&
 Number.isSafeInteger(s.subaccount)&&s.subaccount>0&&s.subaccount<=63&&
 Number.isSafeInteger(s.exchangeIndex)&&s.exchangeIndex>=0&&typeof s.issuerBinding==='string'&&HEX.test(s.issuerBinding)&&
 typeof s.ticker==='string'&&/^KXBTC15M-[A-Z0-9]{5,90}-[0-9]{2}$/.test(s.ticker);

export async function openReaderBroker({directory,integrityKey,active,keys,enrollment,clock=Date.now,timeoutMs=500}={}) {
 if(!directory||!integrityKey||!Buffer.isBuffer(integrityKey)||integrityKey.length!==32||
   typeof active!=='function'||!keys||!enrollment||!Number.isSafeInteger(timeoutMs)||timeoutMs<5||timeoutMs>2000)return null;
 await mkdir(directory,{recursive:true,mode:0o700});
 const stat=await lstat(directory);
 if(!stat.isDirectory()||stat.mode&0o077||stat.uid!==process.getuid())return deny();
 const mac=(body)=>createHmac('sha256',integrityKey).update(body).digest('hex');
 const fsyncDirectory=async()=>{const h=await open(directory,'r');try{await h.sync()}finally{await h.close()}};
 const save=async(id,value)=>{
   const body=JSON.stringify(value),tmp=join(directory,id+'.'+randomUUID()+'.tmp');
   const handle=await open(tmp,'wx',0o600);
   try{await handle.writeFile(JSON.stringify({body,tag:mac(body)}));await handle.sync()}
   finally{await handle.close()}
   try{await rename(tmp,join(directory,id+'.json'));await fsyncDirectory()}catch(e){await unlink(tmp).catch(()=>{});throw e}
 };
 const load=async id=>{
   if(typeof id!=='string'||!SAFE.test(id))return deny();
   const file=join(directory,id+'.json'), fileStat=await lstat(file);
   if(!fileStat.isFile()||fileStat.nlink!==1||fileStat.uid!==process.getuid()||
     fileStat.mode&0o077||fileStat.size>32768)return deny();
   const record=JSON.parse(await readFile(file,'utf8'));
   if(typeof record.body!=='string'||typeof record.tag!=='string'||!HEX.test(record.tag)||
     !timingSafeEqual(Buffer.from(record.tag,'hex'),Buffer.from(mac(record.body),'hex')))return deny();
   const r=JSON.parse(record.body);if(r.id!==id||r.version!==1)return deny();return r;
 };
 const serialized=async(id,work)=>{
   if(!SAFE.test(id))return deny();
   const lock=join(directory,id+'.lock');await mkdir(lock,{mode:0o700});
   try{return await work()}finally{await rmdir(lock)};
 };
 const check=(r,s)=>validScope(s)&&same(r.scope,s)&&active(r.scope)===true;
 const checkFresh=(r,s)=>check(r,s)&&clock()<r.expiresAt;
 const readStatus=r=>Object.freeze({status:r.state,publicFingerprint:r.fingerprint});
 return Object.freeze({
   async stage(scope) {
     if(!validScope(scope)||active(scope)!==true)return deny();
     const stable=Object.freeze(Object.fromEntries(armPins.map(k=>[k,scope[k]])));
     // Keep unknown enrollment sticky across owner auth/release/credential changes.
     const id=digest(JSON.stringify([stable.ownerId,stable.accountId]));
     return serialized(id,async()=>{
       try {const old=await load(id);if(!check(old,stable))return deny();return {id,...readStatus(old)}}catch(e){if(e.code!=='ENOENT')throw e}
       const key=await timeout(signal=>keys.getOrCreateForReference(id,stable,signal),timeoutMs);
       if(!check({scope:stable},stable)||!key||typeof key.handle!=='string'||!SAFE.test(key.handle))return deny();
       // Export only RSA public half for registration. Persistent key bytes belong to KMS/HSM.
       const publicKey=createPublicKey(key.publicKey);
       if(publicKey.asymmetricKeyType!=='rsa'||(publicKey.asymmetricKeyDetails?.modulusLength??0)<2048)return deny();
       const pem=publicKey.export({type:'spki',format:'pem'});
       const fingerprint=digest(pem);
       if(fingerprint===stable.orderFingerprint)return deny();
       const record={version:1,id,scope:stable,keyHandle:key.handle,publicKey:pem,fingerprint,
         state:'STAGED',expiresAt:clock()+120000};
       await save(id,record);return {id,...readStatus(record)};
     });
   },
   async beginExplicitEnrollment(id,scope,approval) {
     return serialized(id,async()=>{
       const r=await load(id);
       if(r.state!=='STAGED'||!checkFresh(r,scope))return deny();
       if(!await timeout(signal=>enrollment.checkExactOwnerIntent(approval,{scope:r.scope,id,fingerprint:r.fingerprint},signal),timeoutMs)||
          !checkFresh(r,scope))return deny();
       // Persist MAY_HAVE_CREATED *before* POST. A crash/timeout/exception must never retry this stage.
       r.state='OUTCOME_UNKNOWN';await save(id,r);
       try {
         const received=await timeout(signal=>enrollment.createExactReadKey(Object.freeze({
           requestReference:id,publicKey:r.publicKey,scopes:Object.freeze(['read']),subaccount:r.scope.subaccount,
         }),signal),timeoutMs);
         // Provider success never activates the key; verify association + scope through an independent read.
         if(typeof received?.venueKeyRef==='string'&&SAFE.test(received.venueKeyRef)&&checkFresh(r,scope)){
           r.hint=received.venueKeyRef;await save(id,r);
         }
       }catch{/* unknown until independently proven; never retry */}
       return readStatus(r);
     });
   },
   async reconcileReadOnly(id,grant,externalSignal) {
     const {scope,revision,publicFingerprint}=grant;
     return serialized(id,async()=>{
       const r=await load(id);
       if(r.state!=='OUTCOME_UNKNOWN'||!checkFresh(r,scope)||externalSignal.aborted||
          grant.reference!==id||publicFingerprint!==r.fingerprint||typeof revision!=='string'||!HEX.test(revision)||
          !await grant.current()||externalSignal.aborted||!checkFresh(r,scope))return deny();
       const evidence=await timeout(signal=>enrollment.readIndependentEnrollment(Object.freeze({
         scope:Object.freeze({...r.scope}),publicFingerprint:r.fingerprint,requestReference:id,
         venueKeyRefHint:r.hint??null,keyHandle:r.keyHandle,
       }),AbortSignal.any([signal,externalSignal])),timeoutMs);
       // Hint/name is NOT proof. Require a retained, trustworthy public-key association + signed authenticated metadata.
       if(!checkFresh(r,scope)||evidence?.publicFingerprint!==r.fingerprint||evidence?.requestReference!==id||
         evidence?.subaccount!==r.scope.subaccount||evidence?.keyType!=='rsa'||
         typeof evidence?.metadataDigest!=='string'||!HEX.test(evidence.metadataDigest)||
         typeof evidence?.venueKeyRef!=='string'||!SAFE.test(evidence.venueKeyRef)||
         !Array.isArray(evidence?.scopes)||evidence.scopes.length!==1||evidence.scopes[0]!=='read'||
         (r.hint&&r.hint!==evidence.venueKeyRef))return deny();
       if(!await grant.current()||externalSignal.aborted||!checkFresh(r,scope))return deny();
       r.registrationRevision=revision;
       r.state='VERIFIED';r.hint=evidence.venueKeyRef;r.metadataDigest=evidence.metadataDigest;await save(id,r);
       return readStatus(r);
     });
   },
   async openForVerifiedReader(id,grant,ticker,externalSignal) {
     const {scope}=grant;
     const r=await load(id);
     // File and database commits are independent. Never trust a VERIFIED
     // marker without a fresh matching grant, credential and owner session.
     if(r.state!=='VERIFIED'||grant.reference!==id||!check(r,scope)||ticker!==scope.ticker||
        r.fingerprint!==grant.publicFingerprint||typeof grant.revision!=='string'||!HEX.test(grant.revision)||r.registrationRevision!==grant.revision||
        typeof keys.openVerifiedPair!=='function'||externalSignal.aborted)return deny();
     if(!await grant.admit()||!await grant.current()||externalSignal.aborted||!check(r,scope))return null;
     return timeout(async signal=>{
       const result=await keys.openVerifiedPair(r.scope,r.keyHandle,r.hint,r.fingerprint,ticker,
         externalSignal?AbortSignal.any([signal,externalSignal]):signal);
       if(!await grant.current()||signal.aborted||externalSignal.aborted||!check(r,scope))return deny();
       return result;
     },timeoutMs);
   },
   async retireExpired(id,scope) {
     return serialized(id,async()=>{
       const r=await load(id);
       if(!check(r,scope)||r.state!=='STAGED'||clock()<r.expiresAt)return deny();
       // Only a stage never handed to the provider can be auto retired.
       await timeout(signal=>keys.retireUnusedHandle(r.keyHandle,r.scope,signal),timeoutMs);
       r.state='EXPIRED_UNUSED';delete r.keyHandle;delete r.publicKey;await save(id,r);
       return readStatus(r);
     });
   },
 });
}
