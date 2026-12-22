// Deliberately configuration-only: this file must never import a transport,
// load key material, start a child process, or contact Railway or a provider.
import assert from 'node:assert/strict';

const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const hash=/^[a-f0-9]{40}$/;
const sha256=/^[a-f0-9]{64}$/;
const approvedMode='market-reader-preflight';
const controls=['LIVE_EXECUTION_ENABLED','V13_PRODUCTION_EXECUTION_ENABLED','FORWARD_TEST_PRODUCTION_WORKER_ENABLED'];
const own=(e,k)=>Object.hasOwn(e,k);

export function marketReaderPreflight(env,build){
 assert.equal(env.STRATA_MARKET_READER_PREFLIGHT_ENABLED,'true');
 assert.equal(env.NODE_ENV,'production');
 assert.equal(env.RAILWAY_GIT_BRANCH,'main');
 assert.match(env.RAILWAY_GIT_COMMIT_SHA??'',hash);
 assert.equal(build?.revision,env.RAILWAY_GIT_COMMIT_SHA);
 assert.equal(build.dirty,false);
 assert.equal(build.provenance,'git-at-build');
 assert.equal(build.executionAuthority,'NONE');
 assert.match(build.tree??'',hash);
 assert.match(build.sourceSha256??'',sha256);
 assert.match(env.RAILWAY_DEPLOYMENT_ID??'',uuid);
 // Expected identity pins come from reviewed operator config and are not
 // copied from the ambient provider vars by this process.
 for(const id of ['PROJECT_ID','ENVIRONMENT_ID','SERVICE_ID']){
   const actual=env['RAILWAY_'+id];
   assert.match(actual??'',uuid);
   assert.equal(actual,env['STRATA_MARKET_READER_EXPECTED_'+id]);
 }
 for(const key of controls)assert.equal(env[key],'false');
 assert.equal(env.STRATA_MARKET_READER_DECLARED_PURPOSE,'MARKET_DATA_READ_ONLY');
 assert.equal(env.STRATA_MARKET_READER_DECLARED_SCOPE,'read');
 assert.equal(env.STRATA_MARKET_READER_DECLARED_ENDPOINT,'POST /trade-api/v2/api_keys');
 const sub=env.STRATA_MARKET_READER_DECLARED_SUBACCOUNT;
 // Registration is limited to a bound, numbered subaccount (never primary).
 assert.match(sub??'',/^[1-9][0-9]?$/);
 assert(Number(sub)<=63);
 // Presence is the only assertion. No getters/values are read and this
 // result does not qualify the credential, custody, account, or grant.
 assert(own(env,'KALSHI_PROVISIONING_API_KEY_ID')&&own(env,'KALSHI_PROVISIONING_PRIVATE_KEY'));
 return Object.freeze({event:approvedMode,configurationConsistent:true,providerAuthorizationVerified:false,
   ownerSessionVerified:false,providerCalled:false,keyCreated:false,ordersSubmitted:false,
   workerStarted:false,executionAuthority:'NONE'});
}
