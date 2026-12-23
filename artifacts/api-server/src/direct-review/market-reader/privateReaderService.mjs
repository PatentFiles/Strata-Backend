import {createServer} from 'node:http';
import {createHash} from 'node:crypto';
import express from 'express';
import {lstat,chmod,unlink} from 'node:fs/promises';
import {dirname} from 'node:path';
import {composeReaderBroker} from './composeReaderBroker.mjs';
import {kalshiFixedReader,observedBookGap} from './fixedKalshiReader.mjs';
const SOCKET_PATH='wss://api.elections.kalshi.com/trade-api/ws/v2';
const ID=/^[a-f0-9]{64}$/;
const TICKER=/^KXBTC15M-[A-Z0-9]{5,90}-[0-9]{2}$/;
const safe=(o)=>o&&Object.getPrototypeOf(o)===Object.prototype;
const no=()=>Error('private_reader_refused');
export function kalshiNodeSocket(url,headers){
 if(url!==SOCKET_PATH||process.versions.node.split('.')[0]!=='24')throw no();
 return new WebSocket(url,{headers}); // Node24 extension, pinned deployment runtime.
}
async function body(req){
 const buf=[];let n=0;
 for await(const b of req){n+=b.length;if(n>1024)throw no();buf.push(b)}
 const v=JSON.parse(Buffer.concat(buf).toString());
 if(!safe(v)||Object.keys(v).length!==2||typeof v.id!=='string'||!ID.test(v.id)||
   typeof v.ticker!=='string'||!TICKER.test(v.ticker))throw no();
 return v;
}
function json(res,status,data){
 res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'private, no-store'});res.end(JSON.stringify(data));
}
export async function startPrivateReaderService(options){
 if(options?.mode!=='private-reader-orders-disabled'||typeof options.socketPath!=='string'||
   typeof options.authMiddleware!=='function'||typeof options.resolveCurrentOwnerGrant!=='function'||typeof options.timeLimitMs!=='number'||
   !Number.isSafeInteger(options.timeLimitMs)||options.timeLimitMs<50||options.timeLimitMs>15000)return null;
 const dir=await lstat(dirname(options.socketPath));
 if(!dir.isDirectory()||dir.mode&0o077||dir.uid!==process.getuid())throw no();
 const transport=kalshiFixedReader({
   socketFactory:options.socketFactory??kalshiNodeSocket,
   httpsFetch:options.inventoryFetch??fetch,
   timeoutMs:Math.floor(options.timeLimitMs*0.8),
   resolveExactTarget:options.resolveExactTarget,
 });
 const broker=await composeReaderBroker({...options.brokerConfig,fixedProviderTransport:transport});
 if(!broker)return null;
 const app=express();app.disable('x-powered-by');
 // Opt-in private action. The bound probe verifies the owner's live AAL2
 // session and refuses body data. Its one internal request uses the original
 // verify-pair handler, including independent authentication and admission.
 let currentPair;
 if(options.bindCurrentPair!==undefined){
   const path='/reader/verify-current-pair';
   app.post(path,(req,res,next)=>{
     if(req.url!==path||req.method!=='POST'||req.socket.remoteFamily||
        req.socket.remoteAddress||req.socket.localAddress||!currentPair||
        req.headers['transfer-encoding']||(req.headers['content-length']??'0')!=='0'||
        req.headersDistinct.authorization?.length!==1){
       json(res,403,{ok:false});return;
     }
     return currentPair(req,res,next);
   });
 }
 // A separate private AAL2 request, never an automatic reconnect. A
 // successful response requires a new, independently admitted one-use grant,
 // signed inventory, its own socket, and complete fresh observations.
 if(typeof options.recoverGap==='function'&&options.bindCurrentPair!==undefined){
   const path='/reader/recover-current-pair';
   app.post(path,(_req,res,next)=>{
     res.setHeader('Cache-Control','private, no-store');
     // A slow AAL2 verification cannot restart the 1,500ms observation clock.
     res.locals.recoveryUntil=performance.now()+options.timeLimitMs;
     res.locals.recoveryTimer=AbortSignal.timeout(options.timeLimitMs);
     next();
   },options.authMiddleware,async(req,res)=>{
     const peer=new AbortController();
     const closed=()=>peer.abort();
     res.once('close',closed);
     try{
       if(req.url!==path||req.method!=='POST'||req.socket.remoteFamily||req.socket.remoteAddress||
          req.socket.localAddress||!currentPair||req.headers['transfer-encoding']||
          (req.headers['content-length']??'0')!=='0'||req.headersDistinct.authorization?.length!==1){
         json(res,403,{ok:false});return;
       }
       const signal=AbortSignal.any([peer.signal,res.locals.recoveryTimer]);
       const until=res.locals.recoveryUntil;
       if(signal.aborted||!Number.isFinite(until)||performance.now()>=until){
         if(!res.destroyed)json(res,403,{ok:false});return;
       }
       const subject=res.locals.strata?.subject;
       const grant=await options.recoverGap(subject,signal);
       if(!grant||grant.scope.ownerId!==subject||res.destroyed||signal.aborted||
          performance.now()>=until){if(!res.destroyed)json(res,403,{ok:false});return}
       const reply=await grant.withConnection(()=>broker.openForVerifiedReader(
           grant.reference,grant,grant.scope.ticker,signal));
       if(!reply?.paired||reply.observationsVerified!==true||signal.aborted||performance.now()>=until){
         if(!res.destroyed)json(res,403,{ok:false});return;
       }
       json(res,200,{ok:true,paired:true,observationsVerified:true,executionAuthority:'NONE'});
     }catch{
       if(!res.headersSent&&!res.destroyed)json(res,403,{ok:false});
     }finally{res.removeListener('close',closed)}
   });
 }
 app.post('/reader/verify-pair',options.authMiddleware,async(req,res)=>{
  const peer=new AbortController();
  const disconnected=()=>peer.abort();
  res.once('close',disconnected);
  try{
   if(req.url!=='/reader/verify-pair'||req.method!=='POST'||req.headers['content-type']!=='application/json'){
     json(res,404,{ok:false});return;
   }
   const match=/^Bearer ([A-Za-z0-9_.-]{20,1024})$/.exec(req.headers.authorization??'');
   if(!match){json(res,401,{ok:false});return}
   const params=await body(req);
   if(res.destroyed||peer.signal.aborted)return;
   const signal=AbortSignal.any([peer.signal,AbortSignal.timeout(options.timeLimitMs)]);
   const grant=await options.resolveCurrentOwnerGrant(res.locals.strata?.subject,params.id,params.ticker,signal);
   if(!grant||grant.reference!==params.id||grant.scope?.ownerId!==res.locals.strata?.subject){
     json(res,403,{ok:false});return;
   }
   signal.throwIfAborted();
   const reply=await grant.withConnection(()=>broker.openForVerifiedReader(params.id,grant,params.ticker,signal))
     .catch(async e=>{
       if(observedBookGap(e)&&!signal.aborted)await grant.noteBookGap?.();
       throw e;
     });
   if(!reply){json(res,403,{ok:false});return}
   // Do not return frame payload/auth/credentials/transport details to consumer.
   json(res,200,{ok:true,paired:reply?.paired===true,observationsVerified:reply?.observationsVerified===true});
  }catch{
   if(!res.headersSent&&!res.destroyed)json(res,409,{ok:false});
  }finally{
   res.removeListener('close',disconnected);
  }
 });

 // The only operation on an uncertain enrollment is a bounded metadata
 // read. Never stage, consume a new grant, or retry key creation here.
 if(typeof options.resolveReconciliation==='function'){
   app.post('/reader/reconcile',options.authMiddleware,async(req,res)=>{
     try{
       if(req.url!=='/reader/reconcile'||req.method!=='POST'||req.headers['content-type']!=='application/json'){
         json(res,404,{ok:false});return;
       }
       const signal=AbortSignal.timeout(options.timeLimitMs);
       const params=await body(req),owner=res.locals.strata?.subject;
       if(typeof owner!=='string'){json(res,403,{ok:false});return}
       const grant=await options.resolveReconciliation(owner,params.id,params.ticker,signal);
       if(!grant||grant.reference!==params.id||grant.scope.ownerId!==owner||grant.scope.ticker!==params.ticker||
          createHash('sha256').update(JSON.stringify([owner,grant.scope.accountId])).digest('hex')!==params.id){
         json(res,403,{ok:false});return;
       }
       const result=await broker.reconcileReadOnly(params.id,grant,signal);
       signal.throwIfAborted();
       if(result.status!=='VERIFIED')throw no();
       grant.rememberForPair?.();
       json(res,200,{ok:true,registrationVerified:true,executionAuthority:'NONE'});
     }catch{
       if(!res.headersSent&&!res.destroyed)json(res,409,{ok:false});
     }
   });
 }

 // Public-key staging is scoped by the existing AAL2 grant. This step neither
 // consumes that grant nor contacts the provider. Only the digest leaves custody.
 if(typeof options.stageApprovedOwner==='function'){
   app.post('/reader/stage',options.authMiddleware,async(req,res)=>{
     try{
       if(req.method!=='POST'||req.url!=='/reader/stage'||req.headers['content-type']!=='application/json'){
         json(res,404,{ok:false});return;
       }
       const params=await body(req),owner=res.locals.strata?.subject;
       const signal=AbortSignal.timeout(options.timeLimitMs);
       if(typeof owner!=='string'){json(res,403,{ok:false});return}
       const grant=await options.stageApprovedOwner(Object.freeze({ownerId:owner,reference:params.id,ticker:params.ticker}),signal);
       if(!grant||grant.scope.ownerId!==owner||grant.scope.ticker!==params.ticker||
          createHash('sha256').update(JSON.stringify([owner,grant.scope.accountId])).digest('hex')!==params.id){
         json(res,403,{ok:false});return;
       }
       signal.throwIfAborted();
       const result=await broker.stage(grant.scope);
       if(result.id!==params.id||result.status!=='STAGED'||!ID.test(result.publicFingerprint)||!await grant.current()){
         json(res,409,{ok:false});return;
       }
       signal.throwIfAborted();
       json(res,200,{ok:true,publicFingerprint:result.publicFingerprint,executionAuthority:'NONE'});
     }catch{if(!res.headersSent&&!res.destroyed)json(res,409,{ok:false})}
   });
 }

 if(typeof options.consumeEnrollmentOwnerGrant==='function'&&typeof options.approveProviderEnrollment==='function'){
   app.post('/reader/enroll',options.authMiddleware,async(req,res)=>{
     try {
       if(req.url!=='/reader/enroll'||req.method!=='POST'||req.headers['content-type']!=='application/json'){json(res,404,{ok:false});return}
       const params=await body(req), subject=res.locals.strata?.subject;
       if(typeof subject!=='string'){json(res,403,{ok:false});return}
       const signal=AbortSignal.timeout(options.timeLimitMs);
       // Separate trusted, provider-capable owner intent. No bearer/private key is
       // accepted from this request; the fixture supplies a private issuer function.
       const authority=await options.approveProviderEnrollment(Object.freeze({ownerId:subject,reference:params.id,ticker:params.ticker}),signal);
       if(authority?.approved!==true||authority.requestReference!==params.id||
          authority.ownerId!==subject||authority.ticker!==params.ticker||
          !Number.isSafeInteger(authority.expiresMs)||authority.expiresMs<=Date.now()){
         json(res,403,{ok:false});return;
       }
       signal.throwIfAborted();
       const grant=await options.consumeEnrollmentOwnerGrant(subject,params.id,params.ticker,signal);
       if(!grant||grant.reference!==params.id||grant.aal!=='aal2'||grant.ordersDisabled!==true||
          grant.scope?.sessionDigest!==authority.sessionDigest||
          grant.scope?.releaseSha!==authority.releaseSha||
          grant.scope?.subaccount!==authority.subaccount||
          grant.scope?.exchangeIndex!==authority.exchangeIndex||
          !Array.isArray(authority.scopes)||authority.scopes.length!==1||authority.scopes[0]!=='read'||
          Date.now()>=authority.expiresMs){json(res,403,{ok:false});return;}
       const deterministic=createHash('sha256').update(JSON.stringify([grant.scope.ownerId,grant.scope.accountId])).digest('hex');
       if(deterministic!==params.id){json(res,403,{ok:false});return}
       const stage=await broker.stage(grant.scope);
       if(stage.id!==params.id||stage.status!=='STAGED'||Date.now()>=authority.expiresMs){
         json(res,409,{ok:false});return;
       }
       signal.throwIfAborted();
       const result=await broker.beginExplicitEnrollment(stage.id,grant.scope,authority);
       if(result.status!=='OUTCOME_UNKNOWN'){json(res,409,{ok:false});return;}
       // Even a provider 2xx is an unknown enrollment until independent readback.
       json(res,202,{ok:true,registrationVerified:false,reconcileOnly:true});
     }catch{
       if(!res.headersSent&&!res.destroyed)json(res,409,{ok:false});
     }
   });
 }
 app.use((_req,res)=>json(res,404,{ok:false}));
 const server=createServer({maxHeaderSize:4096,requestTimeout:options.timeLimitMs,headersTimeout:options.timeLimitMs},app);
 await new Promise((ok,bad)=>server.once('error',bad).listen(options.socketPath,ok));
 try{
   await chmod(options.socketPath,0o600);
   if(options.bindCurrentPair!==undefined){
     if(server.address()!==options.socketPath)throw no();
     currentPair=options.bindCurrentPair();
     if(typeof currentPair!=='function')throw no();
   }
 }catch(e){await new Promise(ok=>server.close(ok));throw e}
 return Object.freeze({broker,close:()=>new Promise((ok,bad)=>{
   server.close(error=>error?bad(error):unlink(options.socketPath).then(ok,e=>e.code==='ENOENT'?ok():bad(e)));
 })});
}
