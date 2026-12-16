import assert from 'node:assert/strict';
import {BUILD_PROVENANCE} from './lib/buildProvenance';
/** Explicit administrator operation only. Never imported by the API or a worker.
 * Retains the platform PIN and can ONLY lower eligibility of signed-flat,
 * already-released accounts. Owner approvals and later ARM/START stay separate. */
async function main(){
 const a=process.argv.slice(2);
 assert.equal(a.length,11);assert.equal(a[0],'--disable-stopped-for-champion');
 for(const [i,k] of [[1,'--expected-sha'],[3,'--window'],[5,'--request'],[7,'--accounts'],[9,'--operator']] as const)assert.equal(a[i],k);
 const [release,window,request,accounts,operator]=[a[2]!,a[4]!,a[6]!,a[8]!.split(','),a[10]!];
 assert.ok(accounts.every(id=>/^strata-account-[a-f0-9]{24}$/.test(id)));
 assert.equal(process.env.NODE_ENV,'production');assert.equal(process.env.STRATA_RESTRICTED_RUNTIME_AUTH,'true');
 assert.ok(BUILD_PROVENANCE&&BUILD_PROVENANCE.dirty===false&&BUILD_PROVENANCE.provenance==='git-at-build');
 assert.equal(BUILD_PROVENANCE.revision,release);assert.equal(process.env.RAILWAY_GIT_COMMIT_SHA,release);
 for(const k of ['LIVE_EXECUTION_ENABLED','V13_PRODUCTION_EXECUTION_ENABLED','FORWARD_TEST_PRODUCTION_WORKER_ENABLED'])
  assert.equal(process.env[k],'false','operator_preparation_execution_must_be_off');
 const original=globalThis.fetch;let signedGets=0;
 globalThis.fetch=(async(input:Parameters<typeof fetch>[0],init?:RequestInit)=>{
  const r=input instanceof Request?input:null,u=new URL(r?r.url:String(input));
  assert.equal((init?.method??r?.method??'GET').toUpperCase(),'GET','operator_preparation_http_write_denied');
  assert.equal(u.origin,'https://external-api.kalshi.com','operator_preparation_provider_denied');
  assert.ok(++signedGets<=500,'operator_preparation_read_budget');
  const supplied=init?.signal??r?.signal,timer=AbortSignal.timeout(10000);
  return original(input,{...init,redirect:'error',signal:supplied?AbortSignal.any([supplied,timer]):timer});
 }) as typeof fetch;
 const {pool}=await import('@workspace/db');
 const {prepareStoppedPricingAccounts}=await import('./lib/strata/operatorStoppedPricingPreparation');
 const timer=setTimeout(()=>{console.error('operator_preparation_deadline');process.exit(2);},60000);
 try{const result=await prepareStoppedPricingAccounts(pool,{release,window,request,operator,accounts});
  console.log(JSON.stringify({event:'operator_stopped_pricing_prepared',...result,signedGets}));}
 finally{clearTimeout(timer);await pool.end();}
}
main().catch(e=>{console.error(JSON.stringify({event:'operator_stopped_pricing_refused',
 reason:e instanceof Error&&/^operator_preparation_[a-z_]+$/.test(e.message)?e.message:'scope_release_or_permission_refused',
 tradingAuthorized:false}));process.exitCode=1;});
