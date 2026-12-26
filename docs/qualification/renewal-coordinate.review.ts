// Managed operator entry only. No listener, role changes, signer, or approval setter.
// The host authenticates the reviewer and scopes both direct sessions. Never expose
// the journal, pin, or these operations to a browser, a worker or the proof host.
import {previewConnectedHandoff,reviewStoppedRenewal,finishReviewedHandoff} from './renew-reconcile.review';
import {channel,type Link,type Pin} from './renewal-wire.review';
export * from './renew-reconcile.review';
export {openRenewalJournal} from './renewal-journal.review';

type Plan=Parameters<typeof previewConnectedHandoff>[1];
type Attempt=Readonly<{digest:string;operatorPid:number}>;
export type RenewalReference=Readonly<Attempt & {nonce:string}>;
// Both calls are create-only. Resolve true only after durable persistence.
// A lost acknowledgment at either step stops this attempt without retry.
export type ManagedRenewalJournal=Readonly<{
 reserve:(attempt:Attempt)=>Promise<boolean>;
 record:(ref:RenewalReference)=>Promise<boolean>;
}>;
const digest=(x:unknown):x is string=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x);
const nonce=(x:unknown):x is string=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(x);
const pid=(x:unknown):x is number=>typeof x==='number'&&Number.isSafeInteger(x)&&x>0;
function requireTrue(ok:unknown):asserts ok {if(ok!==true)throw Error('renewal_scope_refused')}

async function boundSession(db:Link,pin:Pin,approved:string){
 requireTrue(digest(approved));
 await channel(db,pin,false);
 const r=await db.query<{backend:number;account:string;approved:boolean}>(`SELECT pg_backend_pid() AS backend,
   current_setting('strata.direct_review_account',true) AS account,
   current_setting('strata.reviewed_renewal_digest',true)=$1 AS approved`,[approved]);
 const row=r.rows[0];
 requireTrue(r.rowCount===1&&r.rows.length===1&&!!row&&pid(row.backend)&&row.approved===true&&
   typeof row.account==='string'&&/^strata-account-[0-9a-f]{24}$/.test(row.account)&&db.getTransactionStatus()==='I');
 return row;
}

// Recovery consumes no challenge. An absent result never proves rollback.
// The trusted caller supplies the reference from the durable journal only.
export async function readBackStoppedRenewal(reader:Link,proposal:Plan,input:Pin,reference:RenewalReference){
 try{
   const ref=Object.freeze({...reference}),p=Object.freeze({...proposal}),pin=Object.freeze({...input});
   requireTrue(nonce(ref.nonce)&&pid(ref.operatorPid));
   const session=await boundSession(reader,pin,ref.digest);
   requireTrue(session.backend!==ref.operatorPid);
   const reply=await reviewStoppedRenewal(reader,p,pin,'readback',ref.nonce);
   requireTrue(reply.kind==='CONFIRMED_STOPPED'&&reply.authority==='NONE'&&reader.getTransactionStatus()==='I');
   return Object.freeze({kind:'CONFIRMED_STOPPED',authority:'NONE'} as const);
 }catch{throw Error('renewal_outcome_unconfirmed_read_back_only')}
}

export async function prepareStoppedRenewal(operator:Link,proposal:Plan,input:Pin){
 try{
   const pin=Object.freeze({...input}),p=Object.freeze({...proposal});
   const preview=await previewConnectedHandoff(operator,p,pin);
   requireTrue(preview.kind==='PREVIEW'&&digest(preview.digest)&&operator.getTransactionStatus()==='I');
   const plan=preview.digest;
   let used=false;
   return Object.freeze({
     kind:'PREVIEW' as const,digest:plan,authority:'NONE' as const,
     // A separate controlled review must bind both connections to this digest.
     // The authenticated proof host must already be listening for this plan.
     async run(reader:Link,reviewedDigest:string,journal:ManagedRenewalJournal){
       if(used)throw Error('renewal_attempt_spent');
       used=true;
       let rejection='renewal_approval_or_session_refused';
       let ref:RenewalReference;
       try{
         requireTrue(reader!==operator&&reviewedDigest===plan);
         const writer=await boundSession(operator,pin,plan);
         const other=await boundSession(reader,pin,plan);
         requireTrue(writer.backend!==other.backend&&writer.account===other.account);
         const attempt=Object.freeze({digest:plan,operatorPid:writer.backend});
         rejection='renewal_journal_unconfirmed_no_retry';
         requireTrue(await journal.reserve(attempt));
         rejection='renewal_challenge_unconfirmed_no_retry';
         const challenge=await reviewStoppedRenewal(operator,p,pin,'challenge');
         requireTrue(challenge.kind==='CHALLENGE'&&challenge.digest===plan&&nonce(challenge.nonce));
         ref=Object.freeze({...attempt,nonce:challenge.nonce});
         rejection='renewal_journal_unconfirmed_no_retry';
         requireTrue(await journal.record(ref));
       }catch{throw Error(rejection)}
       // A successful commit and a lost commit reply both require independent
       // verification. No second consume, challenge or signature is attempted.
       try{await finishReviewedHandoff(operator,p,pin,plan,ref.nonce)}catch{ /* readback only */ }
       return readBackStoppedRenewal(reader,p,pin,ref);
     }
   });
 }catch{throw Error('renewal_preview_refused')}
}
