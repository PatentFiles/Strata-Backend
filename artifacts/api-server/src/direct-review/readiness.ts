import type {Pool,PoolClient} from 'pg';
import type {Express} from 'express';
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

export function mountPrivateReadiness(app:Express,db:Pool,scope:IssuerScope){
 app.get('/healthz',async(req,res)=>{
  // This endpoint is reached through the same authenticated loopback tunnel,
  // never by creating public ingress or accepting proxy-supplied identity.
  if(req.socket.remoteAddress!=='127.0.0.1'||!/^127\.0\.0\.1:\d{1,5}$/.test(req.get('host')??'')||
    req.get('x-forwarded-for')||req.get('forwarded')||Object.keys(req.query).length)return void res.sendStatus(403);
  res.setHeader('Cache-Control','private, no-store');
  const status=await serviceReadiness(db,scope);
  res.status(status.ok?200:503).json({...status,revision:scope.binding.issuerRevision,sourceDigest:scope.binding.issuerSourceDigest});
 });
}
