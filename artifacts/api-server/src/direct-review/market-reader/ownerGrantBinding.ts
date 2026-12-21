import type { JWTVerifyGetKey } from 'jose';
import type { Pool } from 'pg';
import { authenticatedArmSession, createStrataAccess, verifySupabaseAccessToken } from '../../lib/strata/supabaseAuth';

export function bindReaderOwnerAuthorization({pool,keys,supabaseUrl,buildSha}:{
  pool:Pool;keys:JWTVerifyGetKey;supabaseUrl:string;buildSha:string
}) {
 const {requireUser}=createStrataAccess({
   verifyToken:token=>verifySupabaseAccessToken(token,{keys,supabaseUrl}),roleOf:async()=>null,
 });
 async function consume(owner:unknown,reference:string,ticker:string,signal:AbortSignal,enroll=false) {
    if(typeof owner!=='string'||signal.aborted||!(/^[a-f0-9]{40}$/.test(buildSha)))return null;
    let auth;try{auth=authenticatedArmSession(owner)}catch{return null}
    // No direct table access for this app role; fixed function names only.
    const fn=enroll?'consume_reader_enrollment_guard_v1':'consume_reader_probe_guard_v1';
    const q=await pool.query(`SELECT * FROM private.${fn}($1::text,$2::uuid,$3::text,$4::text,$5::text,$6::timestamptz)`,
      [reference,owner,auth.digest,buildSha,ticker,new Date(auth.expires)]);
    if(signal.aborted||q.rows.length!==1)return null;
    let live;try{live=authenticatedArmSession(owner)}catch{return null}
    if(live.digest!==auth.digest||live.expires!==auth.expires)return null;
    const r=q.rows[0];
    return {reference,aal:'aal2',ordersDisabled:true,scope:{ownerId:r.owner_id,accountId:r.account_id,
      sessionDigest:auth.digest,releaseSha:buildSha,subaccount:Number(r.subaccount),exchangeIndex:Number(r.exchange_index),
      orderFingerprint:r.order_fingerprint}};
 }
 return {authMiddleware:requireUser,
  resolveCurrentOwnerGrant:(o:unknown,r:string,t:string,s:AbortSignal)=>consume(o,r,t,s),
  consumeEnrollmentOwnerGrant:(o:unknown,r:string,t:string,s:AbortSignal)=>consume(o,r,t,s,true),
 };
}
