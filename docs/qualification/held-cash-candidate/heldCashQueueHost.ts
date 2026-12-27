// Private approval service only. The host never receives exchange keys, a
// database connection to the signer, or a browser-supplied account selector.
import {randomUUID} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import {setTimeout as wait} from 'node:timers/promises';
import type {Pool,PoolClient} from 'pg';
import type {IssuerScope} from '../../../artifacts/api-server/src/direct-review/config.ts';
import {isUser,isAccount,isDigest} from '../../../artifacts/api-server/src/lib/strata/directRoundingReviewEvidence.ts';
import type {Host} from './heldOwnerGate.ts';
import type {Session,CashRequest,CashReadback} from './heldStakeIssue.ts';

function check(v:unknown):asserts v{if(v!==true)throw Error('held_cash_queue_unavailable')}
function exact(v:unknown,names:string):asserts v is Record<string,unknown>{
 check(!!v&&typeof v==='object'&&Object.getPrototypeOf(v)===Object.prototype&&
   Object.keys(v).sort().join(',')===names.split(' ').sort().join(','));
}
const revision=(r:unknown):r is string=>typeof r==='string'&&/^[1-9]\d{0,18}$/.test(r)&&BigInt(r)<9223372036854775807n;
const gate='SELECT private.strata_held_cash_queue_v1($1::uuid,$2::jsonb,$3::uuid,$4::text,$5::jsonb) AS result';

export function heldCashQueueHost(db:Pick<Pool,'connect'>,scope:IssuerScope):Host{
 const b=scope.binding;
 // One owner per immutable custody scope. The queue can see a request for
 // 15s, but its reply is only visible for the first 5s after observation.
 // Keep only the dispatch boundary, never cash, consent or a session.
 let availableAt=0;
 const checkHost=()=>{
  check(Object.isFrozen(scope)&&Object.isFrozen(b)&&scope.runMode===true&&b.mode==='OWNER_ONLY'&&
   isUser(scope.custodyId)&&isDigest(b.issuerSourceDigest)&&/^[a-f0-9]{40}$/.test(b.issuerRevision)&&
   process.env.STRATA_DIRECT_HELD_CASH_SHA===b.issuerRevision&&process.env.RAILWAY_GIT_COMMIT_SHA===b.issuerRevision&&
   process.env.RAILWAY_SERVICE_ID===b.serviceId&&process.env.NODE_TLS_REJECT_UNAUTHORIZED!=='0');
 };
 checkHost();
 // The caller verifies the entire process role and ACL profile independently.
 const approved=async(c:PoolClient,current:IssuerScope)=>{
  checkHost();
  if(current!==scope)return false;
  const {rows}=await c.query(`SELECT session_user='strata_direct_review_service'
    AND current_user=session_user AND current_setting('role')='none'
    AND EXISTS(SELECT FROM pg_stat_ssl WHERE pid=pg_backend_pid() AND ssl)
    AND EXISTS(SELECT FROM pg_proc WHERE oid='private.strata_held_cash_queue_v1(uuid,jsonb,uuid,text,jsonb)'::regprocedure
       AND proowner='strata_direct_review_writer'::regrole AND prosecdef
       AND encode(sha256(convert_to(prosrc,'UTF8')),'hex')='7147cc7aad17402eb5c772a1457f60c69d95a5e085098188ef5a1cbd8dd1c059'
       AND has_function_privilege(session_user,oid,'EXECUTE')) AS ready`);
  return rows.length===1&&rows[0]?.ready===true;
 };
 // Wait before issuing a nonce or starting a new 3s admission window.
 // Never hold a connection, transaction or a signed snapshot while waiting.
 async function waitForQueue(s:Session){
  checkHost();
  // A short margin absorbs clock differences and early timer wakeups.
  const start=Date.now(),until=availableAt+100;
  check(s.custody===scope.custodyId&&s.sha===b.issuerRevision&&s.aal==='aal2'&&
    Number.isSafeInteger(s.expiresMs)&&s.expiresMs>Math.max(start,until)&&until-start<=15100);
  if(until>start)await wait(until-start);
  checkHost();
  const now=Date.now();
  check(now>=start&&now>=availableAt&&now<s.expiresMs);
 }
 async function collect(s:Session,r?:CashRequest){
  checkHost();
  const start=Date.now(),mono=performance.now(),at=r?.requestedAt??start;
  check(Object.isFrozen(s)&&isUser(s.subject)&&isAccount(s.account)&&s.aal==='aal2'&&isDigest(s.sessionDigest)&&
    s.sha===b.issuerRevision&&s.custody===scope.custodyId&&s.issuerDigest===b.issuerSourceDigest&&
    Number.isSafeInteger(s.expiresMs)&&Number.isSafeInteger(at)&&at<=start&&start-at<=3000&&
    (!r||(Object.isFrozen(r)&&r.owner===s.subject&&r.account===s.account&&r.sha===s.sha&&
      isUser(r.nonce)&&revision(r.priorRevision)&&isDigest(r.priorDigest)&&
      Number.isSafeInteger(r.deadline)&&r.deadline<=s.expiresMs)));
  const nonce=r?.nonce??randomUUID(),sessionDigest=s.sessionDigest;
  let deadline=Math.min(at+15000,r?.deadline??s.expiresMs);
  const live=()=>{
   checkHost();
   const now=Date.now(),elapsed=performance.now()-mono;
   check(now>=start&&now<deadline&&elapsed>=0&&start+elapsed<deadline);
   return now;
  };
  live();
  const c=await db.connect();
  let clean=false;
  try{
   const run=async(data:object)=>{
    live();
    const {rows}=await c.query(gate,[s.custody,JSON.stringify(b),s.subject,s.account,JSON.stringify(data)]);
    live();
    check(rows.length===1);
    return rows[0].result as unknown;
   };
   check(await approved(c,scope));
   // Every invocation autocommits independently. There is no open transaction
   // during the provider read and the request cannot be submitted twice.
   // Include uncertain submissions. A missing acknowledgement is not
   // permission to send another request while the first could be active.
   check(live()>=availableAt);
   availableAt=deadline;
   const ack=await run({action:r?'confirm':'preview',sessionDigest,nonce,requestedAt:at,deadline,
       priorRevision:r?.priorRevision??null,priorDigest:r?.priorDigest??null});
   exact(ack,'nonce pending deadline');
   check(ack.pending===true&&ack.nonce===nonce&&typeof ack.deadline==='number'&&
     Number.isSafeInteger(ack.deadline)&&ack.deadline<=deadline);
   deadline=ack.deadline;
   availableAt=deadline;
   for(;;){
    await wait(Math.max(1,Math.min(80,deadline-live())));
    const result=await run({action:'read',nonce,sessionDigest});
    if((result as {pending?:boolean}|null)?.pending===true){exact(result,'pending');continue}
    exact(result,'owner account sha nonce priorRevision accountRevision signedCashDigest signedAt cashMicros reservedMicros flat');
    const now=live();
    check(result.owner===s.subject&&result.account===s.account&&result.sha===s.sha&&result.nonce===nonce&&
     revision(result.priorRevision)&&(!r||result.priorRevision===r.priorRevision)&&
     result.accountRevision===String(BigInt(result.priorRevision)+1n)&&isDigest(result.signedCashDigest)&&
     result.signedCashDigest!==r?.priorDigest&&typeof result.signedAt==='number'&&Number.isSafeInteger(result.signedAt)&&
     result.signedAt>=at&&result.signedAt<=now&&now-result.signedAt<5000&&result.reservedMicros==='0'&&result.flat===true&&
     typeof result.cashMicros==='string'&&/^(0|[1-9]\d{0,18})$/.test(result.cashMicros));
    clean=true;return Object.freeze({...result}) as CashReadback;
   }
  }catch{throw Error('held_cash_queue_unavailable')}
  finally{c.release(!clean)}
 }
 return Object.freeze({
  approved,waitForQueue,refreshPreview:async(s:Session)=>{await collect(s)},
  refresh:async(s:Session,r:CashRequest)=>{check(!!r);return collect(s,r)}
 });
}
