import {verifyChampionCashEvents} from './championArchivedLoss';
// Account-only collector on an existing authenticated signer connection.
// Empty NOTIFY signals are hints. Only a committed scoped request can trigger a read.
import type {Pool,PoolClient} from '@workspace/db';
import {performance} from 'node:perf_hooks';
import {BUILD_PROVENANCE} from '../buildProvenance';
import {digest} from '../v13-production/types';
import {ProductionLedger,type Account} from '../v13-production/ledger';
import {lockOwnedAccountPolicy} from './accountProductionSession';
import {heldPolicyHash} from './ownerHoldToSettlement';
import {ownerArmFence} from './ownerArmContext';
import {isAccount,isDigest,isUser} from './directRoundingReviewEvidence';
import {readNeverPostedReleaseHistory} from './neverPostedReleaseHistory';
import {accountingSettlements} from './retainedZeroFillOrderEvidence';
import {
 prepareStoppedSignerProof,OWNER_SIGNED_PROOF_ACCOUNT_SQL,
 type MatchingCommissioningEvidence,type MaintenanceFlatEvidence
} from './ownerSignedExchangeReleaseProof';

type Enrollment=Readonly<{owner:string;account:string;executionFingerprint:string;readerLogin:string}>;
type Request=Readonly<{owner:string;sha:string;nonce:string;deadline:number;action:'preview'|'confirm';
 priorRevision:string|null;priorDigest:string|null}>;
function check(v:unknown):asserts v{if(v!==true)throw Error('held_cash_reader_refused')}
function authority(){
 const b=BUILD_PROVENANCE,e=process.env;
 check(!ownerArmFence()&&e.NODE_ENV==='production'&&e.STRATA_EXECUTION_RUNTIME_ROLE==='CHAMPION'&&
  e.RAILWAY_PROJECT_ID==='e254aec8-5b93-4938-b344-1020d5f854b4'&&
  e.RAILWAY_ENVIRONMENT_ID==='76dec66a-693b-41b3-9a28-70278bad6a8f'&&
  e.RAILWAY_SERVICE_ID==='9a58fc83-23bb-470a-9b1d-4be1f7931348'&&
  e.RAILWAY_GIT_REPO_OWNER==='PatentFiles'&&e.RAILWAY_GIT_REPO_NAME==='Strata-Backend'&&
  e.RAILWAY_GIT_BRANCH==='main'&&b?.dirty===false&&b.provenance==='git-at-build'&&
  b.executionAuthority==='NONE'&&/^[a-f0-9]{40}$/.test(b.revision??'')&&
  /^[a-f0-9]{40}$/.test(b.tree??'')&&isDigest(b.sourceSha256)&&
  b.revision===e.RAILWAY_GIT_COMMIT_SHA&&e.STRATA_DIRECT_HELD_CASH_SHA===b.revision&&
  isUser(e.RAILWAY_DEPLOYMENT_ID)&&e.NODE_TLS_REJECT_UNAUTHORIZED!=='0'&&
  e.STRATA_DIRECT_REVIEW_DB_PASSWORD===undefined&&
  ['LIVE_EXECUTION_ENABLED','V13_PRODUCTION_EXECUTION_ENABLED','FORWARD_TEST_PRODUCTION_WORKER_ENABLED']
    .every(k=>e[k]==='false'));
 return {revision:b.revision!,deployment:e.RAILWAY_DEPLOYMENT_ID};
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

type Step=(stage:string)=>void;
async function observe(db:Pool,p:Enrollment,q:Request,live:()=>void,step:Step){
 step('account');
 const before=await state(db,p);
 if(q.action==='confirm')check(before.revision===q.priorRevision&&before.prior===q.priorDigest);
 const full:MatchingCommissioningEvidence[]=[],flat:MaintenanceFlatEvidence[]=[];
 live();
 step('prepare_history');
 const heldIntentScope=Object.freeze({});
 const collect=await prepareStoppedSignerProof(p.owner,db,{account:p.account,fingerprint:p.executionFingerprint,cash:before.cash},heldIntentScope);
 live();
 const start=Date.now(),mono=performance.now();
 step('signed_read');
 const proof=await collect(q.owner,db,x=>flat.push(x),x=>full.push(x));
 // Fixed diagnostic labels only. Never log a thrown message, account or payload.
 if(!proof.ok){
  const safe=['authenticated_exchange_kalshi_read_failed','authenticated_exchange_kalshi_read_network_unavailable',
   'authenticated_exchange_kalshi_read_rate_limited','authenticated_exchange_read_unavailable',
   'personal_exchange_history_unreconciled','financial_history_changed_during_signed_diagnostic',
   'signed_diagnostic_final_hold_unavailable','account_changed_during_signed_diagnostic'];
  step(safe.includes(proof.reason)?proof.reason:'proof_declined');
 }else step(!proof.authenticatedExchangeFlat?'flatness':!proof.exchangeCashMatchesLedger?'cash_mismatch':
  flat.length!==1||full.length!==1?'capture_missing':'evidence');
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
  live();
  const t=Date.now(),elapsed=performance.now()-mono;
  check(Number.isFinite(elapsed)&&elapsed>=0&&start+elapsed<until&&t>=s.observedAtMs&&t<until);
  return t;
 };
 const expected=Object.freeze({owner:p.owner,account:p.account,sha:q.sha,nonce:q.nonce,priorRevision:before.revision,
  accountRevision:String(BigInt(before.revision)+1n),signedCashDigest:f.snapshotDigest,signedAt:s.observedAtMs,
  cashMicros:s.cashMicros,reservedMicros:'0',flat:true});
 const ledger=new HeldCashLedger(db,p);
 const history=async(tx:PoolClient)=>{
  const h=await readNeverPostedReleaseHistory(tx,p.account,true,{expiredExitOwnerId:p.owner,batchDischargeEvidence:true,heldIntentScope});
  check(h.historyDigest===e.historyDigest);
  return h;
 };
 step('ledger');
 const receipt=await ledger.reconcileHeld(s,before.revision,{
  deadlineMs:until,now,
  async lock(tx,account){
   step('lock');
   const locked=await state(tx,p,true);
   check(digest(locked)===digest(before)&&account.id===p.account&&account.owner_user_id===p.owner&&
    account.owner_held_policy!=null&&account.revision===before.revision);
   const source=await tx.query(OWNER_SIGNED_PROOF_ACCOUNT_SQL,[p.owner]);
   check(source.rows.length===1&&source.rows[0].diagnostic_held===true&&source.rows[0].id===p.account&&
     digest(source.rows[0].hold_revision)===digest(a.hold_revision));
   step('locked_history');
   const h=await history(tx);
   // Accounting-only archival evidence never enters the signed snapshot.
   step('accounting');
   const settlements=accountingSettlements(h,s);
   if(settlements!==s.settlements){
    // Preserve the exact additional accounting-only loss check from
    // commitCommissioningCashEvidence. Never retag it as a current settlement.
    const loss=settlements[settlements.length-1]!;
    const prior=(await tx.query(`SELECT kind,digest,payload,cash_delta_micros,pnl_micros FROM public.v13_production_event
     WHERE account_id=$1 AND event_id=$2 AND kind='SETTLEMENT' FOR SHARE`,[p.account,'settlement:'+loss.id])).rows;
    check(prior.length===1&&prior[0].digest===digest(loss)&&digest(prior[0].payload)===digest(loss));
    check(prior[0].kind==='SETTLEMENT'&&String(prior[0].cash_delta_micros)==='0'&&String(prior[0].pnl_micros)==='-1432200');
   }
   const refs=h.retainedZeroFillOrders;
   if(process.env.STRATA_EXECUTION_RUNTIME_ROLE==='CHAMPION'&&refs&&refs.length>=2){
    await verifyChampionCashEvents(tx,p.owner,p.account,refs,s,settlements,e.feeds.historicalCoverageComplete===true,now);
   }else{
    const events=[...s.fills.map(v=>['fill:'+v.id,digest(v)]),...settlements.map(v=>['settlement:'+v.id,digest(v)])];
    const stored=await tx.query(`SELECT event_id,kind,digest,payload,cash_delta_micros,pnl_micros FROM public.v13_production_event
     WHERE account_id=$1 ORDER BY event_id LIMIT 3001 FOR SHARE`,[p.account]);
    const actual=new Map(stored.rows.map(r=>[r.event_id,r]));
    check(stored.rows.length<3001&&actual.size===stored.rows.length&&actual.size===events.length&&
     new Set(events.map(v=>v[0])).size===actual.size&&events.every(([id,d])=>{
      const row=actual.get(id);return !!row&&row.digest===d&&digest(row.payload)===d;
     }));
   }
   await ledger.assertConservation(tx,account);
   await ledger.finalAccountProof(tx,account,s,now(),Boolean(h.economicDischarges?.length));
   step('reconcile');
  },
  async beforeCommit(tx,account){
   step('readback');
   const after=await state(tx,p);
   check(after.revision===expected.accountRevision&&after.prior===expected.signedCashDigest&&
    after.observed?.getTime()===expected.signedAt&&after.cash===before.cash&&account.cash_micros===before.cash&&
    account.reserved_micros==='0'&&account.blocked_reason===null&&after.lease===before.lease&&
    after.basis===before.basis&&after.epoch===before.epoch&&after.policy_id===before.policy_id&&
    after.commissioning_digest===before.commissioning_digest);
   await history(tx);now();step('commit');
  }
 });
 now();
 check(receipt.accountId===p.account&&isUser(receipt.observationId)&&isUser(receipt.receiptId)&&
  receipt.revision===expected.accountRevision&&isDigest(receipt.financialDigest)&&!receipt.holdOwnedPositionToSettlement);
 return expected;
}


const login='strata_api_login_20261125';
const readiness=`SELECT session_user=current_user AND current_setting('role')='none'
 AND session_user='strata_api_login_20261125' AND session_user::regrole::oid=35527
 AND current_database()='postgres' AND current_setting('row_security')='on'
 AND current_setting('session_replication_role')='origin' AND NOT pg_is_in_recovery()
 AND EXISTS(SELECT FROM pg_stat_ssl WHERE pid=pg_backend_pid() AND ssl)
 AND pg_has_role(session_user,'strata_api_runtime','USAGE')
 AND NOT has_any_column_privilege(session_user,'private.strata_direct_review_custody_v1','INSERT,UPDATE')
 AND NOT has_any_column_privilege(session_user,'private.strata_held_cash_request_v1','INSERT,UPDATE')
 AND NOT has_column_privilege(session_user,'private.strata_held_cash_request_v1','session_digest','SELECT')
 AND NOT has_any_column_privilege(session_user,'private.strata_held_cash_claim_v1','UPDATE')
 AND NOT has_any_column_privilege(session_user,'private.strata_held_cash_reply_v1','SELECT,UPDATE')
 AND has_column_privilege(session_user,'private.strata_held_cash_reply_v1','nonce','INSERT')
 AND NOT has_function_privilege(session_user,'private.strata_held_cash_queue_v1(uuid,jsonb,uuid,text,jsonb)','EXECUTE')
 AND NOT has_function_privilege(session_user,'private.strata_held_stake_gate_v1(uuid,jsonb,uuid,text,jsonb)','EXECUTE')
 AND EXISTS(SELECT FROM pg_proc WHERE oid='private.strata_held_cash_queue_v1(uuid,jsonb,uuid,text,jsonb)'::regprocedure
   AND proowner='strata_direct_review_writer'::regrole AND prosecdef
   AND encode(sha256(convert_to(prosrc,'UTF8')),'hex')='7147cc7aad17402eb5c772a1457f60c69d95a5e085098188ef5a1cbd8dd1c059')
 AS ready`;
// Unique claims are durable before the provider read. Do not recycle a claim,
// including when a process dies or a transaction acknowledgement is lost.
const claim=`WITH pending AS MATERIALIZED (
 SELECT q.nonce,q.custody,q.subject,q.account,q.issuer_sha,q.issuer_source,q.fingerprint,q.phase,
 q.prior_revision::text,q.prior_digest,q.request_ms::text,q.deadline_ms::text
 FROM private.strata_held_cash_request_v1 q WHERE q.issuer_sha=$1
 AND floor(extract(epoch FROM clock_timestamp())*1000) BETWEEN q.request_ms AND q.deadline_ms-1
 AND NOT EXISTS(SELECT FROM private.strata_held_cash_claim_v1 c WHERE c.nonce=q.nonce)
 ORDER BY q.request_ms,q.nonce LIMIT 1
), claimed AS (
 INSERT INTO private.strata_held_cash_claim_v1(nonce,deployment)
 SELECT nonce,$2::uuid FROM pending RETURNING nonce
) SELECT p.* FROM pending p JOIN claimed c USING(nonce)`;

export async function startHeldCashQueue(open:()=>Pool):Promise<{close:()=>Promise<void>}>{
 const pin=authority(),pool=open();
 let closed=false,closing:Promise<void>|undefined,active:Promise<void>|undefined,pending=false;
 let subscriber:PoolClient|undefined,connecting:Promise<void>|undefined;
 let timer:ReturnType<typeof setTimeout>|undefined,ready=false,lost=false;
 const checkPin=()=>{
  const p=authority();
  check(!closed&&!lost&&p.revision===pin.revision&&p.deployment===pin.deployment);
 };
 const serve=async(c:PoolClient,step:Step)=>{
  checkPin();
  const {rows}=await c.query(claim,[pin.revision,pin.deployment]);
  if(rows.length===0)return;
  check(rows.length===1&&c.getTransactionStatus()==='I');
  const row=rows[0]!,asked=Number(row.request_ms),deadline=Number(row.deadline_ms);
  check(isUser(row.nonce)&&isUser(row.custody)&&isUser(row.subject)&&isAccount(row.account)&&
   row.issuer_sha===pin.revision&&isDigest(row.issuer_source)&&isDigest(row.fingerprint)&&
   Number.isSafeInteger(asked)&&Number.isSafeInteger(deadline)&&deadline>asked&&deadline-asked<=15000&&
   ((row.phase==='preview'&&row.prior_revision===null&&row.prior_digest===null)||
    (row.phase==='confirm'&&typeof row.prior_revision==='string'&&/^[1-9]\d{0,18}$/.test(row.prior_revision)&&isDigest(row.prior_digest))));
  const started=Date.now(),mono=performance.now();
  const live=()=>{
   checkPin();
   const t=Date.now(),elapsed=performance.now()-mono;
   check(started>=asked&&t>=started&&t<deadline&&elapsed>=0&&started+elapsed<deadline);
  };
  live();
  const p:Enrollment={account:row.account,owner:row.subject,executionFingerprint:row.fingerprint,readerLogin:login};
  const result=await observe(pool,p,{action:row.phase,nonce:row.nonce,sha:pin.revision,owner:p.owner,
     priorRevision:row.prior_revision,priorDigest:row.prior_digest,deadline},live,step);
  step('delivery');
  live();
  const out=await c.query(`INSERT INTO private.strata_held_cash_reply_v1
    (nonce,prior_revision,account_revision,observed_ms,cash_digest,cash_micros)
    VALUES ($1,$2,$3,$4,$5,$6)`,
    [row.nonce,result.priorRevision,result.accountRevision,result.signedAt,result.signedCashDigest,result.cashMicros]);
  check(out.rowCount===1&&c.getTransactionStatus()==='I');
  console.info(JSON.stringify({event:'held_cash_answered',phase:row.phase,execution:'NONE'}));
 };
 // NOTIFY is only a latency hint. Check the same committed queue after
 // LISTEN and while idle. No account selector or provider retry lives here.
 const scan=()=>{
  if(closed||lost||!ready||!subscriber)return;
  pending=true;
  if(active)return;
  const c=subscriber;
  active=(async()=>{
   while(pending&&!closed&&!lost){
    pending=false;
    let stage='claim';
    const start=performance.now();
    try{await serve(c,value=>{stage=value})}
    catch{console.warn(JSON.stringify({event:'held_cash_request_unavailable',stage,
      elapsedMs:Math.round(performance.now()-start),execution:'NONE'}))}
   }
  })().finally(()=>{
   active=undefined;
   if(pending)scan();
  });
 };
 const wake=(m:{channel:string;payload?:string})=>{
  if(m.channel==='strata_held_cash_v1'&&!m.payload)scan();
 };
 const schedule=()=>{
  if(closed||lost||!ready)return;
  timer=setTimeout(()=>{
   if(!active)scan();
   schedule();
  },3000);
  timer.unref();
 };
 const discard=()=>{
  ready=false;
  const c=subscriber;
  subscriber=undefined;
  if(!c)return;
  c.off('notification',wake);
  c.off('error',failed);
  c.off('end',failed);
  c.release(true);
 };
 const close=()=>{
  closed=true;
  clearTimeout(timer);
  return closing??=(async()=>{
   await connecting?.catch(()=>{});
   await active;
   discard();
   await pool.end();
  })();
 };
 const failed=()=>{
  if(closed||lost)return;
  lost=true;
  pending=false;
  clearTimeout(timer);
  console.warn(JSON.stringify({event:'held_cash_disconnected',execution:'NONE'}));
  // A previously verified connection may be replaced. Never retry a
  // failed login or readiness check, or recycle a committed claim.
  if(!ready)return;
  ready=false;
  timer=setTimeout(()=>{
   connecting=(async()=>{
    await active;
    if(closed)return;
    discard();
    await subscribe();
   })();
   void connecting.catch(()=>{
    console.error(JSON.stringify({event:'held_cash_reconnect_refused',execution:'NONE'}));
    void close().catch(()=>{});
   });
  },2000);
  timer.unref();
 };
 const subscribe=async()=>{
  lost=false;
  checkPin();
  const c=subscriber=await pool.connect();
  c.on('error',failed);
  c.on('end',failed);
  checkPin();
  const verified=await c.query(readiness);
  check(verified.rowCount===1&&verified.rows[0]?.ready===true);
  await c.query("SELECT set_config('application_name',$1,false)",['strata-cash:'+pin.deployment]);
  checkPin();
  c.on('notification',wake);
  await c.query('LISTEN strata_held_cash_v1');
  checkPin();
  ready=true;
  schedule();
  console.info(JSON.stringify({event:'held_cash_ready',...pin,execution:'NONE'}));
 };
 try{
  await subscribe();
  return Object.freeze({close});
 }catch{
  await close().catch(()=>{});
  throw Error('held_cash_reader_unavailable');
 }
}
