// Existing Champion signer only. The enrollment host supplies the authenticated
// challenge and owns its one-use key. No HTTP input, order or approval route.
import {sign,type KeyObject} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import type {PoolClient} from 'pg';
import {BUILD_PROVENANCE} from '../buildProvenance';
import {prepareStoppedSignerProof,inspectOwnerSignedExchangeReleaseProof,OWNER_SIGNED_PROOF_ACCOUNT_SQL,
  type MaintenanceFlatEvidence} from './ownerSignedExchangeReleaseProof';
import {readNeverPostedReleaseHistory} from './neverPostedReleaseHistory';

export type SignerChallenge=Readonly<{
  nonce:string;plan:string;revision:string;deployment:string;account:string;owner:string;
  epoch:string;policy:string;stakeRevision:string;stakeCents:string;createdMs:string;scope:string;
}>;
const digest=/^[0-9a-f]{64}$/;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const git=/^[0-9a-f]{40}$/;
const positive=(s:string)=>/^[1-9][0-9]*$/.test(s)&&Number.isSafeInteger(Number(s));
const refused='stopped_signer_evidence_unavailable';
function requireTrue(ok:unknown):asserts ok {if(ok!==true)throw Error(refused)}

function runtime(c:Pick<SignerChallenge,'deployment'|'revision'>){
  const env=process.env,b=BUILD_PROVENANCE;
  requireTrue(env.NODE_ENV==='production'&&env.STRATA_EXECUTION_RUNTIME_ROLE==='CHAMPION'&&
    env.RAILWAY_PROJECT_ID==='e254aec8-5b93-4938-b344-1020d5f854b4'&&
    env.RAILWAY_ENVIRONMENT_ID==='76dec66a-693b-41b3-9a28-70278bad6a8f'&&
    env.RAILWAY_SERVICE_ID==='9a58fc83-23bb-470a-9b1d-4be1f7931348'&&
    env.RAILWAY_GIT_BRANCH==='main'&&env.RAILWAY_GIT_REPO_OWNER==='PatentFiles'&&
    env.RAILWAY_GIT_REPO_NAME==='Strata-Backend'&&env.RAILWAY_GIT_COMMIT_SHA===c.revision&&
    env.RAILWAY_DEPLOYMENT_ID===c.deployment&&b?.version==='STRATA_BUILD_V1'&&
    b.revision===c.revision&&b.dirty===false&&b.provenance==='git-at-build'&&
    git.test(b.tree??'')&&digest.test(b.sourceSha256)&&b.executionAuthority==='NONE'&&
    ['LIVE_EXECUTION_ENABLED','V13_PRODUCTION_EXECUTION_ENABLED','FORWARD_TEST_PRODUCTION_WORKER_ENABLED']
      .every(k=>env[k]==='false'));
}

// Both permissible saved configurations require a released worker. Compare xmin
// fences before and after signed reads, including a change that was later undone.
// Managed redemption independently validates the full private inventory hash.
const projection=`SELECT a.key_fingerprint AS fingerprint,a.cash_micros::text AS cash,
  jsonb_build_array(a.xmin::text,p.xmin::text,s.xmin::text,w.xmin::text,w.fencing_token)::text AS fence,
  floor(extract(epoch FROM clock_timestamp())*1000)::bigint::text AS db_ms
 FROM public.v13_production_account a
 JOIN public.v13_live_money_policy p ON p.id=a.policy_id AND p.execution_account_id=a.id
 JOIN public.strata_configured_stake s ON s.execution_account_id=a.id
 JOIN private.kalshi_account_worker_lease w ON w.execution_account_id=a.id AND w.owner_user_id=a.owner_user_id
 WHERE a.id=$1 AND a.owner_user_id=$2::uuid AND a.owner_control_epoch::text=$3
 AND p.policy_hash=$4 AND s.revision::text=$5 AND s.configured_stake_cents::text=$6
 AND a.commissioned AND a.subaccount=1 AND a.exchange_index=2 AND a.blocked_reason IS NULL
 AND a.cash_precision_verified AND a.cash_micros>=0 AND a.reconciled_at IS NOT NULL AND a.reserved_micros=0
 AND ((a.execution_enabled AND NOT a.kill_switch) OR (NOT a.execution_enabled AND a.kill_switch))
 AND a.owner_held_policy::jsonb=jsonb_build_object('name','HOLD_TO_SETTLEMENT_V1','ownerId',a.owner_user_id,
  'accountId',a.id,'policyId',a.policy_id,'policyHash',p.policy_hash)
 AND p.state='APPROVED' AND p.created_by=a.owner_user_id::text AND p.approved_by=a.owner_user_id::text
 AND p.entry_limit_source='DIRECT_CHAMPION_IOC_V2:SCOUT=520000:CONFIRM=530000:NATIVE_ZERO=1'
 AND p.max_entry_stake_cents=s.configured_stake_cents AND p.max_entry_all_in_cents=s.configured_stake_cents
 AND w.state='released' AND NOT w.arm_requested AND NOT w.account_kill AND w.released_at IS NOT NULL
 AND w.fencing_token>0 AND w.financial_account_id=a.kalshi_connection_id AND w.credential_fingerprint=a.key_fingerprint
 AND NOT EXISTS(SELECT FROM private.strata_owner_arm_attempt r WHERE r.execution_account_id=a.id
  AND (r.control_epoch>a.owner_control_epoch OR (r.control_epoch=a.owner_control_epoch
      AND r.state IN ('PREPARING','READY','STARTING','STARTED'))))
 AND current_user=session_user AND current_setting('role')='none' AND current_setting('row_security')='on'
 AND current_setting('session_replication_role')='origin' AND NOT pg_is_in_recovery()
 AND pg_has_role(session_user,'strata_api_runtime','USAGE') AND session_user ~ '^strata_api_login_[0-9]{8}$'
 AND EXISTS(SELECT FROM pg_stat_ssl WHERE pid=pg_backend_pid() AND ssl) LIMIT 2`;

export type SignerPreparation=Omit<SignerChallenge,'nonce'>;
type Prepared=Readonly<{fingerprint:string;cash:string;fence:string;
  inspect:Awaited<ReturnType<typeof prepareStoppedSignerProof>>}>;

// One in-memory handle for one immutable proposal on this particular login.
// Preparation never acquires signing material or samples an exchange balance.
export async function prepareStoppedEvidence(input:SignerPreparation,db:PoolClient){
  const p=Object.freeze({...input});
  const fields=['deployment','revision','account','owner','epoch','policy','stakeRevision','stakeCents','plan','scope'] as const;
  requireTrue(fields.every(k=>typeof p[k]==='string')&&uuid.test(p.deployment)&&uuid.test(p.owner)&&
    git.test(p.revision)&&/^strata-account-[0-9a-f]{24}$/.test(p.account)&&
    [p.plan,p.policy,p.scope].every(s=>digest.test(s))&&typeof p.createdMs==='string'&&
    [p.createdMs,p.epoch,p.stakeRevision,p.stakeCents].every(positive)&&db.getTransactionStatus()==='I');
  const created=Number(p.createdMs),start=Date.now(),mono=performance.now();
  const current=()=>{
    runtime(p);
    const now=Date.now();
    requireTrue(start>=created&&now>=start&&now-created<20000&&performance.now()-mono<20000-(start-created));
  };
  current();
  const prior=await db.query(projection,[p.account,p.owner,p.epoch,p.policy,p.stakeRevision,p.stakeCents]);
  const row=prior.rows[0];
  requireTrue(prior.rows.length===1&&row&&typeof row.fingerprint==='string'&&digest.test(row.fingerprint)&&
    typeof row.cash==='string'&&/^(0|[1-9][0-9]*)$/.test(row.cash)&&typeof row.fence==='string'&&!!row.fence&&
    Number.isSafeInteger(Number(row.db_ms))&&Number(row.db_ms)>=created&&Number(row.db_ms)<created+20000);
  const {fingerprint,cash,fence}=row;
  const inspect=await prepareStoppedSignerProof(p.owner,db,{account:p.account,fingerprint,cash});
  // The dedicated signer session is distinct from the shared pool used for
  // balance admission. Establish one connection before READY, without reading
  // an account, reserving quota, or holding a checkout through the challenge.
  // A failed probe cannot mark this preparation ready. All admission, binding,
  // authenticated reads and locks still run after a real challenge.
  current();
  const {pool}=await import('@workspace/db');
  current();
  const probe=await pool.query('SELECT 1 AS ready');
  requireTrue(probe.rows.length===1&&probe.rows[0]?.ready===1);
  const prepared=Object.freeze({fingerprint,cash,fence,inspect});
  current();
  requireTrue(db.getTransactionStatus()==='I');
  const finished=Date.now();
  let used=false;
  return async (c:SignerChallenge,key:KeyObject)=>{
    requireTrue(!used);
    used=true;
    current();
    requireTrue(fields.every(k=>c[k]===p[k])&&Number(c.createdMs)>=finished);
    return await collect(c,db,key,prepared);
  };
}

export async function collectStoppedEvidence(input:SignerChallenge,db:PoolClient,key:KeyObject){
  return collect(input,db,key);
}

async function collect(input:SignerChallenge,db:PoolClient,key:KeyObject,prepared?:Prepared){
  let transaction=false;
  try{
    const c=Object.freeze({...input});
    requireTrue([c.nonce,c.plan,c.revision,c.deployment,c.account,c.owner,c.epoch,c.policy,c.stakeRevision,
      c.stakeCents,c.createdMs,c.scope].every(v=>typeof v==='string')&&
      uuid.test(c.nonce)&&uuid.test(c.owner)&&uuid.test(c.deployment)&&git.test(c.revision)&&
      /^strata-account-[0-9a-f]{24}$/.test(c.account)&&[c.plan,c.policy,c.scope].every(x=>digest.test(x))&&
      [c.createdMs,c.stakeRevision,c.stakeCents,c.epoch].every(positive)&&
      key.type==='private'&&key.asymmetricKeyType==='ed25519'&&db.getTransactionStatus()==='I');
    const birth=Number(c.createdMs),start=Date.now(),end=performance.now()+5000-(start-birth);
    const fresh=(n:number)=>Number.isSafeInteger(n)&&n>=birth&&n-birth<=5000;
    function checkTime(){
      runtime(c);
      const now=Date.now();
      requireTrue(fresh(now)&&now>=start&&performance.now()<=end);
    }
    async function read(){
      checkTime();
      const r=await db.query(projection,[c.account,c.owner,c.epoch,c.policy,c.stakeRevision,c.stakeCents]);
      const row=r.rows[0];
      requireTrue(r.rows.length===1&&row&&typeof row.fingerprint==='string'&&digest.test(row.fingerprint)&&
        typeof row.cash==='string'&&/^(0|[1-9][0-9]*)$/.test(row.cash)&&typeof row.fence==='string'&&
        !!row.fence&&fresh(Number(row.db_ms)));
      return row;
    }
    const prior=await read();
    if(prepared)requireTrue(prior.fingerprint===prepared.fingerprint&&prior.cash===prepared.cash&&prior.fence===prepared.fence);
    // The normal diagnostic resolves by owner. Fail before material selection
    // if its resolved execution account changed or the signer was replaced.
    const scoped={async query(sql:string,params?:unknown[]){
      checkTime();
      const r=await db.query(sql,params);
      if(sql===OWNER_SIGNED_PROOF_ACCOUNT_SQL){
        const a=r.rows[0];
        requireTrue(r.rows.length===1&&a?.id===c.account&&a.owner_id===c.owner&&
          a.key_fingerprint===prior.fingerprint&&String(a.cash_micros)===prior.cash);
      }
      return r;
    }};
    const captured:MaintenanceFlatEvidence[]=[];
    const proof=prepared?await prepared.inspect(c.owner,db,row=>{captured.push(row)}):await inspectOwnerSignedExchangeReleaseProof(c.owner,{db:scoped,
      captureMaintenanceFlat:row=>captured.push(row)});
    const e=captured[0];
    requireTrue(proof.ok&&proof.signedExchangeReadAttempted===true&&proof.authenticatedExchangeFlat===true&&
      proof.exchangeCashMatchesLedger===true&&proof.readOnly===true&&proof.recordPersisted===false&&
      proof.tradingAuthorized===false&&proof.ordersSubmitted===false&&proof.liveEligible===false&&
      captured.length===1&&!!e&&e.accountId===c.account&&e.ownerId===c.owner&&e.fingerprint===prior.fingerprint&&
      e.cashMicros===prior.cash&&fresh(e.observedAtMs)&&e.observedAtMs>=start&&e.observedAtMs<=Date.now()&&
      e.observedAtMs===Date.parse(proof.observedAt)&&digest.test(e.historyDigest)&&digest.test(e.snapshotDigest));
    checkTime();
    // No database lock spans exchange I/O. Keep the final locked read bounded
    // and always roll it back before returning any evidence.
    requireTrue(db.getTransactionStatus()==='I');
    await db.query('BEGIN ISOLATION LEVEL READ COMMITTED');
    transaction=true;
    await db.query("SET LOCAL lock_timeout='200ms'; SET LOCAL statement_timeout='1200ms'; SET LOCAL transaction_timeout='1800ms'");
    const financial=await readNeverPostedReleaseHistory(db,c.account,true,{expiredExitOwnerId:c.owner,batchDischargeEvidence:true});
    requireTrue(financial.historyDigest===e.historyDigest);
    const final=await read();
    requireTrue(final.fence===prior.fence&&final.cash===prior.cash&&final.fingerprint===prior.fingerprint&&
      Number(final.db_ms)>=Number(prior.db_ms)&&Number(final.db_ms)>=e.observedAtMs);
    await db.query('ROLLBACK');
    transaction=false;
    requireTrue(db.getTransactionStatus()==='I');
    checkTime();
    const observed=String(e.observedAtMs),history=e.historyDigest,snapshot=e.snapshotDigest;
    const bytes=Buffer.from(JSON.stringify(['STRATA_OWNER_FLAT_V1',c.nonce,c.plan,c.revision,c.deployment,c.scope,
      observed,history,snapshot]));
    const signature=sign(null,bytes,key).toString('hex');
    checkTime();
    return Object.freeze({observed,history,snapshot,signature});
  }catch{
    if(transaction)try{await db.query('ROLLBACK')}catch{/* Host discards a failed client. */}
    throw Error(refused);
  }
}
