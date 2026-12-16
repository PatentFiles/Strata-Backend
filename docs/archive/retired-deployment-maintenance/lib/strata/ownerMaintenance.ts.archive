import {createHmac,randomBytes,randomUUID,timingSafeEqual} from "node:crypto";
import {pool,type Pool,type PoolClient} from "@workspace/db";
import {BUILD_PROVENANCE} from "../buildProvenance";
import {digest} from "../v13-production/types";
import {deployedGitSha} from "./deployedGitSha";
import {publicSelfServiceReleaseQualified} from "./ownerSelfServiceEligibility";
import {inspectOwnerSignedExchangeReleaseProof,type MaintenanceFlatEvidence} from "./ownerSignedExchangeReleaseProof";
import {confirmations,check,loadScope,MaintenanceRefusal,type Action,type Window} from "./ownerMaintenanceScope";

export type Session={owner:string;expires:number;session:string;connected:()=>boolean};
export type Challenge={action:Action;requestId:string;issued:number;deadline:number;decision:string};
type Dependencies={
 db:Pool;
 window:()=>Window;
 scheduled:(owner:string,account:string)=>Promise<boolean>;
 reader?:Pick<NonNullable<Parameters<typeof inspectOwnerSignedExchangeReleaseProof>[1]>,"material"|"read">;
};

export function maintenanceWindow():Window{
 const build=deployedGitSha(),target=process.env.STRATA_OWNER_MAINTENANCE_TARGET_SHA;
 const action=process.env.STRATA_OWNER_MAINTENANCE_PHASE;
 check(BUILD_PROVENANCE?.revision===build&&BUILD_PROVENANCE.dirty===false&&
   typeof BUILD_PROVENANCE.tree==="string"&&/^[a-f0-9]{40}$/.test(BUILD_PROVENANCE.tree)&&
   publicSelfServiceReleaseQualified(build)&&process.env.STRATA_RESTRICTED_RUNTIME_AUTH==="true"&&
   process.env.STRATA_OWNER_MAINTENANCE_SHA===build&&target&&/^[a-f0-9]{40}$/.test(target)&&
   (action==="PIN"||action==="RELEASE"),"maintenance_window_closed");
 return {build,target,action};
}
const runtime:Dependencies={
 db:pool,window:maintenanceWindow,
 scheduled:async(owner,account)=>(await import("./sharedPersonalTradingControls")).personalTradingSession.isScheduled(owner,account),
};
const readReceipt=async(db:Pool|PoolClient,owner:string,requestId:string)=>{
 const r=await db.query(`SELECT m.action,m.decision_digest,m.request_id::text,m.epoch::text,m.recorded_at,
    m.release_sha,m.target_sha FROM private.strata_owner_maintenance_v1 m
    JOIN public.v13_production_account a ON a.id=m.execution_account_id AND a.owner_user_id=m.owner_user_id
    WHERE m.request_id=$1::uuid AND m.owner_user_id=$2::uuid`,[requestId,owner]);
 return r.rows[0];
};
function receipt(r:Record<string,unknown>){
 return {recorded:true,action:r.action,requestId:r.request_id,recordedAt:r.recorded_at,epoch:r.epoch,
    release:r.release_sha,target:r.target_sha,tradingAuthorized:false,automaticResume:false};
}
function assertActive(u:Session,deadline=u.expires){
 check(u.connected()&&Date.now()<Math.min(deadline,u.expires),"maintenance_decision_expired");
}
export function createMaintenanceService(deps:Dependencies=runtime){
 // Only preview authentication uses the process-local key. Process loss cannot
 // erase a committed receipt or allow replay of an uncommitted decision.
 const secret=randomBytes(32);
 function mac(u:Session,scope:string,c:Omit<Challenge,"decision">){
  return createHmac("sha256",secret).update(JSON.stringify(["owner-maintenance-v1",
    u.owner,u.session,scope,c.requestId,c.issued,c.deadline,confirmations[c.action]])).digest("hex");
 }
 async function stopped(u:Session,id:string){
  check(!await deps.scheduled(u.owner,id),"maintenance_worker_active");
 }
 async function outcome(user:Session,id:string){
  assertActive(user);
  const r=await readReceipt(deps.db,user.owner,id);
  assertActive(user);
  return r?receipt(r):{recorded:false,requestId:id,tradingAuthorized:false};
 }
 async function preview(user:Session,action:Action){
  assertActive(user);
  const w=deps.window();
  check(w.action===action,"maintenance_window_closed");
  const {row,scope}=await loadScope(deps.db,user.owner,w);
  await stopped(user,row.id);
  const issued=Date.now(),deadline=Math.min(issued+120000,user.expires);
  assertActive(user,deadline);
  const c={action,requestId:randomUUID(),issued,deadline};
  return {challenge:{...c,decision:mac(user,scope,c)},account:row.id,
    release:w.build,target:w.target,confirmation:confirmations[action],
    savedExecutionEnabled:row.execution_enabled,savedKillSwitch:row.kill_switch,
    executionEnabledAfter:false,leaseAfter:"released",automaticResume:false,tradingAuthorized:false};
 }
 async function confirm(user:Session,c:Challenge,confirmation:string){
  assertActive(user);
  check(confirmation===confirmations[c.action],"maintenance_explicit_confirmation_required");
  function replay(r:Record<string,unknown>){
   check(r.action===c.action&&r.decision_digest===digest({c,confirmation}),"maintenance_request_conflict");
   assertActive(user);
   return receipt(r);
  }
  const recorded=await readReceipt(deps.db,user.owner,c.requestId);
  if(recorded)return replay(recorded);
  assertActive(user,c.deadline);
  const w=deps.window();
  check(w.action===c.action&&c.issued<=Date.now()&&c.deadline<=c.issued+120000,"maintenance_preview_invalid");
  const initial=await loadScope(deps.db,user.owner,w);
  const {row}=initial;
  check(timingSafeEqual(Buffer.from(mac(user,initial.scope,c)),Buffer.from(c.decision)),"maintenance_preview_changed");
  await stopped(user,row.id);
  assertActive(user,c.deadline);
  // No locks span authenticated GETs. Both decisions require fresh evidence.
  const evidence:{result?:MaintenanceFlatEvidence}={};
  const proof=await inspectOwnerSignedExchangeReleaseProof(user.owner,{
    db:deps.db,...deps.reader,captureMaintenanceFlat:e=>{evidence.result=e;},
  });
  const e=evidence.result;
  check(proof.ok&&proof.authenticatedExchangeFlat&&proof.exchangeCashMatchesLedger&&e&&
    e.ownerId===user.owner&&e.accountId===row.id&&e.cashMicros===row.cash_micros&&
    e.fingerprint===row.key_fingerprint&&e.historyDigest===initial.historyDigest,"maintenance_fresh_signed_flat_required");
  const guard=()=>{
   assertActive(user,c.deadline);
   check(digest(deps.window())===digest(w),"maintenance_window_changed");
   check(Date.now()>=e.observedAtMs&&Date.now()-e.observedAtMs<=5000,"maintenance_evidence_expired");
  };
  guard();
  const tx=await deps.db.connect();
  let commit=false,discard=false;
  try{
   await tx.query("BEGIN ISOLATION LEVEL READ COMMITTED");
   await tx.query("SET LOCAL lock_timeout='1200ms'");
   await tx.query("SET LOCAL statement_timeout='4000ms'");
   const locked=await loadScope(tx,user.owner,w,true);
   check(locked.scope===initial.scope,"maintenance_preview_changed");
   await stopped(user,row.id);
   guard();
   const args=[c.requestId,user.owner,row.id,c.action,c.action==="PIN"?null:row.previous,w.build,w.target,
    locked.scope,digest(e),digest({c,confirmation}),row.epoch,row.revision,row.fence,new Date(e.observedAtMs),
    new Date(c.issued),new Date(Math.min(c.deadline,user.expires)),row.window_id];
   const saved=await tx.query(`INSERT INTO private.strata_owner_maintenance_v1
     (request_id,owner_user_id,execution_account_id,action,prior_pin,release_sha,target_sha,
      scope_digest,proof_digest,decision_digest,epoch,revision,worker_fence,signed_at,issued_at,deadline,window_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::bigint+1,$12::bigint+1,$13,$14,$15,$16,$17)
     RETURNING request_id::text,action,recorded_at,epoch::text,release_sha,target_sha`,args);
   check(saved.rows.length===1,"maintenance_record_refused");
   await stopped(user,row.id);
   guard();
   commit=true;
   await tx.query("COMMIT");
   return receipt(saved.rows[0]);
  }catch(err){
   if(commit){discard=true;throw new MaintenanceRefusal("maintenance_commit_unknown_check_outcome");}
   try{await tx.query("ROLLBACK");}catch{discard=true;}
   if(!discard){
    const winner=await readReceipt(tx,user.owner,c.requestId);
    if(winner)return replay(winner);
   }
   throw err;
  }finally{tx.release(discard);}
 }
 return {outcome,preview,confirm};
}
