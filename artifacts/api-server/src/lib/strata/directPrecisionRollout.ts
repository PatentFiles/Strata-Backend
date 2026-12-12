export type DirectPrecisionScope=Readonly<{ownerId:string;accountId:string;releaseSha:string}>;
/** Selection only: reviewed registry and current signed venue evidence remain mandatory. */
export function selectDirectPrecisionSizing(scope:DirectPrecisionScope,env:NodeJS.ProcessEnv=process.env):boolean {
 const a=env.STRATA_DIRECT_PRECISION_ACCOUNT_ID,o=env.STRATA_DIRECT_PRECISION_OWNER_ID,s=env.STRATA_DIRECT_PRECISION_RELEASE_SHA;
 return typeof a==='string'&&a.length>0&&a.length<=160&&typeof o==='string'&&
  /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(o)&&typeof s==='string'&&/^[0-9a-f]{40}$/.test(s)&&
  a===scope.accountId&&o===scope.ownerId&&s===scope.releaseSha&&s===env.RAILWAY_GIT_COMMIT_SHA;
}
