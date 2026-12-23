import {withObserverQuota} from './renewal-quota.review';
// Private restricted collector entry, never imported by the operator. The ephemeral
// key is scoped to this invocation. Only the public pin can leave the closure.
import {generateKeyPairSync,sign} from 'node:crypto';
import {inspectOwnerSignedExchangeReleaseProof,type MaintenanceFlatEvidence} from '../../artifacts/api-server/src/lib/strata/ownerSignedExchangeReleaseProof';
import {bytes,channel,digest,loginSql,must,type Challenge,type Link,type Pin} from './renewal-wire.review';

export function createRestrictedCollector(){
 const key=generateKeyPairSync('ed25519');
 const spki=key.publicKey.export({format:'der',type:'spki'}).toString('hex');
 let spent=false;
 return {spki,async publish(db:Link,input:Pin,plan:string,nonce:string){
  must(!spent,'observer_spent');spent=true;
  const pin=Object.freeze({...input});
  must(spki===pin.spki&&digest(plan),'observer_pin_refused');
  const pinHash=await channel(db,pin,true);
  try{
   const q=await db.query<Challenge>(`SELECT c.* FROM private.renewal_challenge_v1 c
     JOIN (${loginSql}) r ON r.oid=c.login_id
     WHERE c.nonce=$2 AND c.pin=$3 AND c.spki=$4 AND c.plan=$5 AND c.login_name=session_user
      AND current_setting('row_security')='on' AND current_user=session_user`,[pin.login,nonce,pinHash,spki,plan]);
   const c=q.rows[0];must(q.rowCount===1&&!!c,'observer_scope_unverified');
   const captured:MaintenanceFlatEvidence[]=[];
   const p=await withObserverQuota(db,c,()=>inspectOwnerSignedExchangeReleaseProof(c.owner_id,{db,captureMaintenanceFlat:e=>captured.push(e)}));
   const e=captured[0];
   must(p.ok&&p.readOnly&&p.signedExchangeReadAttempted&&p.authenticatedExchangeFlat&&p.exchangeCashMatchesLedger&&
    p.ordersSubmitted===false&&p.tradingAuthorized===false&&p.recordPersisted===false&&p.liveEligible===false&&
    captured.length===1&&!!e&&e.accountId===c.account&&e.ownerId===c.owner_id&&e.fingerprint===c.fingerprint&&
    e.cashMicros===c.cash&&Number.isSafeInteger(e.observedAtMs)&&e.observedAtMs===Date.parse(p.observedAt)&&
    e.observedAtMs>=Number(c.created_ms)&&Date.now()>=e.observedAtMs&&Date.now()-e.observedAtMs<=5000&&
    digest(e.historyDigest)&&digest(e.snapshotDigest),'signed_flatness_required');
   const row={observed_ms:String(e.observedAtMs),history:e.historyDigest,snapshot:e.snapshotDigest};
   const sig=sign(null,bytes(c,row),key.privateKey).toString('hex');
   const sent=await db.query(`INSERT INTO private.renewal_observation_v1(nonce,observed_ms,history,snapshot,sig)
     VALUES($1,$2,$3,$4,$5)`,[nonce,row.observed_ms,row.history,row.snapshot,sig]);
   must(sent.rowCount===1,'receipt_missing');
   return {status:'OBSERVATION_ONLY',authority:'NONE'} as const;
  }catch{throw Error('observation_unconfirmed_no_retry')}
 }};
}

import {waitForChallenge} from './renewal-delivery.review';
export {waitForChallenge};

// The restricted host must authenticate its existing session and ephemeral
// public key out of band. No caller can supply a challenge nonce or a result.
export function restrictedHandoff(){
 const collector=createRestrictedCollector();
 let used=false;
 return Object.freeze({spki:collector.spki, async observe(db:Link,input:Pin,approvedPlan:string){
   must(!used,'observer_spent');used=true;
   const pin=Object.freeze({...input});
   must(pin.spki===collector.spki&&digest(approvedPlan),'observer_pin_refused');
   await channel(db,pin,true);
   const ready=await db.query<{ok:boolean}>(`SELECT current_setting('row_security')='on'
     AND EXISTS(SELECT FROM (${loginSql}) r WHERE r.oid=session_user::regrole::oid) AS ok`,[pin.login]);
   must(ready.rowCount===1&&ready.rows[0]?.ok===true,'observer_login_unverified');
   const nonce=await waitForChallenge(db,pin,approvedPlan);
   return collector.publish(db,pin,approvedPlan,nonce);
 }});
}
