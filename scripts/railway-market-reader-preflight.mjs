// Deliberately configuration-only: this file must never import a transport,
// load key material, start a child process, or contact Railway or a provider.
import assert from 'node:assert/strict';

import {createHash} from 'node:crypto';
import {readerDeploymentIdentity} from '../artifacts/api-server/src/direct-review/market-reader/readerDeploymentIdentity.mjs';

const hash=/^[a-f0-9]{40}$/;
const sha256=/^[a-f0-9]{64}$/;
const approvedMode='market-reader-preflight';
const own=(e,k)=>Object.hasOwn(e,k);

// Build and preflight both check the independently generated reader artifact.
// This check consumes only build outputs, never runtime configuration.
export function assertReaderArtifacts(build,manifest,bundle){
 for(const artifact of [build,manifest?.build]){
  assert.match(artifact?.revision??'',hash);
  assert.match(artifact.tree??'',hash);
  assert.match(artifact.sourceSha256??'',sha256);
  assert.equal(artifact.dirty,false);
  assert.equal(artifact.provenance,'git-at-build');
  assert.equal(artifact.executionAuthority,'NONE');
 }
 assert.equal(manifest.build.version,'STRATA_BUILD_V1');
 // The API and reader are separate artifacts from the same clean checkout.
 // Validate the bytes without importing or executing the private process.
 assert.equal(manifest?.component,'private-market-reader');
 assert.equal(manifest.build?.revision,build.revision);
 assert.equal(manifest.build?.tree,build.tree);
 assert(Buffer.isBuffer(bundle)&&bundle.length>0);
 assert.match(manifest.bundleDigest??'',sha256);
 assert.equal(createHash('sha256').update(bundle).digest('hex'),manifest.bundleDigest);
}

export function marketReaderPreflight(env,build,manifest,bundle){
 assert.equal(env.STRATA_MARKET_READER_PREFLIGHT_ENABLED,'true');
 assert.match(env.RAILWAY_GIT_COMMIT_SHA??'',hash);
 assert.equal(build?.revision,env.RAILWAY_GIT_COMMIT_SHA);
 assertReaderArtifacts(build,manifest,bundle);
 readerDeploymentIdentity(env,manifest.build);
 // For provisioner credentials, presence is the only assertion. No getters/values are read and this
 // result does not qualify the credential, custody, account, or grant.
 assert(own(env,'KALSHI_PROVISIONING_API_KEY_ID')&&own(env,'KALSHI_PROVISIONING_PRIVATE_KEY'));
 return Object.freeze({event:approvedMode,configurationConsistent:true,providerAuthorizationVerified:false,
   ownerSessionVerified:false,providerCalled:false,keyCreated:false,ordersSubmitted:false,
   workerStarted:false,executionAuthority:'NONE'});
}
