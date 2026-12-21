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
 const base=`FROM private.strata_reader_provider_one_post_v1 p
    JOIN public.v13_production_account a ON a.id=p.account_id AND a.owner_user_id=p.owner_id
    WHERE p.request_ref=$1 AND p.key_fingerprint=$2 AND p.issuer_binding=$3
      AND p.release_sha=$4 AND p.subaccount=$5 AND a.subaccount=p.subaccount
      AND a.exchange_index=p.exchange_index AND p.revoked_at IS NULL
      AND p.outcome_unknown_at IS NULL AND p.valid_until>clock_timestamp()`;
 const vals=(pin:EnrollmentPin)=>[pin.requestReference,pin.fingerprint,issuerBinding,releaseSha,pin.subaccount];
 return createPurposeLockedEnrollment({
   purposeCredential:{role:'dedicated_provider_provisioning',id,key,binding:issuerBinding},
   transport,
   async resolveExactOwnerGrant(pin:EnrollmentPin,signal:AbortSignal) {
     if(signal.aborted)return null;
     const q=await db.query(`SELECT p.owner_id,p.account_id,p.session_digest,p.valid_until,p.exchange_index ${base}`,vals(pin));
     if(signal.aborted||q.rows.length!==1)return null;
     const r=q.rows[0];
     return {...pin,ownerId:r.owner_id,accountId:r.account_id,sessionDigest:r.session_digest,exchangeIndex:Number(r.exchange_index),
       releaseSha,approvalUntil:r.valid_until.getTime(),purpose:shape,ordersDisabled:true};
   },
   async claimOnePost(verified:EnrollmentGrant,signal:AbortSignal) {
     if(signal.aborted||verified.purpose!==shape||verified.ordersDisabled!==true||
       verified.issuerBinding!==issuerBinding||verified.releaseSha!==releaseSha)return false;
     // Conservative unknown if aborted after this atomic commit. Never blindly
     // retry based on any 201/timeout; a separate independent stage follows.
     const q=await db.query(`WITH locked AS MATERIALIZED (
       SELECT p.account_id,p.owner_id,a.subaccount,a.exchange_index ${base} FOR SHARE OF a
     ) UPDATE private.strata_reader_provider_one_post_v1 p SET outcome_unknown_at=clock_timestamp()
       FROM locked WHERE p.request_ref=$1 AND p.key_fingerprint=$2 AND p.issuer_binding=$3
       AND p.release_sha=$4 AND p.subaccount=$5 AND p.account_id=locked.account_id AND p.owner_id=locked.owner_id
       AND p.subaccount=locked.subaccount AND p.exchange_index=locked.exchange_index
       AND p.owner_id=$6::uuid AND p.account_id=$7 AND p.session_digest=$8
       AND p.exchange_index=$9 AND p.valid_until=$10::timestamptz AND p.valid_until>clock_timestamp()
       AND p.revoked_at IS NULL AND p.outcome_unknown_at IS NULL RETURNING 1`,
       [...vals(verified),verified.ownerId,verified.accountId,verified.sessionDigest,verified.exchangeIndex,new Date(verified.approvalUntil)]);
     return q.rowCount===1&&!signal.aborted;
   },
 });
}
