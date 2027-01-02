import test from 'node:test';import assert from 'node:assert/strict';import {createHash} from 'node:crypto';import {readFileSync} from 'node:fs';
import {reviewEnvironment,verifyHeldModule} from './railway-review-launch.mjs';
const sha='a'.repeat(40),bytes=Buffer.from('synthetic executable bytes; not a service');
const manifest={version:'STRATA_DIRECT_REVIEW_BUNDLE_V1',target:'private-owner',build:{revision:sha,dirty:false,provenance:'git-at-build',tree:'b'.repeat(40),sourceSha256:'c'.repeat(64),executionAuthority:'NONE'},bundleSha256:createHash('sha256').update(bytes).digest('hex')};
const env={NODE_ENV:'production',RAILWAY_GIT_BRANCH:'main',RAILWAY_GIT_COMMIT_SHA:sha,STRATA_DIRECT_OWNER_RUN_ENABLED:'true',STRATA_DIRECT_CHAMPION_IOC_V2_ENABLED:'true'};
test('review compatibility identity follows verified image, not a stale variable or fixed Git literal',()=>{
 const stale={...env,STRATA_DIRECT_OWNER_RUN_SHA:'d'.repeat(40),STRATA_DIRECT_CHAMPION_IOC_V2_SHA:'e'.repeat(40)};
 const next=reviewEnvironment(stale,manifest,bytes,'private-owner');assert.equal(next.STRATA_DIRECT_OWNER_RUN_SHA,sha);assert.equal(next.STRATA_DIRECT_CHAMPION_IOC_V2_SHA,sha);
 assert.equal(stale.STRATA_DIRECT_OWNER_RUN_SHA,'d'.repeat(40));assert.equal(next.STRATA_DIRECT_OWNER_RUN_ENABLED,'true');
});
test('disabled features cannot inherit authority from old SHA fields',()=>{
 const next=reviewEnvironment({...env,STRATA_DIRECT_OWNER_RUN_ENABLED:'false',STRATA_DIRECT_CHAMPION_IOC_V2_ENABLED:'false',STRATA_DIRECT_OWNER_RUN_SHA:sha,STRATA_DIRECT_CHAMPION_IOC_V2_SHA:sha},manifest,bytes,'private-owner');
 assert.equal(next.STRATA_DIRECT_OWNER_RUN_SHA,undefined);assert.equal(next.STRATA_DIRECT_CHAMPION_IOC_V2_SHA,undefined);
});
test('missing or malformed explicit feature switches refuse rather than changing the current feature',()=>{
 for(const edit of [{STRATA_DIRECT_OWNER_RUN_ENABLED:undefined},{STRATA_DIRECT_CHAMPION_IOC_V2_ENABLED:'TRUE'},
  {STRATA_DIRECT_OWNER_RUN_ENABLED:'false',STRATA_DIRECT_CHAMPION_IOC_V2_ENABLED:'true'}])assert.throws(()=>reviewEnvironment({...env,...edit},manifest,bytes,'private-owner'));
});
test('modified binary, manifest or provider identity cannot reach a service or database',()=>{
 assert.throws(()=>reviewEnvironment(env,manifest,Buffer.from('altered'),'private-owner'));
 for(const edit of [{NODE_ENV:'test'},{RAILWAY_GIT_BRANCH:'feature'},{RAILWAY_GIT_COMMIT_SHA:'d'.repeat(40)}])assert.throws(()=>reviewEnvironment({...env,...edit},manifest,bytes,'private-owner'));
 for(const edit of [{dirty:true},{dirty:null},{provenance:'provider-commit-at-build'},{revision:'f'.repeat(40)},{tree:'unknown'},{sourceSha256:''},{executionAuthority:'LIVE'}])
  assert.throws(()=>reviewEnvironment(env,{...manifest,build:{...manifest.build,...edit}},bytes,'private-owner'));
 assert.throws(()=>reviewEnvironment(env,{...manifest,target:'preflight-only'},bytes,'private-owner'));
 assert.throws(()=>reviewEnvironment(env,{...manifest,version:'unknown'},bytes,'private-owner'));
});
test('launcher neither rebinds custody nor installs SQL, changes risk or enables public ingress',()=>{
 const source=readFileSync(new URL('railway-review-launch.mjs',import.meta.url),'utf8');assert.doesNotMatch(source,/['"][0-9a-f]{40}['"]/);
 assert.doesNotMatch(source,/INSERT\s+INTO|UPDATE\s+private\.|CREATE\s+ROLE|0\.0\.0\.0|\bfetch\(/i);
 assert.match(source,/--serve-managed/);assert.match(source,/--service-preflight/);
});

test('explicit paired selection binds both owner modules and both prerequisites to this exact build',()=>{
 const selected={...env,STRATA_DIRECT_OWNER_REVIEW_ENABLED:'true',STRATA_DIRECT_HELD_CASH_ENABLED:'true'};
 const resolve=e=>reviewEnvironment(e,manifest,bytes,'private-owner');
 assert.equal(resolve(selected).STRATA_DIRECT_HELD_CASH_SHA,sha);
 assert.equal(resolve({...selected,STRATA_DIRECT_HELD_LINK_SHA:sha}).STRATA_DIRECT_HELD_LINK_SHA,sha);
 assert.throws(()=>resolve({...selected,STRATA_DIRECT_HELD_LINK_SHA:'d'.repeat(40)}),/conflicting_held_link_revision/);
 assert.throws(()=>resolve({...env,STRATA_DIRECT_HELD_LINK_SHA:sha}),/conflicting_held_link_revision/);
 assert.equal(resolve(env).STRATA_DIRECT_HELD_CASH_SHA,undefined);
 for(const patch of [{STRATA_DIRECT_HELD_CASH_ENABLED:'yes'},{STRATA_DIRECT_HELD_CASH_SHA:'e'.repeat(40)},
  {STRATA_DIRECT_CHAMPION_IOC_V2_ENABLED:'false'},{STRATA_DIRECT_OWNER_RUN_ENABLED:'false'},
  {STRATA_DIRECT_OWNER_REVIEW_ENABLED:'false'},{STRATA_DIRECT_HELD_CASH_ENABLED:'false',STRATA_DIRECT_HELD_CASH_SHA:sha}])
  assert.throws(()=>resolve({...selected,...patch}));
 const h={...manifest,target:'private-held-owner',version:'STRATA_HELD_PRIVATE_V1',executionAuthority:'NONE',activated:false};
 verifyHeldModule(manifest,h,bytes);
 for(const patch of [{target:'private-owner'},{build:{...h.build,revision:'d'.repeat(40)}},
  {build:{...h.build,tree:'a'.repeat(40)}},{executionAuthority:'LIVE'},{activated:true},{bundleSha256:''}])
  assert.throws(()=>verifyHeldModule(manifest,{...h,...patch},bytes));
 assert.throws(()=>verifyHeldModule(manifest,h,Buffer.from('changed')));
});
