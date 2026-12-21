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
    const table=enroll?'strata_reader_enrollment_grants_v1':'strata_reader_probe_grants_v1';
    const purpose=enroll?'KALSHI_MARKET_READER_ENROLLMENT':'KALSHI_MARKET_READER_PROBE';
    if(typeof owner!=='string'||signal.aborted||!(/^[a-f0-9]{40}$/.test(buildSha)))return null;
    let auth;try{auth=authenticatedArmSession(owner)}catch{return null}
    // Read-only feed qualification only. This SQL role is never allowed to create
    // a Kalshi key, stage an enrollment, mutate accounts or grant itself scope.
    // One statement, no automatic replay after connection failure/ambiguous commit.
    const q=await pool.query(`WITH scoped AS MATERIALIZED (
        SELECT a.id, a.owner_user_id, a.subaccount, a.exchange_index, a.key_fingerprint FROM public.v13_production_account a
        JOIN private.${table} x ON x.account_id=a.id AND x.owner_id=a.owner_user_id
        WHERE x.reference=$1::text AND x.owner_id=$2::uuid AND x.session_digest=$3::text
          AND x.release_sha=$4::text AND x.ticker=$5::text AND x.order_fingerprint=a.key_fingerprint
          AND x.subaccount=a.subaccount AND x.exchange_index=a.exchange_index
        FOR SHARE OF a
      ) UPDATE private.${table} g
        SET consumed_at=clock_timestamp()
        FROM scoped
        WHERE g.account_id=scoped.id AND g.owner_id=scoped.owner_user_id
          AND g.subaccount=scoped.subaccount AND g.exchange_index=scoped.exchange_index
          AND g.order_fingerprint=scoped.key_fingerprint
          AND g.reference=$1::text AND g.owner_id=$2::uuid AND g.session_digest=$3::text
          AND g.release_sha=$4::text AND g.ticker=$5::text AND g.purpose=$7::text
          AND g.orders_disabled IS TRUE AND g.revoked_at IS NULL AND g.consumed_at IS NULL
          AND g.expires_at>clock_timestamp() AND $6::timestamptz>clock_timestamp()
        RETURNING g.owner_id,g.account_id,g.subaccount,g.exchange_index,g.order_fingerprint`,
        [reference,owner,auth.digest,buildSha,ticker,new Date(auth.expires),purpose]);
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
