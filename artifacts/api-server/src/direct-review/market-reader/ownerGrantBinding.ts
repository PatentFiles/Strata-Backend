import type { JWTVerifyGetKey } from 'jose';
import type { Pool } from 'pg';
import {readerDb,withProbeClient} from './probeConnection';
import { authenticatedArmSession, createStrataAccess, verifySupabaseAccessToken } from '../../lib/strata/supabaseAuth';

export function bindReaderOwnerAuthorization({pool,keys,supabaseUrl,buildSha,issuerBinding}:{
  pool:Pool;keys:JWTVerifyGetKey;supabaseUrl:string;buildSha:string;issuerBinding:string
}) {
 const {requireUser}=createStrataAccess({
   verifyToken:token=>verifySupabaseAccessToken(token,{keys,supabaseUrl}),roleOf:async()=>null,
 });
 async function consume(owner:unknown,reference:string,ticker:string,signal:AbortSignal,enroll=false) {
    if(typeof owner!=='string'||signal.aborted||!(/^[a-f0-9]{40}$/.test(buildSha)))return null;
    let auth;try{auth=authenticatedArmSession(owner)}catch{return null}
    // No direct table access for this app role; fixed function names only.
    const fn=enroll?'consume_reader_enrollment_guard_v1':'consume_reader_probe_guard_v1';
    const q=await readerDb(pool).query(`SELECT * FROM private.${fn}($1::text,$2::uuid,$3::text,$4::text,$5::text,$6::timestamptz)`,
      [reference,owner,auth.digest,buildSha,ticker,new Date(auth.expires)]);
    if(signal.aborted||q.rows.length!==1)return null;
    let live;try{live=authenticatedArmSession(owner)}catch{return null}
    if(live.digest!==auth.digest||live.expires!==auth.expires)return null;
    const r=q.rows[0];
    return {reference,aal:'aal2',ordersDisabled:true,scope:{ownerId:r.owner_id,accountId:r.account_id,
      sessionDigest:auth.digest,releaseSha:buildSha,subaccount:Number(r.subaccount),exchangeIndex:Number(r.exchange_index),
      orderFingerprint:r.order_fingerprint,ticker,issuerBinding}};
 }
 // An authenticated session may observe a completed provider claim. This
 // never consumes a second enrollment or creates a provider authorization.
 async function resolveReconciliation(owner:unknown,reference:string,ticker:string,signal:AbortSignal) {
   if(typeof owner!=='string'||signal.aborted||!/^[a-f0-9]{40}$/.test(buildSha)||
      !/^[a-f0-9]{64}$/.test(issuerBinding))return null;
   const auth=authenticatedArmSession(owner);
   const read=async()=>{
     if(signal.aborted)return null;
     const q=await readerDb(pool).query(`SELECT * FROM private.read_reader_reconciliation_guard_v1(
       $1::text,$2::uuid,$3::text,$4::text,$5::text,$6::text,$7::timestamptz)`,
       [reference,owner,auth.digest,buildSha,ticker,issuerBinding,new Date(auth.expires)]);
     const live=authenticatedArmSession(owner);
     if(signal.aborted||live.digest!==auth.digest||live.expires!==auth.expires||q.rows.length!==1)return null;
     const r=q.rows[0];
     return {revision:r.revision,publicFingerprint:r.public_fingerprint,
       scope:Object.freeze({ownerId:owner,accountId:r.account_id,sessionDigest:auth.digest,releaseSha:buildSha,
         subaccount:Number(r.subaccount),exchangeIndex:Number(r.exchange_index),
         orderFingerprint:r.order_fingerprint,ticker,issuerBinding})};
   };
   const pinned=await read();
   if(!pinned)return null;
   const current=async()=>JSON.stringify(await read())===JSON.stringify(pinned);
   return Object.freeze({...pinned,reference,current});
 }
 async function probe(owner:unknown,reference:string,ticker:string,signal:AbortSignal) {
   const review=await resolveReconciliation(owner,reference,ticker,signal);
   if(!review)return null;
   return Object.freeze({...review,
     withConnection:<T>(work:()=>Promise<T>)=>withProbeClient(pool,signal,work),
     admit:async()=>{
     const allowed=await consume(owner,reference,ticker,signal);
     return allowed?.aal==='aal2'&&allowed.ordersDisabled===true&&
       JSON.stringify(allowed.scope)===JSON.stringify(review.scope);
   }});
 }
 return {authMiddleware:requireUser,resolveCurrentOwnerGrant:probe,resolveReconciliation,
  consumeEnrollmentOwnerGrant:(o:unknown,r:string,t:string,s:AbortSignal)=>consume(o,r,t,s,true),
 };
}
