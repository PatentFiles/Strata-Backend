import {liveBrtiMode} from "./liveBrtiRelease";
import {matchesDiagnostic,retainedDiagnostic,controlledRunRules} from "./directRoundingReviewEvidence";
import type {DirectAccountRoundingIdentity} from "./directAccountRoundingEvidence";
export type DirectPrecisionScope=Readonly<{ownerId:string;accountId:string;releaseSha:string}>;
type ReadAuthority=(owner:string,account:string)=>Promise<Readonly<DirectAccountRoundingIdentity>|null>;
const sha=/^[0-9a-f]{40}$/;
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
/** A release advertising both features is the retained owner rollout.
 * Either pin keeps that feature in scope while its switch is withdrawn.
 * Single-feature releases keep their existing admission paths. */
/** The isolated Warren service cannot inherit Champion precision/recross
 * activation. Its independent switch still needs the existing account proof. */
export function warrenPrecisionEnvironment(env:NodeJS.ProcessEnv):NodeJS.ProcessEnv{
 if(env.STRATA_EXECUTION_RUNTIME_ROLE!=='WARREN')return env;
 const e:NodeJS.ProcessEnv={...env,STRATA_DIRECT_PRECISION_ENABLED:env.STRATA_WARREN_DIRECT_PRECISION_ENABLED,
  STRATA_DIRECT_PRECISION_RELEASE_SHA:env.STRATA_WARREN_DIRECT_PRECISION_SHA};
 for(const k of ['STRATA_NATIVE_ZERO_RECROSS_ENABLED','STRATA_NATIVE_ZERO_RECROSS_SHA','STRATA_DIRECT_OWNER_RUN_ENABLED','STRATA_DIRECT_OWNER_RUN_SHA'])delete e[k];
 return e;
}
export function combinedOwnerRelease(env:NodeJS.ProcessEnv=process.env):boolean {
 env=warrenPrecisionEnvironment(env);
 return (env.STRATA_DIRECT_PRECISION_ENABLED==='true'||env.STRATA_DIRECT_PRECISION_RELEASE_SHA!==undefined)&&
   (env.STRATA_NATIVE_ZERO_RECROSS_ENABLED==='true'||env.STRATA_NATIVE_ZERO_RECROSS_SHA!==undefined);
}
export async function directWorkerFeatures(scope:DirectPrecisionScope,champion:boolean,nativeEligible:boolean,
 select:((scope:DirectPrecisionScope)=>Promise<boolean>|boolean)|undefined,env:NodeJS.ProcessEnv=process.env) {
 env=warrenPrecisionEnvironment(env);
 const combined=combinedOwnerRelease(env);
 const selected=(!combined||champion&&nativeEligible)&&(await select?.(scope))===true;
 if(combined!==combinedOwnerRelease(env))throw Error("direct_rounding_release_changed");
 const precision=selected&&(!combined||directPrecisionReleaseCurrent(scope.releaseSha,env));
 return Object.freeze({combined,precision,recross:champion&&nativeEligible&&(!combined||precision)});
}
/** Synchronous release fence for a previously selected session. Recheck
 * this at the locked read and at the wire boundary without any I/O. */
export function directPrecisionReleaseCurrent(releaseSha:string,env:NodeJS.ProcessEnv=process.env):boolean {
 env=warrenPrecisionEnvironment(env);
 return env.NODE_ENV==='production'&&env.STRATA_DIRECT_PRECISION_ENABLED==='true'&&
  sha.test(releaseSha)&&env.STRATA_DIRECT_PRECISION_RELEASE_SHA===releaseSha&&
  env.RAILWAY_GIT_COMMIT_SHA===releaseSha&&
  (!combinedOwnerRelease(env)||(env.STRATA_NATIVE_ZERO_RECROSS_ENABLED==='true'&&env.STRATA_NATIVE_ZERO_RECROSS_SHA===releaseSha));
}
export function directRunPinned(releaseSha:string,env:NodeJS.ProcessEnv=process.env):boolean{
 env=warrenPrecisionEnvironment(env);
 try{return env.STRATA_DIRECT_OWNER_RUN_SHA===releaseSha&&combinedOwnerRelease(env)&&
   directPrecisionReleaseCurrent(releaseSha,env)&&liveBrtiMode(releaseSha,env)==='kalshi_authenticated_5hz';}
 catch{return false;}
}
/** Platform-wide, default-off feature qualification. The account's exact
 * existing reviewed registry is consulted through an owner-bound reader.
 * No owner IDs, account IDs, or financial terms are configured in Railway.
 * Selection is not order authority; the selected worker still requires fresh
 * signed evidence and a locked current registry read on every entry.
 */
export async function selectDirectPrecisionSizing(scope:DirectPrecisionScope,readAuthority:ReadAuthority,
 env:NodeJS.ProcessEnv=process.env,now:()=>number=Date.now):Promise<boolean>{
 env=warrenPrecisionEnvironment(env);
 if(!directPrecisionReleaseCurrent(scope.releaseSha,env)||!uuid.test(scope.ownerId)||
  !scope.accountId||scope.accountId.length>200||scope.accountId.trim()!==scope.accountId)return false;
 try{
  const authority=await readAuthority(scope.ownerId,scope.accountId),at=now();
  if(combinedOwnerRelease(env)&&(!authority||!matchesDiagnostic(retainedDiagnostic,{
   accountId:scope.accountId,executionFingerprint:authority.executionCredentialFingerprint,
   verificationFingerprint:authority.verificationCredentialFingerprint},at)))return false;
  return !!authority&&authority.version==='KALSHI_DIRECT_NUMBERED_SUBACCOUNT_V1'&&
   authority.accountId===scope.accountId&&authority.subaccount===1&&authority.exchangeIndex===2&&
   Number.isSafeInteger(at)&&Number.isSafeInteger(authority.authorityIssuedAtMs)&&
   authority.authorityIssuedAtMs<=at&&Number.isSafeInteger(authority.scopeGeneration)&&authority.scopeGeneration>0&&
   (authority.authorityExpiresAtMs===null?
     directRunPinned(scope.releaseSha,env)&&authority.releaseSha===scope.releaseSha&&authority.routingRulesDigest===controlledRunRules:
     env.STRATA_DIRECT_OWNER_RUN_SHA===undefined&&Number.isSafeInteger(authority.authorityExpiresAtMs)&&at<authority.authorityExpiresAtMs);
 }catch{return false;}
}
