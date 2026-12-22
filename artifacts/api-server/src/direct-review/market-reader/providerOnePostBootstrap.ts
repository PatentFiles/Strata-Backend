import {authenticatedArmSession} from '../../lib/strata/supabaseAuth';
import {createPrivateKey} from 'node:crypto';
import type {Pool} from 'pg';
import {createPurposeLockedEnrollment,type EnrollmentPin,type EnrollmentGrant} from './scopedReadOnlyEnrollment.mjs';
const sha=/^[a-f0-9]{40}$/, hex=/^[a-f0-9]{64}$/;
const shape='KALSHI_READ_ONLY_PUBLIC_KEY_REGISTRATION';

/** Not imported by shared runtime. Private single-purpose service only. */
export function configuredPurposeLockedProvider({env,db,releaseSha,issuerBinding,transport}:{
 env:NodeJS.ProcessEnv;db:Pool;releaseSha:string;issuerBinding:string;transport?:typeof fetch
}) {
 if(env.STRATA_PRIVATE_READER_PROVIDER_ENROLLMENT!=='explicit-owner-read-only-v1'||
    env.STRATA_READER_PRIVATE_SERVICE!=='isolated-reader'||
    env.LIVE_EXECUTION_ENABLED!=='false'||env.V13_PRODUCTION_EXECUTION_ENABLED!=='false'||
    env.FORWARD_TEST_PRODUCTION_WORKER_ENABLED!=='false'||!sha.test(releaseSha)||
    !hex.test(issuerBinding))return null;
 const id=env.KALSHI_PROVISIONING_API_KEY_ID;
 const raw=env.KALSHI_PROVISIONING_PRIVATE_KEY;
 if(!id||!raw)return null;
 let key;try{key=createPrivateKey(raw.replaceAll('\\n','\n'));}catch{return null}
 type SessionPins=EnrollmentGrant & Readonly<{ticker:string;orderFingerprint:string;sessionExpiresMs:number}>;
 const current=(owner:string,digest:string)=>{try{const a=authenticatedArmSession(owner);return a.digest===digest?a:null}catch{return null}};
 return createPurposeLockedEnrollment({
   purposeCredential:{role:'dedicated_provider_provisioning',id,key,binding:issuerBinding},
   transport,
   async resolveExactOwnerGrant(pin:EnrollmentPin,signal:AbortSignal) {
     if(signal.aborted)return null;
     const q=await db.query(`SELECT * FROM private.read_reader_provider_post_guard_v1($1::text,$2::text,$3::text,$4::text,$5::int)`,
       [pin.requestReference,pin.fingerprint,issuerBinding,releaseSha,pin.subaccount]);
     if(signal.aborted||q.rows.length!==1)return null;
     const r=q.rows[0],auth=current(r.owner_id,r.session_digest);
     if(!auth||!(r.valid_until instanceof Date))return null;
     const exact:SessionPins={...pin,ownerId:r.owner_id,accountId:r.account_id,sessionDigest:r.session_digest,
       exchangeIndex:Number(r.exchange_index),releaseSha,approvalUntil:r.valid_until.getTime(),
       purpose:shape,ordersDisabled:true,ticker:r.ticker,orderFingerprint:r.order_fingerprint,sessionExpiresMs:auth.expires};
     return exact;
   },
   async claimOnePost(verified:EnrollmentGrant,signal:AbortSignal) {
     if(signal.aborted||verified.purpose!==shape||verified.ordersDisabled!==true||
       verified.issuerBinding!==issuerBinding||verified.releaseSha!==releaseSha||
       !('ticker' in verified)||typeof verified.ticker!=='string'||
       !('orderFingerprint' in verified)||typeof verified.orderFingerprint!=='string'||
       !('sessionExpiresMs' in verified)||typeof verified.sessionExpiresMs!=='number')return false;
     const auth=current(verified.ownerId,verified.sessionDigest);
     if(!auth||auth.expires!==verified.sessionExpiresMs)return false;
     const q=await db.query(`SELECT private.consume_reader_provider_post_guard_v1(
       $1::text,$2::uuid,$3::text,$4::text,$5::text,$6::text,$7::int,$8::int,$9::text,$10::text,$11::text,$12::timestamptz,$13::timestamptz) AS won`,
       [verified.requestReference,verified.ownerId,verified.accountId,verified.sessionDigest,verified.releaseSha,
        verified.ticker,verified.subaccount,verified.exchangeIndex,verified.orderFingerprint,verified.fingerprint,
        issuerBinding,new Date(auth.expires),new Date(verified.approvalUntil)]);
     return q.rows.length===1&&q.rows[0].won===true&&!signal.aborted&&
       current(verified.ownerId,verified.sessionDigest)?.expires===auth.expires;
   },
 });
}
