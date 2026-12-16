import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {connectionOptions, releasePins} from '../src/successorWorkerPreflight.mjs';

const release = '2'.repeat(40), tree = 'b'.repeat(40), host = 'db.' + 'a'.repeat(20) + '.supabase.co';
const args = ['before-close',release,tree,'1'.repeat(40),randomUUID(),'3',randomUUID(),randomUUID(),randomUUID(),host];
const env = {RAILWAY_GIT_REPO_OWNER:'PatentFiles',RAILWAY_GIT_REPO_NAME:'Strata-Backend',
  RAILWAY_GIT_BRANCH:'main',RAILWAY_GIT_COMMIT_SHA:release,RAILWAY_PROJECT_ID:args[6],
  RAILWAY_ENVIRONMENT_ID:args[7],RAILWAY_SERVICE_ID:args[8],RAILWAY_DEPLOYMENT_ID:randomUUID(),
  STRATA_RESTRICTED_RUNTIME_AUTH:'true', STRATA_SHARED_DRAIN_ENABLED:'false',
  LIVE_EXECUTION_ENABLED:'false', V13_PRODUCTION_EXECUTION_ENABLED:'false',
  FORWARD_TEST_PRODUCTION_WORKER_ENABLED:'false', STRATA_AUTOMATIC_WITHDRAWALS_ENABLED:'false',
  STRATA_OWNER_SELF_ACTIVATION_ENABLED:'false'};
const manifest = {version:'STRATA_BUILD_V1',revision:release,tree,dirty:false,
  provenance:'git-at-build',executionAuthority:'NONE',sourceSha256:'1'.repeat(64)};
const check = (a=args, e={}, m={}) => releasePins(a,{...env,...e},{...manifest,...m});

test('disjoint phase pins and exact disable-to-closed generation', () => {
  assert.equal(check().generation,'3');
  const enrolled = ['enrolled', ...args.slice(1)];
  assert.equal(check(enrolled,{STRATA_SHARED_REACTIVATION_SHA:release}).generation,'5');
  assert.throws(()=>check(enrolled));
  assert.throws(()=>check(args,{STRATA_SHARED_REACTIVATION_SHA:release}));
  for (const invalid of ['unknown','0','-3','03','9223372036854775806']) {
    const a = [...args]; a[5] = invalid; assert.throws(()=>check(a));
  }
  assert.throws(()=>check(['other', ...args.slice(1)]));
  assert.throws(()=>check([...args, 'extra']));
});

test('reject incomplete provider, unclean build or any execution permission', () => {
  for (const k of Object.keys(env)) assert.throws(()=>check(args,{[k]:undefined}), k);
  for (const k of ['LIVE_EXECUTION_ENABLED','V13_PRODUCTION_EXECUTION_ENABLED',
      'FORWARD_TEST_PRODUCTION_WORKER_ENABLED','STRATA_AUTOMATIC_WITHDRAWALS_ENABLED',
      'STRATA_OWNER_SELF_ACTIVATION_ENABLED','STRATA_SHARED_DRAIN_ENABLED'])
    assert.throws(()=>check(args,{[k]:'true'}), k);
  for (const k of ['RAILWAY_PROJECT_ID','RAILWAY_ENVIRONMENT_ID','RAILWAY_SERVICE_ID'])
    assert.throws(()=>check(args,{[k]:randomUUID()}), k);
  for (const m of [{tree:release},{revision:tree},{dirty:null},{dirty:true},{provenance:'source-digest-only'},
      {executionAuthority:'LIVE'}]) assert.throws(()=>check(args,{},m));
});

test('direct authenticated transport only, never accept host overrides or role substitution', () => {
  const pin = check();
  const user = 'strata_successor_' + release;
  const sample = 'postgresql://' + user + ':' + randomUUID() + '@' + host + '/postgres?sslmode=verify-full';
  const options = connectionOptions(pin,{DATABASE_URL:sample});
  assert.equal(options.ssl.servername,host);
  assert.equal(options.ssl.rejectUnauthorized,true);
  assert.equal(options.user,user);
  for (const url of [sample.replace(host,'localhost'),sample.replace(host,host+'.example.org'),
      sample.replace(host,host+':6543'),sample.replace(user,'postgres'),sample.replace(user,'strata_api_runtime'),
      sample.replace('verify-full','require'),sample+'&host=localhost',sample+'&options=other'])
    assert.throws(()=>connectionOptions(pin,{DATABASE_URL:url}));
  assert.throws(()=>connectionOptions(pin,{DATABASE_URL:sample,NODE_TLS_REJECT_UNAUTHORIZED:'0'}));
});
