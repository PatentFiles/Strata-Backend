/** Release-scoped BRTI selection; no implicit fallback when configured incorrectly.
 * A disabled flag leaves the existing owner-approved execution path unchanged.
 * When enabled, the exact deployed SHA must match the verified BRTI candidate.
 */
const SHA=/^[a-f0-9]{40}$/;
export function selectBrtiLiveSource(releaseSha:string,env:NodeJS.ProcessEnv=process.env):boolean {
  const enabled=env.STRATA_BRTI_LIVE_SOURCE_ENABLED;
  if(enabled===undefined||enabled===''||enabled==='false')return false;
  if(enabled!=='true')throw Error("brti_live_source_flag_invalid");
  if(!SHA.test(releaseSha)||env.RAILWAY_GIT_COMMIT_SHA!==releaseSha||
     env.STRATA_BRTI_LIVE_SOURCE_SHA!==releaseSha)
    throw Error("brti_live_source_release_mismatch");
  return true;
}
