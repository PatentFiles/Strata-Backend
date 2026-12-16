import {BUILD_PROVENANCE} from "../buildProvenance";
import {deployedGitSha} from "./deployedGitSha";
import {authenticatedArmSession} from "./supabaseAuth";
import {ownerArmFence,type ArmQuery,type OwnerArmFence} from "./ownerArmContext";


// The pin only opts the application in. The database requires an independently
// enrolled successor login. An omitted application pin cannot undo quarantine.
export const reactivationEnabled=()=>process.env.STRATA_SHARED_REACTIVATION_SHA!==undefined;
export type Review=Readonly<{generation:string;tree:string;session:string}>;
export type WorkerRelease=Readonly<{owner:string;account:string;request:string;epoch:string;
 release:string;tree:string;generation:string;holder:string;fence:string}>;
function expect(ok:unknown):asserts ok{
 if(!ok)throw Error("maintenance_generation_unverified");
}
function build(sha:string){
 const b=BUILD_PROVENANCE;
 expect(/^[a-f0-9]{40}$/.test(sha)&&deployedGitSha()===sha&&b?.revision===sha&&b.dirty===false&&
   typeof b.tree==="string"&&/^[0-9a-f]{40}$/.test(b.tree)&&
   process.env.STRATA_SHARED_REACTIVATION_SHA===sha&&process.env.STRATA_RESTRICTED_RUNTIME_AUTH==="true");
 return b.tree;
}
export async function reviewGeneration(db:ArmQuery,owner:string,sha:string):Promise<Review|undefined>{
 if(!reactivationEnabled())return;
 const tree=build(sha),auth=authenticatedArmSession(owner);
 const result=await db.query("SELECT private.strata_generation_current_v2($1,$2)::text AS generation",[sha,tree]);
 const generation=result.rows[0]?.generation;
 expect(typeof generation==="string"&&/^[1-9][0-9]*$/.test(generation)&&auth.expires>Date.now());
 return Object.freeze({generation,tree,session:auth.digest});
}

// Check the currently open request, including after asynchronous work. Never
// retain the bearer, pass a session identifier to the client or adopt another login.
export function verifyArmReview(owner:string,release:string,review?:Review):void {
 if(!review&&!reactivationEnabled())return;
 expect(review&&Object.isFrozen(review)&&build(release)===review.tree);
 const current=authenticatedArmSession(owner);
 expect(current.digest===review.session&&current.expires>Date.now());
}
export function hasPreparedControl(owner:string,account?:string):boolean {
 const f=ownerArmFence();
 if(!f?.maintenance||f.phase!=="STARTING"||f.ownerId!==owner||(account!==undefined&&account!==f.accountId))return false;
 try{verifyArmReview(owner,f.sha,f.maintenance);return true;}catch{return false;}
}
type Binding={owner:string;account:string;request:string;epoch:string;release:string};
const sql="SELECT private.strata_generation_admit_v2($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) AS admitted";
export async function armAdmission(db:ArmQuery,step:"BEGIN"|"PREPARING"|"START"|"STARTING"|"READ",
 b:Binding,review?:Review,scope?:string){
 if(!review&&!reactivationEnabled())return;
 verifyArmReview(b.owner,b.release,review);
 expect(review);
 const auth=authenticatedArmSession(b.owner);
 expect(auth.digest===review.session&&auth.expires>Date.now());
 const result=await db.query(sql,[step,b.release,review.tree,review.generation,b.owner,b.account,
   b.request,b.epoch,auth.digest,new Date(auth.expires),scope??null,null,null,null]);
 expect(result.rows.length===1&&result.rows[0]?.admitted===true&&auth.expires>Date.now());
 verifyArmReview(b.owner,b.release,review);
}
export async function checkArmGeneration(db:ArmQuery,f:OwnerArmFence){
 if(f.maintenance||reactivationEnabled())await armAdmission(db,f.phase,{owner:f.ownerId,account:f.accountId,
   request:f.requestId,epoch:f.epoch,release:f.sha},f.maintenance);
}
export function captureWorkerRelease(input:{owner:string;account:string;holder:string;fence:number}):WorkerRelease|undefined{
 const f=ownerArmFence();
 if(!reactivationEnabled()&&!f?.maintenance)return;
 expect(f?.maintenance&&f.phase==="STARTING"&&f.ownerId===input.owner&&f.accountId===input.account&&
   build(f.sha)===f.maintenance.tree&&input.holder&&Number.isSafeInteger(input.fence)&&input.fence>0);
 return Object.freeze({...input,request:f.requestId,epoch:f.epoch,release:f.sha,
   generation:f.maintenance.generation,tree:f.maintenance.tree,fence:String(input.fence)});
}
// Once-only per transaction, never keyed by a pool connection alone.
const wire=new WeakMap<object,{worker:WorkerRelease;tx:object}>();
export async function admitWorkerRelease(tx:ArmQuery,w:WorkerRelease|undefined,
 step:"PREPARE"|"DISPATCH"|"FINAL",intentId?:string,wireScope?:object|null){
 if(!reactivationEnabled()&&!w)return;
 expect(w&&build(w.release)===w.tree&&intentId);
 if(step==="FINAL")expect(wireScope&&!wire.has(wireScope));
 const result=await tx.query(sql,[step,w.release,w.tree,w.generation,w.owner,w.account,
  w.request,w.epoch,null,null,null,w.holder,w.fence,intentId]);
 expect(result.rows[0]?.admitted===true);
 if(step==="FINAL")wire.set(wireScope!,{worker:w,tx});
}
export function assertWorkerWire(tx:object|null|undefined,w:WorkerRelease|undefined,scope?:object|null){
 if(!reactivationEnabled()&&!w)return;
 expect(tx&&scope&&w);
 const proof=wire.get(scope);
 wire.delete(scope);
 expect(proof?.worker===w&&proof.tx===tx&&build(w.release)===w.tree);
}
