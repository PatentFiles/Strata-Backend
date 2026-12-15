// Opt in from a fresh, frozen-dependency checkout. Do not start the server.
// Pins must come from release review independently of the Railway build record.
// node scripts/build-railway-origin.mjs backend|preflight-only|private-owner COMMIT TREE
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync, readFileSync, realpathSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {checkOrigin} from './verify-railway-origin.mjs';

function build([target, ...pins]) {
  const backend = target === 'backend';
  if ((!backend && target !== 'preflight-only' && target !== 'private-owner') ||
      realpathSync('.') !== realpathSync(fileURLToPath(new URL('../', import.meta.url))))
    throw Error('build_target_mismatch');
  const {commit, tree} = checkOrigin(pins, process.env);
  const dist = 'artifacts/api-server/dist/';
  const artifact = dist + (backend ? 'index.mjs' :
    target === 'private-owner' ? 'direct-owner-private.cjs' : 'direct-review.cjs');
  const manifest = dist + 'build-manifest.json';
  if (existsSync(artifact) || (backend && existsSync(manifest))) throw Error('fresh_build_required');

  // The compiler must observe Git itself. No provider fallback, runtime secrets,
  // arbitrary build command, inherited Git override or worker startup.
  const env = {PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR,
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_NO_REPLACE_OBJECTS: '1',
    GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: ''};
  const run = (file, args) => execFileSync(file, args, {env, encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 8 * 1024 * 1024}).trim();
  let result;
  if (backend) {
    if (run('pnpm', ['--version']) !== '9.15.9') throw Error('pnpm_version_mismatch');
    run('pnpm', ['--filter', '@workspace/api-server', 'run', 'build']);
    result = JSON.parse(readFileSync(manifest, 'utf8'));
    if (result.provenance !== 'git-at-build' || result.executionAuthority !== 'NONE')
      throw Error('backend_provenance_mismatch');
  } else {
    result = JSON.parse(run(process.execPath, ['artifacts/api-server/scripts/build-direct-review.mjs',
      ...(target === 'private-owner' ? ['--private-owner'] : [])]));
    if (result.component !== 'direct-review' || result.target !== target || result.executionAuthority !== 'NONE')
      throw Error('issuer_target_mismatch');
  }
  checkOrigin(pins, process.env);
  const sourceDigest = backend ? result.sourceSha256 : result.sourceDigest;
  const bytes = readFileSync(artifact);
  const bundleDigest = createHash('sha256').update(bytes).digest('hex');
  if (!bytes.length || (!backend && bundleDigest !== result.bundleDigest) ||
      result.revision !== commit || result.tree !== tree || result.dirty !== false ||
      typeof sourceDigest !== 'string' || !/^[a-f0-9]{64}$/.test(sourceDigest))
    throw Error('build_receipt_mismatch');
  return {target, commit, tree, dirty: false, sourceDigest, bundleDigest, executionAuthority: 'NONE'};
}

try {
  console.log(JSON.stringify(build(process.argv.slice(2))));
} catch {
  console.error('verified_railway_build_refused');
  process.exitCode = 1;
}
