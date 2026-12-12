import test from 'node:test';
import assert from 'node:assert/strict';
import {selectDirectPrecisionSizing} from './directPrecisionRollout';
const scope={ownerId:'11111111-1111-4111-8111-111111111111',accountId:'fixture-a',releaseSha:'b'.repeat(40)};
test('exact owner, account and release must opt in; disabled by default',()=>{
 const env={STRATA_DIRECT_PRECISION_OWNER_ID:scope.ownerId,STRATA_DIRECT_PRECISION_ACCOUNT_ID:scope.accountId,
  STRATA_DIRECT_PRECISION_RELEASE_SHA:scope.releaseSha,RAILWAY_GIT_COMMIT_SHA:scope.releaseSha};
 assert.equal(selectDirectPrecisionSizing(scope,{}),false);
 assert.equal(selectDirectPrecisionSizing(scope,env),true);
 assert.equal(selectDirectPrecisionSizing({...scope,accountId:'fixture-b'},env),false);
 assert.equal(selectDirectPrecisionSizing({...scope,ownerId:'22222222-2222-4222-8222-222222222222'},env),false);
 assert.equal(selectDirectPrecisionSizing(scope,{...env,RAILWAY_GIT_COMMIT_SHA:'c'.repeat(40)}),false);
});
