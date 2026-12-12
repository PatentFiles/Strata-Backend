import {createHash} from 'node:crypto';
import {BUILD_PROVENANCE} from './lib/buildProvenance';
import {createDirectRoundingBindingReader} from './lib/strata/directRoundingBindingReader';
import {collectDirectRoundingReviewReceipt} from './lib/strata/directRoundingPreflight';
import {createDirectRoundingCredentialResolver} from './lib/strata/directRoundingRegistry';
import {createDirectRoundingTransport} from './lib/strata/directRoundingTransport';

const refused=(reason:string)=>{
 console.error(JSON.stringify({event:'direct_rounding_review_refused',reason,executionAuthority:'NONE'}));
 process.exitCode=1;
};
async function main(){
 const [flagOwner,owner,flagAccount,account,flagRelease,release,...extra]=process.argv.slice(2);
 if(extra.length||flagOwner!=='--owner'||flagAccount!=='--account'||flagRelease!=='--expected-sha'||
    !owner||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(owner)||
    !account||!/^strata-account-[a-f0-9]{24}$/.test(account)||!release||!/^[a-f0-9]{40}$/.test(release))
    return refused('explicit_scope_and_release_required');
 if(process.env.NODE_ENV!=='production'||!BUILD_PROVENANCE||BUILD_PROVENANCE.revision!==release||
    process.env.RAILWAY_GIT_COMMIT_SHA!==release)return refused('release_identity_unverified');
 const {pool}=await import('@workspace/db');
 const deadline=setTimeout(()=>{refused('deadline_exceeded');process.exit(1);},20000).unref();
 try{
  const query=async(text:string,values:unknown[])=>pool.query({text,values,query_timeout:2500});
  const receipt=await collectDirectRoundingReviewReceipt(account,{
   readBinding:createDirectRoundingBindingReader(query,owner,account),
   resolveAccountCredential:createDirectRoundingCredentialResolver({query},owner),
   productionSignedGet:createDirectRoundingTransport(),now:Date.now
  });
  if(!receipt.ok)return refused(receipt.reason);
  const r=receipt.receipt;
  console.log(JSON.stringify({event:'direct_rounding_review_complete',kind:r.kind,
   accountId:r.accountId,releaseSha:release,observedAtMs:r.observedAtMs,
   keyMetadataDigest:r.keyMetadataDigest,balanceResponseDigest:r.balanceResponseDigest,
   receiptDigest:createHash('sha256').update(JSON.stringify(r)).digest('hex'),
   executionAuthority:'NONE'}));
 }finally{clearTimeout(deadline);await pool.end();}
}
main().catch(()=>refused('diagnostic_failed'));
