// Passive transport for the stopped renewal pair. No approval, publication,
// account update, connection creation, notification or consumption capability.
import {channel,digest,must,authenticated,type Pin,type Link,type Challenge,type Observation} from './renewal-wire.review';

const singleAttempt=new WeakSet<object>();
async function open(db:Link,pin:Pin,plan:string,observer:boolean){
 must(digest(plan)&&!singleAttempt.has(db),'handoff_scope_or_reuse');
 singleAttempt.add(db);
 return channel(db,pin,observer);
}
async function pause(stop:number){
 must(performance.now()<stop,'handoff_timeout');
 await new Promise(resolve=>setTimeout(resolve,Math.min(75,stop-performance.now())));
}
// Call with the exact independently reviewed plan on the already-authenticated
// collector session. RLS additionally limits visibility to its own fresh rows.
export async function waitForChallenge(db:Link,input:Pin,plan:string,signalReady?:()=>Promise<void>){
 let waiting=signalReady;
 const pin=Object.freeze({...input}),stop=performance.now()+5000;
 const hash=await open(db,pin,plan,true);
 while(performance.now()<stop){
  const r=await db.query<{nonce:string;plan:string}>(`SELECT nonce,plan
   FROM private.renewal_challenge_v1
   WHERE login_name=session_user AND login_id=session_user::regrole::oid
   AND current_user=session_user AND current_setting('role')='none'
   AND current_setting('row_security')='on' AND spki=$1 AND pin=$2
   AND floor(extract(epoch FROM clock_timestamp())*1000)-created_ms BETWEEN 0 AND 5000 LIMIT 2`,
   [pin.spki,hash]);
  must(performance.now()<stop&&db.getTransactionStatus()==='I','handoff_timeout');
  if(waiting){
   // Prove the channel and an empty, scoped inbox before the operator spends
   // a challenge. A pre-existing row cannot be a response to our signal.
   must(r.rowCount===0&&r.rows.length===0,'unexpected_preexisting_challenge');
   await waiting();waiting=undefined;
   must(performance.now()<stop,'handoff_timeout');
  }
  if(r.rowCount!==0){
   must(r.rowCount===1&&r.rows.length===1&&r.rows[0]?.plan===plan&&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(r.rows[0].nonce),'ambiguous_challenge');
   return r.rows[0].nonce;
  }
  await pause(stop);
 }
 throw Error('handoff_timeout');
}
// Only report signed evidence availability. The independent operator must
// still perform the original lock, fresh scope verification and single claim.
export async function waitForObservation(db:Link,input:Pin,plan:string,nonce:string){
 const pin=Object.freeze({...input}),stop=performance.now()+5000;
 const hash=await open(db,pin,plan,false);
 while(performance.now()<stop){
  const r=await db.query<Challenge&Observation>(`SELECT c.*,o.observed_ms,o.history,o.snapshot,o.sig
   FROM private.renewal_challenge_v1 c LEFT JOIN private.renewal_observation_v1 o USING(nonce)
   WHERE c.nonce=$1 AND c.pin=$2 AND c.spki=$3 AND c.plan=$4 AND c.login_name=$5
   AND c.account=current_setting('strata.direct_review_account',true)
   AND c.plan=current_setting('strata.reviewed_renewal_digest',true)
   AND NOT EXISTS (SELECT 1 FROM private.renewal_claim_v1 l WHERE l.nonce=c.nonce)
   AND floor(extract(epoch FROM clock_timestamp())*1000)-c.created_ms BETWEEN 0 AND 5000
   AND (o.nonce IS NULL OR (o.observed_ms>=c.created_ms AND
    floor(extract(epoch FROM clock_timestamp())*1000)-o.observed_ms BETWEEN 0 AND 5000))`,
   [nonce,hash,pin.spki,plan,pin.login]);
  must(performance.now()<stop&&db.getTransactionStatus()==='I'&&r.rowCount===1&&r.rows.length===1,
    'handoff_absent_expired_or_claimed');
  const x=r.rows[0]!;
  if(x.sig!==null){
   must(x.nonce===nonce&&x.plan===plan&&authenticated(pin,x,x)&&performance.now()<stop,'handoff_unverified');
   return {kind:'OBSERVATION_AVAILABLE',authority:'NONE'} as const;
  }
  await pause(stop);
 }
 throw Error('handoff_timeout');
}
