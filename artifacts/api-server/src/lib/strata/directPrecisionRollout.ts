import type {DirectAccountRoundingIdentity} from './directAccountRoundingEvidence';
export type DirectPrecisionScope=Readonly<{ownerId:string;accountId:string;releaseSha:string}>;
type ReadAuthority=(owner:string,account:string)=>Promise<Readonly<DirectAccountRoundingIdentity>|null>;
const sha=/^[0-9a-f]{40}$/;
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
/** Platform-wide, default-off feature qualification. The account's exact
 * existing reviewed registry is consulted through an owner-bound reader.
 * No owner IDs, account IDs, or financial terms are configured in Railway.
 * Selection is not order authority; the selected worker still requires fresh
 * signed evidence and a locked current registry read on every entry.
 */
/** Synchronous exact release check, usable at the final wire boundary.
 * This is not a substitute for the current, transaction-scoped registry proof. */
export function directPrecisionReleaseQualified(scope:DirectPrecisionScope,env:NodeJS.ProcessEnv=process.env):boolean{
 return env.NODE_ENV==='production'&&env.STRATA_DIRECT_PRECISION_ENABLED==='true'&&
  sha.test(scope.releaseSha)&&env.STRATA_DIRECT_PRECISION_RELEASE_SHA===scope.releaseSha&&
  env.RAILWAY_GIT_COMMIT_SHA===scope.releaseSha&&uuid.test(scope.ownerId)&&
  !!scope.accountId&&scope.accountId.length<=200&&scope.accountId.trim()===scope.accountId;
}
export async function selectDirectPrecisionSizing(scope:DirectPrecisionScope,readAuthority:ReadAuthority,
 env:NodeJS.ProcessEnv=process.env,now:()=>number=Date.now):Promise<boolean>{
 if(!directPrecisionReleaseQualified(scope,env))return false;
 try{
  const authority=await readAuthority(scope.ownerId,scope.accountId),at=now();
  return !!authority&&authority.version==='KALSHI_DIRECT_NUMBERED_SUBACCOUNT_V1'&&
   authority.accountId===scope.accountId&&authority.subaccount===1&&authority.exchangeIndex===2&&
   Number.isSafeInteger(at)&&Number.isSafeInteger(authority.authorityIssuedAtMs)&&
   Number.isSafeInteger(authority.authorityExpiresAtMs)&&authority.authorityIssuedAtMs<=at&&
   at<authority.authorityExpiresAtMs&&Number.isSafeInteger(authority.scopeGeneration)&&authority.scopeGeneration>0;
 }catch{return false;}
}
