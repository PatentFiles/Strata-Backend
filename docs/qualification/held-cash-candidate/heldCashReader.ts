// Separate, listener-free collector for the existing restricted signed reader.
// Never import this module from the approval service or the public API.
import type {Pool,PoolClient} from '@workspace/db';
import type {TLSSocket} from 'node:tls';
import {performance} from 'node:perf_hooks';
import {BUILD_PROVENANCE} from '../../../artifacts/api-server/src/lib/buildProvenance.ts';
import {digest} from '../../../artifacts/api-server/src/lib/v13-production/types.ts';
import {ProductionLedger,type Account} from '../../../artifacts/api-server/src/lib/v13-production/ledger.ts';
import {lockOwnedAccountPolicy} from '../../../artifacts/api-server/src/lib/strata/accountProductionSession.ts';
import {heldPolicyHash} from '../../../artifacts/api-server/src/lib/strata/ownerHoldToSettlement.ts';
import {ownerArmFence} from '../../../artifacts/api-server/src/lib/strata/ownerArmContext.ts';
import {isDigest,isUser} from '../../../artifacts/api-server/src/lib/strata/directRoundingReviewEvidence.ts';
import {readNeverPostedReleaseHistory} from '../../../artifacts/api-server/src/lib/strata/neverPostedReleaseHistory.ts';
import {accountingSettlements} from '../../../artifacts/api-server/src/lib/strata/retainedZeroFillOrderEvidence.ts';
import {
 inspectOwnerSignedExchangeReleaseProof,OWNER_SIGNED_PROOF_ACCOUNT_SQL,
 type MatchingCommissioningEvidence,type MaintenanceFlatEvidence
} from '../../../artifacts/api-server/src/lib/strata/ownerSignedExchangeReleaseProof.ts';
import {channel,check,pin,request,readback,type CashPin,type Request} from './heldCashHost.ts';

type Enrollment=CashPin&Readonly<{readerLogin:string;readerService:string;readerSourceDigest:string}>;
function attest(p:Enrollment){
 pin(p);
 const b=p.scope.binding,e=process.env,m=BUILD_PROVENANCE;
 check(!ownerArmFence()&&m?.dirty===false&&m.provenance==='git-at-build'&&m.executionAuthority==='NONE'&&
  m.revision===b.issuerRevision&&/^[a-f0-9]{40}$/.test(m.tree??'')&&isDigest(p.readerSourceDigest)&&
  m.sourceSha256===p.readerSourceDigest&&e.NODE_ENV==='production'&&e.RAILWAY_GIT_BRANCH==='main'&&
  e.RAILWAY_GIT_COMMIT_SHA===b.issuerRevision&&e.RAILWAY_PROJECT_ID===b.projectId&&e.RAILWAY_ENVIRONMENT_ID===b.environmentId&&
  isUser(p.readerService)&&p.readerService!==b.serviceId&&e.RAILWAY_SERVICE_ID===p.readerService&&
  /^[a-z_][a-z0-9_]{0,62}$/.test(p.readerLogin)&&p.readerLogin!=='strata_direct_review_service'&&
  e.NODE_TLS_REJECT_UNAUTHORIZED!=='0'&&e.STRATA_DIRECT_REVIEW_DB_PASSWORD===undefined&&
  ['LIVE_EXECUTION_ENABLED','V13_PRODUCTION_EXECUTION_ENABLED','FORWARD_TEST_PRODUCTION_WORKER_ENABLED']
   .every(k=>e[k]===undefined||e[k]==='false'));
}

// The proof reader is never the policy writer. Hold the existing account,
// policy, provider, credential and worker fence until the ledger commits.
const stateSql=`SELECT a.revision::text AS revision,a.evidence_digest AS prior,a.reconciled_at AS observed,
 a.cash_micros::text AS cash,a.xmin::text AS version,w.xmin::text AS lease,a.owner_control_epoch::text AS epoch,
 a.policy_id,a.commissioning_digest,a.initial_cash_micros::text AS basis
 FROM public.v13_production_account a
 JOIN public.v13_live_money_policy pol ON pol.id=a.policy_id AND pol.execution_account_id=a.id
  AND pol.state='APPROVED' AND pol.created_by=a.owner_user_id::text
  AND pol.entry_limit_source='DIRECT_CHAMPION_IOC_V2:SCOUT=520000:CONFIRM=530000:NATIVE_ZERO=1'
 JOIN private.kalshi_account_worker_lease w ON w.execution_account_id=a.id AND w.owner_user_id=a.owner_user_id
 JOIN public.financial_accounts f ON f.id=a.kalshi_connection_id AND f.user_id=a.owner_user_id AND f.provider='kalshi'
 JOIN private.provider_connections pc ON pc.id=w.provider_connection_id AND pc.financial_account_id=f.id
 JOIN private.kalshi_connection_credentials cred ON cred.provider_connection_id=pc.id AND cred.financial_account_id=f.id
  AND cred.owner_user_id=a.owner_user_id AND cred.key_fingerprint=a.key_fingerprint
  AND cred.role='restricted_execution' AND cred.revoked_at IS NULL AND cred.verified_at IS NOT NULL
  AND cred.verification_reason='credential_verified'
 JOIN pg_catalog.pg_roles login ON login.rolname=session_user
 WHERE session_user=$4 AND current_user=session_user AND login.rolcanlogin AND NOT login.rolsuper
  AND NOT login.rolbypassrls AND NOT login.rolcreaterole AND NOT login.rolreplication
  AND current_setting('row_security')='on' AND current_setting('session_replication_role')='origin'
  AND NOT pg_is_in_recovery() AND a.id=$1 AND a.owner_user_id=$2::uuid AND a.key_fingerprint=$3
  AND a.subaccount=1 AND a.exchange_index=2 AND a.commissioned AND a.kill_switch AND NOT a.execution_enabled
  AND a.owner_held_policy->>'name'='HOLD_TO_SETTLEMENT_V1' AND a.blocked_reason IS NULL
  AND a.cash_precision_verified AND a.reserved_micros=0 AND w.financial_account_id=f.id
  AND w.credential_fingerprint=a.key_fingerprint AND w.state='released' AND NOT w.arm_requested AND NOT w.account_kill
  AND NOT EXISTS (SELECT FROM private.strata_owner_arm_attempt ar WHERE ar.execution_account_id=a.id AND
    (ar.control_epoch>a.owner_control_epoch OR (ar.control_epoch=a.owner_control_epoch
      AND ar.state IN ('PREPARING','READY','STARTING','STARTED'))))`;

async function state(db:Pool|PoolClient,p:Enrollment,lock=false){
 const result=await db.query(stateSql+(lock?' FOR SHARE OF pol,f,pc,cred FOR UPDATE OF w':''),
  [p.account,p.owner,p.executionFingerprint,p.readerLogin]);
 check(result.rows.length===1);
 const a=result.rows[0]!;
 check(typeof a.revision==='string'&&/^[1-9]\d{0,18}$/.test(a.revision)&&typeof a.cash==='string');
 return a;
}
class HeldCashLedger extends ProductionLedger{
 readonly owner:string;
 constructor(db:Pool,p:Enrollment){super(db,p.account);this.owner=p.owner}
 override async verifyOwnerHeldPolicy(account:Account,tx?:PoolClient){
  check(!!tx&&account.id===this.accountId);
  const expected=heldPolicyHash(account,this.owner,this.owner);
  const policy=await lockOwnedAccountPolicy(tx!,account,this.owner);
  check(policy.policyHash===expected);
 }
}

async function observe(db:Pool,p:Enrollment,q:Request,live:()=>void){
 const before=await state(db,p);
 if(q.action==='confirm')check(before.revision===q.priorRevision&&before.prior===q.priorDigest);
 const full:MatchingCommissioningEvidence[]=[],flat:MaintenanceFlatEvidence[]=[];
 const start=Date.now(),mono=performance.now();
 live();
 const proof=await inspectOwnerSignedExchangeReleaseProof(q.owner,{
  db,captureCommissioningEvidence:x=>full.push(x),captureMaintenanceFlat:x=>flat.push(x)
 });
 live();
 check(proof.ok&&proof.readOnly&&proof.signedExchangeReadAttempted&&proof.authenticatedExchangeFlat&&
  proof.exchangeCashMatchesLedger&&proof.ordersSubmitted===false&&proof.tradingAuthorized===false&&
  proof.liveEligible===false&&proof.recordPersisted===false&&full.length===1&&flat.length===1);
 const e=full[0]!,f=flat[0]!,a=e.account,s=e.snapshot;
 check(!e.initialFundingCandidate&&a.id===p.account&&a.owner_id===p.owner&&a.key_fingerprint===p.executionFingerprint&&
   a.diagnostic_held===true&&a.commissioned===true&&a.execution_enabled===false&&a.kill_switch===true&&
   a.blocked_reason===null&&a.cash_precision_verified===true&&String(a.reserved_micros)==='0'&&
   f.ownerId===p.owner&&f.accountId===p.account&&f.fingerprint===p.executionFingerprint&&
   f.cashMicros===s.cashMicros&&s.cashMicros===before.cash&&f.historyDigest===e.historyDigest&&
   isDigest(f.historyDigest)&&f.snapshotDigest===digest(s)&&f.snapshotDigest!==before.prior&&
   s.authenticated&&s.complete&&s.cashExact&&!s.unexplainedCashActivity&&s.positions.length===0&&
   s.orders.every(o=>o.terminal===true)&&s.observedAtMs===f.observedAtMs&&
   proof.ok&&Date.parse(proof.observedAt)===s.observedAtMs&&s.observedAtMs>=start&&
   (before.observed===null||s.observedAtMs>before.observed.getTime()));
 const until=Math.min(q.deadline,s.observedAtMs+5000);
 const now=()=>{
  live();attest(p);
  const t=Date.now(),elapsed=performance.now()-mono;
  check(Number.isFinite(elapsed)&&elapsed>=0&&start+elapsed<until&&t>=s.observedAtMs&&t<until);
  return t;
 };
 const expected=readback(p,q,{owner:p.owner,account:p.account,sha:q.sha,nonce:q.nonce,priorRevision:before.revision,
  accountRevision:String(BigInt(before.revision)+1n),signedCashDigest:f.snapshotDigest,signedAt:s.observedAtMs,
  cashMicros:s.cashMicros,reservedMicros:'0',flat:true});
 const ledger=new HeldCashLedger(db,p);
 const history=async(tx:PoolClient)=>{
  const h=await readNeverPostedReleaseHistory(tx,p.account,true,{expiredExitOwnerId:p.owner,batchDischargeEvidence:true});
  check(h.historyDigest===e.historyDigest);
  return h;
 };
 const receipt=await ledger.reconcileHeld(s,before.revision,{
  deadlineMs:until,now,
  async lock(tx,account){
   const locked=await state(tx,p,true);
   check(digest(locked)===digest(before)&&account.id===p.account&&account.owner_user_id===p.owner&&
    account.owner_held_policy!=null&&account.revision===before.revision);
   const source=await tx.query(OWNER_SIGNED_PROOF_ACCOUNT_SQL,[p.owner]);
   check(source.rows.length===1&&source.rows[0].diagnostic_held===true&&source.rows[0].id===p.account&&
     digest(source.rows[0].hold_revision)===digest(a.hold_revision));
   const h=await history(tx);
   // Accounting-only archival evidence never enters the signed snapshot.
   const settlements=accountingSettlements(h,s);
   const events=[...s.fills.map(v=>['fill:'+v.id,digest(v)]),...settlements.map(v=>['settlement:'+v.id,digest(v)])];
   const stored=await tx.query(`SELECT event_id,kind,digest,payload,cash_delta_micros,pnl_micros FROM public.v13_production_event
    WHERE account_id=$1 ORDER BY event_id LIMIT 3001 FOR SHARE`,[p.account]);
   const actual=new Map(stored.rows.map(r=>[r.event_id,r]));
   check(stored.rows.length<3001&&actual.size===stored.rows.length&&actual.size===events.length&&
    new Set(events.map(v=>v[0])).size===actual.size&&events.every(([id,d])=>{
     const row=actual.get(id);return !!row&&row.digest===d&&digest(row.payload)===d;
    }));
   if(settlements!==s.settlements){
    // Preserve the exact additional accounting-only loss check from
    // commitCommissioningCashEvidence. Never retag it as a current settlement.
    const prior=actual.get('settlement:'+settlements[settlements.length-1]!.id);
    check(!!prior&&prior.kind==='SETTLEMENT'&&String(prior.cash_delta_micros)==='0'&&String(prior.pnl_micros)==='-1432200');
   }
   await ledger.assertConservation(tx,account);
   await ledger.finalAccountProof(tx,account,s,now(),Boolean(h.economicDischarges?.length));
  },
  async beforeCommit(tx,account){
   const after=await state(tx,p);
   check(after.revision===expected.accountRevision&&after.prior===expected.signedCashDigest&&
    after.observed?.getTime()===expected.signedAt&&after.cash===before.cash&&account.cash_micros===before.cash&&
    account.reserved_micros==='0'&&account.blocked_reason===null&&after.lease===before.lease&&
    after.basis===before.basis&&after.epoch===before.epoch&&after.policy_id===before.policy_id&&
    after.commissioning_digest===before.commissioning_digest);
   await history(tx);now();
  }
 });
 now();
 check(receipt.accountId===p.account&&isUser(receipt.observationId)&&isUser(receipt.receiptId)&&
  receipt.revision===expected.accountRevision&&isDigest(receipt.financialDigest)&&!receipt.holdOwnedPositionToSettlement);
 return expected;
}

// The managed reader supplies its separately approved pool and authenticated
// socket. A disconnect, refusal or unknown COMMIT never causes an automatic retry.
export function heldCashReader(db:Pool,p:Enrollment){
 attest(p);
 const seen=new Map<string,number>();
 let busy=false;
 return async(socket:TLSSocket)=>{
  try{
   await channel(socket,p,true,Math.min(Date.now()+15000,p.validUntil),async io=>{
    const q=request(p,await io.read());io.valid();attest(p);
    for(const [key,end] of seen)if(end<=Date.now())seen.delete(key);
    check(!busy&&seen.size<128&&!seen.has(q.nonce));
    busy=true;seen.set(q.nonce,q.deadline);
    try{
     const result=await observe(db,p,q,()=>{io.valid();request(p,q);attest(p)});
     await io.send(readback(p,q,result));
    }finally{busy=false}
   });
  }catch{throw Error('private_held_cash_unverified')}
 };
}
