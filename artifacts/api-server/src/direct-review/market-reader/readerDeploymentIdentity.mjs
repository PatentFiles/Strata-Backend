// Pure static checks for both the private reader and its Railway preflight.
// No transport or credential values. Matching metadata cannot attest custody.
const mode='private-market-reader-hosted-v1';
const hex = /^[a-f0-9]{64}$/;
const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/;
const fail = () => {
  throw Error('reader_host_unavailable');
};
const value = (env, key, re) => {
  const s = env[key];
  return typeof s === 'string' && re.test(s) ? s : fail();
};

export function hostedConfigAllowed(env) {
  return env.STRATA_HOSTED_MARKET_READER_MODE===mode&&
    env.STRATA_READER_PRIVATE_SERVICE==='isolated-reader'&&
    env.LIVE_EXECUTION_ENABLED==='false'&&
    env.V13_PRODUCTION_EXECUTION_ENABLED==='false'&&
    env.FORWARD_TEST_PRODUCTION_WORKER_ENABLED==='false';
}

export function readerDeploymentIdentity(env, build) {
  if (
    !hostedConfigAllowed(env) ||
    env.NODE_ENV !== 'production' ||
    env.STRATA_PRIVATE_READER_PROVIDER_ENROLLMENT !== 'explicit-owner-read-only-v1' ||
    env.STRATA_MARKET_READER_DECLARED_PURPOSE !== 'MARKET_DATA_READ_ONLY' ||
    env.STRATA_MARKET_READER_DECLARED_SCOPE !== 'read' ||
    env.STRATA_MARKET_READER_DECLARED_ENDPOINT !== 'POST /trade-api/v2/api_keys' ||
    env.RAILWAY_GIT_BRANCH !== 'main' ||
    env.RAILWAY_GIT_REPO_OWNER !== 'PatentFiles' ||
    env.RAILWAY_GIT_REPO_NAME !== 'Strata-Backend' ||
    build.version !== 'STRATA_BUILD_V1' ||
    build.dirty !== false ||
    build.provenance !== 'git-at-build' ||
    build.executionAuthority !== 'NONE' ||
    !/^[a-f0-9]{40}$/.test(build.revision) ||
    !/^[a-f0-9]{40}$/.test(build.tree) ||
    !hex.test(build.sourceSha256) ||
    env.RAILWAY_GIT_COMMIT_SHA !== build.revision ||
    env.STRATA_READER_EXPECTED_TREE !== build.tree ||
    env.STRATA_READER_EXPECTED_DIGEST !== build.sourceSha256 ||
    Object.keys(env).some(
      (k) =>
        /^(?:PG|DATABASE_URL|SUPABASE_SERVICE|STRATA_DIRECT_|STRATA_FLEX_|STRATA_API_|NODE_TLS_REJECT_UNAUTHORIZED|NODE_EXTRA_CA_CERTS|NODE_OPTIONS|(?:HTTPS?|ALL)_PROXY)/i.test(
          k,
        ) ||
        (/KALSHI/i.test(k) &&
          !['KALSHI_PROVISIONING_API_KEY_ID', 'KALSHI_PROVISIONING_PRIVATE_KEY'].includes(k)),
    )
  )
    return fail();
  const ids = ['PROJECT_ID', 'ENVIRONMENT_ID', 'SERVICE_ID', 'VOLUME_ID'].map((name) => {
    const actual = value(env, 'RAILWAY_' + name, uuid);
    return actual === env['STRATA_MARKET_READER_EXPECTED_' + name] ? actual : fail();
  });
  value(env, 'RAILWAY_DEPLOYMENT_ID', uuid);
  const project = value(env, 'STRATA_READER_SUPABASE_PROJECT', /^[a-z0-9]{20}$/);
  const supabaseUrl = 'https://' + project + '.supabase.co';
  const subaccount = Number(value(env, 'STRATA_MARKET_READER_DECLARED_SUBACCOUNT', /^[1-9]\d?$/));
  if (subaccount > 63) return fail();
  const root = value(env, 'RAILWAY_VOLUME_MOUNT_PATH', /^\/[A-Za-z0-9_-]{1,36}$/);
  const issuerReviewDigest = value(env, 'STRATA_READER_ISSUER_REVIEW_DIGEST', hex);
  return {ids, root, issuerReviewDigest, subaccount, supabaseUrl};
}
