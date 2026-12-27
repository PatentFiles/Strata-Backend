import {withObserverQuota} from './renewal-quota.review';
// Private restricted collector entry, never imported by the operator. The ephemeral
// key is scoped to this invocation. Only the public pin can leave the closure.
import {generateKeyPairSync,sign} from 'node:crypto';
import {inspectOwnerSignedExchangeReleaseProof,type MaintenanceFlatEvidence} from '../../artifacts/api-server/src/lib/strata/ownerSignedExchangeReleaseProof';
import {bytes,verifyPair,digest,loginSql,ids,must,type Challenge,type Link,type Pin} from './renewal-wire.review';

export function createRestrictedCollector(){
 const key=generateKeyPairSync('ed25519');
 const spki=key.publicKey.export({format:'der',type:'spki'}).toString('hex');
 let spent=false;
 return {spki,async publish(db:Link,proof:Link,input:Pin,plan:string,nonce:string){
  must(!spent,'observer_spent');spent=true;
  const pin=Object.freeze({...input});
  must(spki===pin.spki&&digest(plan),'observer_pin_refused');
  const pinHash=await verifyPair(db,proof,pin);
  try{
   const q=await db.query<Challenge>(`SELECT c.* FROM private.renewal_challenge_v1 c
     JOIN (${loginSql(6)}) r ON r.oid=c.login_id
     WHERE c.nonce=$2 AND c.pin=$3 AND c.spki=$4 AND c.plan=$5 AND c.login_name=session_user
      AND current_setting('row_security')='on' AND current_user=session_user`,[pin.login,nonce,pinHash,spki,plan,ids(pin)]);
   const c=q.rows[0];must(q.rowCount===1&&!!c,'observer_scope_unverified');
   const captured:MaintenanceFlatEvidence[]=[];
   const p=await withObserverQuota(proof,c,()=>inspectOwnerSignedExchangeReleaseProof(c.owner_id,{db:proof,captureMaintenanceFlat:e=>captured.push(e)}));
   const e=captured[0];
   must(p.ok&&p.readOnly&&p.signedExchangeReadAttempted&&p.authenticatedExchangeFlat&&p.exchangeCashMatchesLedger&&
    p.ordersSubmitted===false&&p.tradingAuthorized===false&&p.recordPersisted===false&&p.liveEligible===false&&
    captured.length===1&&!!e&&e.accountId===c.account&&e.ownerId===c.owner_id&&e.fingerprint===c.fingerprint&&
    e.cashMicros===c.cash&&Number.isSafeInteger(e.observedAtMs)&&e.observedAtMs===Date.parse(p.observedAt)&&
    e.observedAtMs>=Number(c.created_ms)&&Date.now()>=e.observedAtMs&&Date.now()-e.observedAtMs<=5000&&
    digest(e.historyDigest)&&digest(e.snapshotDigest),'signed_flatness_required');
   const row={observed_ms:String(e.observedAtMs),history:e.historyDigest,snapshot:e.snapshotDigest};
   await verifyPair(db,proof,pin);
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
 return Object.freeze({spki:collector.spki, async observe(db:Link,proof:Link,input:Pin,approvedPlan:string,signalReady?:()=>Promise<void>){
   must(!used,'observer_spent');used=true;
   const pin=Object.freeze({...input});
   must(pin.spki===collector.spki&&digest(approvedPlan),'observer_pin_refused');
   await verifyPair(db,proof,pin);
   const nonce=await waitForChallenge(db,pin,approvedPlan,signalReady);
   return collector.publish(db,proof,pin,approvedPlan,nonce);
 }});
}

// Private process only. No caller can provide an observer key or nonce.
// Authenticate the existing proof login and recheck the complete expected
// role inventory on that session before opening the delivery session.
async function prepareBoundConnections(proof:Link,input:Omit<Pin,'spki'>,
 open:()=>Promise<{db:Link;close():Promise<void>}>){
 must(!Object.hasOwn(input,'spki'),'server_key_required');
 const handoff=restrictedHandoff(),pin=Object.freeze({...input,spki:handoff.spki});
 await channel(proof,pin,true,true);
 const roles=await proof.query(loginSql(2),[pin.login,ids(pin)]);
 must(roles.rowCount===1,'observer_login_unverified');
 const delivery=await open();
 try{
   await verifyPair(delivery.db,proof,pin);
   let used=false;
   return Object.freeze({
     spki:pin.spki,
     async close(){used=true;await delivery.close()},
     async observe(approvedPlan:string,signalReady?:()=>Promise<void>){
       must(!used,'observer_spent');
       used=true;
       try{return await handoff.observe(delivery.db,proof,pin,approvedPlan,signalReady)}
       finally{await delivery.close()}
     }
   });
 }catch{
   await delivery.close();
   throw Error('restricted_pair_unverified');
 }
}

// A preauthenticated caller retains both sessions and owns their cleanup.
export async function prepareRestrictedHandoff(delivery:Link,proof:Link,input:Omit<Pin,'spki'>){
 must(proof!==delivery,'separate_sessions_required');
 const ready=await prepareBoundConnections(proof,input,async()=>({db:delivery,async close(){}}));
 return Object.freeze({spki:ready.spki,observe:ready.observe});
}

// Trusted host entry. The proof session must already be authenticated by
// the commissioned restricted process. Only its *separate* protected delivery
// supplier may be used here. The observer never receives an operator session.
import {channel} from './renewal-wire.review';
import {stagedService} from '../../artifacts/api-server/src/direct-review/stagedService';
import {privateDelivery} from './renewal-connection.review';
export async function connectRestrictedHandoff(
 proof:Link,input:Omit<Pin,'spki'>
){
 must(!Object.hasOwn(input,'spki'),'server_key_required');
 const scope=Object.freeze({...input});
 const env=process.env;
 const host='db.'+new URL(stagedService.authIssuer).hostname;
 must(scope.host===host&&env.RAILWAY_PROJECT_ID===stagedService.projectId&&
   env.RAILWAY_ENVIRONMENT_ID===stagedService.environmentId&&
   /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(env.RAILWAY_SERVICE_ID??'')&&
   env.RAILWAY_SERVICE_ID!==stagedService.serviceId&&
   env.STRATA_RENEWAL_RESTRICTED_HOST_ID===env.RAILWAY_SERVICE_ID&&
   env.STRATA_RENEWAL_RESTRICTED_HOST_ENABLED==='true'&&
   env.STRATA_MEMBER_READ_BUDGET==='experimental_v1'&&typeof env.STRATA_DATABASE_CA_CERT==='string'&&
   Object.hasOwn(env,'STRATA_RENEWAL_DELIVERY_PASSWORD'),
   'restricted_host_unavailable');
 const ca=env.STRATA_DATABASE_CA_CERT;
 return prepareBoundConnections(proof,scope,async()=>privateDelivery(
   {host,port:5432,ca,oid:scope.loginOid},
   async()=>process.env.STRATA_RENEWAL_DELIVERY_PASSWORD??''
 ));
}
