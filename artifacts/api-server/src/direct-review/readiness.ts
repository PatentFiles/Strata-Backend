import type {Pool,PoolClient} from 'pg';
import express, {type Express} from 'express';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import type {IssuerScope} from './config';
import {checkIssuerRoles} from './preflight';
import {preflight} from './service';

const noAuthority={reviewRecorded:false,releaseAuthorized:false,tradingAuthorized:false,executionAuthority:'NONE'} as const;
/** Infrastructure readiness is not a customer's approval window. Refuse
 * wrong roles, schema/permission drift or connection failures; retain the
 * original strict per-request custody/expiry/owner/decision gates unchanged. */
export async function serviceReadiness(db:Pool,scope:IssuerScope){
 let c:PoolClient|undefined,destroy=false;
 try{
  c=await db.connect();await c.query('BEGIN ISOLATION LEVEL READ COMMITTED READ ONLY');
  await c.query("SET LOCAL lock_timeout='2s'");await c.query("SET LOCAL statement_timeout='5s'");
  if(!await checkIssuerRoles(c,scope.runMode))return {ok:false,reason:'issuer_runtime_permissions_unverified',ownerReviewReady:false,...noAuthority};
 }catch{destroy=true;return {ok:false,reason:'issuer_runtime_database_unavailable',ownerReviewReady:false,...noAuthority};}
 finally{if(c){try{await c.query('ROLLBACK');}catch{destroy=true;}c.release(destroy);}}
 if(destroy)return {ok:false,reason:'issuer_runtime_database_unavailable',ownerReviewReady:false,...noAuthority};
 const owner=await preflight(db,scope);
 // A role/transport failure cannot be softened into a custody warning.
 if(!owner.ok&&owner.reason!=='direct_review_scope_unavailable')return {ok:false,reason:owner.reason,ownerReviewReady:false,...noAuthority};
 return {ok:true,reason:'issuer_runtime_ready',ownerReviewReady:owner.ok,ownerReviewReason:owner.reason,...noAuthority};
}

export function mountPrivateReadiness(app:Express,db:Pool,scope:IssuerScope,standby=false){
 app.get('/healthz',async(req,res)=>{
  // This endpoint is reached through the same authenticated loopback tunnel,
  // never by creating public ingress or accepting proxy-supplied identity.
  if(req.socket.remoteAddress!=='127.0.0.1'||!/^127\.0\.0\.1:\d{1,5}$/.test(req.get('host')??'')||
    req.get('x-forwarded-for')||req.get('forwarded')||Object.keys(req.query).length)return void res.sendStatus(403);
  res.setHeader('Cache-Control','private, no-store');
  const status=await serviceReadiness(db,scope);
  res.status(status.ok?200:503).json({...status,...(standby?{standby:true,ownerReviewReady:false,portalReady:false,heldEditorReady:false}:{}),revision:scope.binding.issuerRevision,sourceDigest:scope.binding.issuerSourceDigest});
 });
}

type Readiness = Awaited<ReturnType<typeof serviceReadiness>>;

// Missing owner evidence is the sole nonfatal refusal. Do not create the
// owner app, import the held writer or open the private portal in this state.
export function waitingForCustody(status: Readiness) {
 return status.ok === true && status.reason === 'issuer_runtime_ready' &&
   status.ownerReviewReady === false && 'ownerReviewReason' in status &&
   status.ownerReviewReason === 'direct_review_scope_unavailable';
}

export function standbyApp(db:Pool,scope:IssuerScope) {
 const app=express();
 app.disable('x-powered-by');
 mountPrivateReadiness(app,db,scope,true);
 return app;
}

/** Only the managed private host can call this after its provenance, role,
 * service and configuration checks. A new binding must pass the original
 * read-only preflight. No attempt to issue or renew authority occurs here. */
export async function awaitOwnerScope(db:Pool,scope:IssuerScope,port:number,initial:Readiness,signal:AbortSignal) {
 if(!waitingForCustody(initial))throw Error('invalid_standby_state');
 const server=standbyApp(db,scope).listen(port,'127.0.0.1');
 try {
   await once(server,'listening');
   const address=server.address();
   if(!address||typeof address==='string')throw Error('standby_address_unavailable');
   const response=await fetch('http://127.0.0.1:'+address.port+'/healthz',
     {redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(20000)])});
   const health=await response.json() as Record<string,unknown>;
   if(response.status!==200||health.ok!==true||health.revision!==scope.binding.issuerRevision||
     health.sourceDigest!==scope.binding.issuerSourceDigest||health.reviewRecorded!==false||
     health.tradingAuthorized!==false||health.standby!==true)throw Error('standby_health_refused');
   console.info(JSON.stringify({event:'direct_review_standby',revision:scope.binding.issuerRevision,
     privateLoopback:true,privateHealthVerified:true,portalReady:false,heldEditorReady:false,
     ownerReviewReady:false,ownerReviewReason:"direct_review_scope_unavailable",...noAuthority,workerStarted:false}));
   // Await each check before scheduling another. A missing or expired binding
   // cannot cause a restart loop or a queue of concurrent pool requests.
   let waitMs=30000;
   while(!signal.aborted){
     await delay(waitMs,undefined,{signal});
     const current=await serviceReadiness(db,scope);
     if(!waitingForCustody(current))return current;
     waitMs=Math.min(waitMs*2,300000);
   }
   throw Error('standby_closed');
 } finally {
   if(server.listening)await new Promise<void>(done=>{server.close(()=>done());server.closeAllConnections();});
 }
}
