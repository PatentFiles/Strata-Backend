import {type Pool,type PoolClient} from '@workspace/db';
import {digest} from '../v13-production/types';
import {inspectOwnerSignedExchangeReleaseProof,type MaintenanceFlatEvidence} from './ownerSignedExchangeReleaseProof';
import {readNeverPostedReleaseHistory} from './neverPostedReleaseHistory';

/** Operator-only, disable-only preparation for an already authorized migration.
 * No HTTP route imports this module. It never issues an owner consent, enables
 * execution, alters a financial field, changes a bot selection or sends money.
 * An open platform PIN remains in force throughout and after this operation.
 */
export const PRICING_PREPARATION_KIND='OPERATOR_STOPPED_PRICING_PREPARATION_V1';
type Row={account:Record<string,unknown>;lease:Record<string,unknown>;money_hash:string;lease_hash:string};
type Scope={release:string;window:string;request:string;operator:string;accounts:string[]};
type ReadSigned=(owner:string)=>Promise<MaintenanceFlatEvidence|null>;
const SHA=/^[a-f0-9]{40}$/,UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
function proof(value:unknown,why:string):asserts value{if(!value)throw Error(why);}
const censusSql=`SELECT to_jsonb(a)||jsonb_build_object('cash_micros',a.cash_micros::text,'reserved_micros',a.reserved_micros::text) AS account,to_jsonb(w) AS lease, encode(sha256(convert_to((to_jsonb(a)-ARRAY['execution_enabled','kill_switch','owner_control_epoch','revision'])::text,'UTF8')),'hex') AS money_hash,encode(sha256(convert_to((to_jsonb(w)-'fencing_token')::text,'UTF8')),'hex') AS lease_hash
 FROM public.v13_production_account a LEFT JOIN private.kalshi_account_worker_lease w
 ON w.execution_account_id=a.id AND w.owner_user_id=a.owner_user_id
 WHERE a.owner_user_id IS NOT NULL ORDER BY a.id`;
const snapshot=(rows:Row[])=>digest(rows);
const ids=(rows:Row[])=>rows.map(r=>String(r.account.id)).sort();
const identity=(scope:Scope)=>digest({version:1,release:scope.release,window:scope.window,request:scope.request,accounts:[...scope.accounts].sort(),operator:scope.operator});
async function stopped(tx:Pool|PoolClient,scope:Scope){
 const r=await tx.query(`SELECT
 current_user=session_user AND current_setting('row_security')='on' AND current_setting('session_replication_role')='origin'
 AND pg_has_role(session_user,'strata_api_runtime','USAGE') AND NOT EXISTS(SELECT FROM pg_roles p WHERE pg_has_role(session_user,p.oid,'SET')
 AND (p.rolsuper OR p.rolbypassrls OR p.rolcreaterole OR p.rolreplication OR p.rolname IN ('strata_direct_review_service','strata_direct_review_writer','strata_champion_policy_writer'))) AS restricted,
 (SELECT phase='PIN' AND window_id=$1::uuid AND target_sha=$2
  FROM private.strata_maintenance_window_v1 ORDER BY n DESC LIMIT 1) AS window,
 NOT EXISTS(SELECT FROM private.kalshi_account_worker_lease WHERE state IS DISTINCT FROM 'released' OR arm_requested OR account_kill) AS stopped,
 NOT EXISTS(SELECT FROM public.v13_production_account a WHERE reserved_micros<>0 OR blocked_reason IS NOT NULL
  OR NOT EXISTS(SELECT FROM private.strata_maintenance_flat_v1 f WHERE f.account_id=a.id)) AS flat,
 NOT EXISTS(SELECT FROM private.strata_owner_arm_attempt r JOIN public.v13_production_account a
  ON a.id=r.execution_account_id AND a.owner_control_epoch=r.control_epoch
  WHERE r.state IN ('PREPARING','READY','STARTING','STARTED')) AS no_start,
 NOT EXISTS(SELECT FROM private.kalshi_owner_topups WHERE state='active') AS no_topup,
 NOT EXISTS(SELECT FROM private.strata_manual_profit_withdrawals WHERE state IN ('prepared','attempted','pending','uncertain')) AS no_withdrawal,
 NOT EXISTS(SELECT FROM private.strata_auto_withdrawal_maintenance WHERE state<>'completed') AS no_automatic_withdrawal,
 NOT EXISTS(SELECT FROM private.kalshi_owner_shard_allocations WHERE state IN ('prepared','attempted','uncertain')) AS no_allocation,
 NOT EXISTS(SELECT FROM private.kalshi_owner_pilot_transfers WHERE state IN ('prepared','attempted','uncertain')) AS no_pilot,
 NOT EXISTS(SELECT FROM private.strata_owner_maintenance_v1 m WHERE action='PIN'
  AND NOT EXISTS(SELECT FROM private.strata_owner_maintenance_v1 r WHERE r.prior_pin=m.request_id)) AS no_owner_pin,
 NOT EXISTS(SELECT FROM private.strata_direct_rounding_authority g JOIN public.v13_production_account a ON a.id=g.account_id
  WHERE g.state='APPROVED' AND g.revoked_at IS NULL AND g.run_binding->>'epoch'=a.owner_control_epoch::text) AS no_current_run`,
 [scope.window,scope.release]);
 proof(r.rows.length===1&&Object.values(r.rows[0]!).every(v=>v===true),'operator_preparation_not_stopped_flat_pinned');
}
async function actualSigned(owner:string):Promise<MaintenanceFlatEvidence|null>{
 let evidence:MaintenanceFlatEvidence|null=null;
 const r=await inspectOwnerSignedExchangeReleaseProof(owner,{captureMaintenanceFlat:e=>{evidence=e;}});
 return r.ok&&r.authenticatedExchangeFlat&&r.exchangeCashMatchesLedger?evidence:null;
}
export async function prepareStoppedPricingAccounts(db:Pool,scope:Scope,read:ReadSigned=actualSigned,now=Date.now){
 proof(SHA.test(scope.release)&&UUID.test(scope.window)&&UUID.test(scope.request)&&
  /^[a-zA-Z0-9 .:_-]{3,160}$/.test(scope.operator)&&scope.accounts.length>0&&scope.accounts.length<=50&&
  new Set(scope.accounts).size===scope.accounts.length&&scope.accounts.every(x=>typeof x==='string'&&x.length>0&&x.length<=200&&x.trim()===x),
 'operator_preparation_scope_invalid');
 const requestDigest=identity(scope),receiptId='operator-pricing-preparation:'+scope.request;
 // A lost response is read back, never replayed as a second stop or new approval.
 const prior=(await db.query('SELECT payload,digest FROM public.v13_production_observation WHERE id=$1',[receiptId])).rows;
 if(prior.length){
  proof(prior.length===1&&prior[0]!.digest===digest(prior[0]!.payload)&&prior[0]!.payload.requestDigest===requestDigest,
   'operator_preparation_receipt_conflict');
  await stopped(db,scope);
  const current=(await db.query(censusSql)).rows as Row[];
  proof(digest(ids(current))===digest([...scope.accounts].sort())&&current.every(r=>r.account.kill_switch===true&&r.account.execution_enabled===false),
   'operator_preparation_receipt_state_changed');
  return {...prior[0]!.payload,replayed:true};
 }
 await stopped(db,scope);
 const before=(await db.query(censusSql)).rows as Row[];
 proof(digest(ids(before))===digest([...scope.accounts].sort()),'operator_preparation_census_changed');
 for(const row of before)proof(row.lease&&row.account.commissioned===true&&row.account.cash_precision_verified===true&&
  row.account.blocked_reason===null&&String(row.account.reserved_micros)==='0'&&row.lease.state==='released'&&
  row.lease.arm_requested===false&&row.lease.account_kill===false,'operator_preparation_account_unavailable');
 const signed=await Promise.all(before.map(r=>read(String(r.account.owner_user_id))));
 const fresh=()=>{
  const at=now();
  for(let i=0;i<before.length;i++){
   const e=signed[i],a=before[i]!.account;
   proof(e&&e.ownerId===a.owner_user_id&&e.accountId===a.id&&e.fingerprint===a.key_fingerprint&&
    e.cashMicros===String(a.cash_micros)&&Number.isSafeInteger(e.observedAtMs)&&e.observedAtMs>0&&
    at>=e.observedAtMs&&at-e.observedAtMs<=5000,'operator_preparation_signed_evidence_invalid_or_expired');
  }
 };
 fresh();
 const tx=await db.connect();let commitSent=false,committed=false;
 try{
  await tx.query("BEGIN ISOLATION LEVEL READ COMMITTED; SET LOCAL lock_timeout='1000ms'; SET LOCAL statement_timeout='4000ms'");
  const locks=(await tx.query('SELECT pg_try_advisory_xact_lock(72521347) AND pg_try_advisory_xact_lock(72521348) AS locked')).rows;
  proof(locks[0]?.locked===true,'operator_preparation_window_busy');
  await tx.query('SELECT id FROM public.v13_production_account ORDER BY id FOR UPDATE');
  await tx.query('SELECT execution_account_id FROM private.kalshi_account_worker_lease ORDER BY execution_account_id FOR UPDATE');
  await stopped(tx,scope);
  const locked=(await tx.query(censusSql)).rows as Row[];
  proof(snapshot(locked)===snapshot(before),'operator_preparation_account_changed');
  for(let i=0;i<before.length;i++){
   const a=before[i]!.account,e=signed[i]!;
   const h=await readNeverPostedReleaseHistory(tx,String(a.id),true,{expiredExitOwnerId:String(a.owner_user_id),batchDischargeEvidence:true});
   proof(h.historyDigest===e.historyDigest,'operator_preparation_history_changed');
  }
  fresh();
  const changed:string[]=[];
  for(const r of before){
   const a=r.account;
   if(a.execution_enabled===false&&a.kill_switch===true)continue;
   const updated=await tx.query(`UPDATE public.v13_production_account SET execution_enabled=false,kill_switch=true,
    owner_control_epoch=owner_control_epoch+1,revision=revision+1
    WHERE id=$1 AND owner_user_id=$2::uuid AND revision=$3::bigint AND owner_control_epoch=$4::bigint
    AND reserved_micros=0 AND blocked_reason IS NULL RETURNING id`,
    [a.id,a.owner_user_id,a.revision,a.owner_control_epoch]);
   proof(updated.rowCount===1,'operator_preparation_scope_changed');
   const lease=await tx.query(`UPDATE private.kalshi_account_worker_lease SET fencing_token=fencing_token+1
    WHERE execution_account_id=$1 AND owner_user_id=$2::uuid AND fencing_token=$3::bigint
    AND state='released' AND NOT arm_requested AND NOT account_kill RETURNING execution_account_id`,
    [a.id,a.owner_user_id,r.lease.fencing_token]);
   proof(lease.rowCount===1,'operator_preparation_lease_changed');changed.push(String(a.id));
  }
  const after=(await tx.query(censusSql)).rows as Row[];
  proof(after.length===before.length,'operator_preparation_census_changed');
  for(let i=0;i<before.length;i++){
   const original=before[i]!,actual=after[i]!,change=changed.includes(String(original.account.id));
   const expected=structuredClone(original);
   expected.account.execution_enabled=false;expected.account.kill_switch=true;
   if(change){
    // jsonb numeric decoding is safe only for the bounded DB counters below.
    for(const key of ['owner_control_epoch','revision']) {
     proof(Number.isSafeInteger(expected.account[key]),'operator_preparation_counter_unrepresentable');
     expected.account[key]=Number(expected.account[key])+1;
    }
    proof(Number.isSafeInteger(expected.lease.fencing_token),'operator_preparation_counter_unrepresentable');
    expected.lease.fencing_token=Number(expected.lease.fencing_token)+1;
   }
   proof(digest(actual)===digest(expected),'operator_preparation_unexpected_mutation');
  }
  await stopped(tx,scope);fresh();
  const receipt={version:1,kind:PRICING_PREPARATION_KIND,requestDigest,request:scope.request,release:scope.release,window:scope.window,
   operator:scope.operator,authority:'OPERATOR_DISABLE_ONLY_NOT_OWNER_CONSENT',accounts:ids(before),changed,
   beforeDigest:snapshot(before),afterDigest:snapshot(after),evidence:signed.map(e=>({account:e!.accountId,observed:e!.observedAtMs,
    history:e!.historyDigest,snapshot:e!.snapshotDigest})),recordedAt:new Date(now()).toISOString(),
   balancesChanged:false,policiesChanged:false,ownerApprovalsIssued:0,workersStarted:0,ordersSubmitted:0,transfersSubmitted:0};
  await tx.query('INSERT INTO public.v13_production_observation(id,account_id,kind,payload,digest) VALUES($1,$2,$3,$4,$5)',
   [receiptId,before[0]!.account.id,PRICING_PREPARATION_KIND,receipt,digest(receipt)]);
  fresh();commitSent=true;await tx.query('COMMIT');committed=true;
  return {...receipt,replayed:false};
 }catch(error){
  if(commitSent&&!committed)throw Error('operator_preparation_commit_unknown_read_exact_receipt');
  throw error;
 }finally{
  if(!commitSent)await tx.query('ROLLBACK').catch(()=>{});
  tx.release(commitSent&&!committed);
 }
}
