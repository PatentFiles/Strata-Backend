// Optional build command, run inside the fresh checkout before and after the build.
// Pass the independently reviewed commit and tree. Never assign Railway's variables.
import {execFileSync} from 'node:child_process';
import {realpathSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

export function checkOrigin(args, provider, cwd = process.cwd()) {
  const [commit, tree] = args;
  const valid = v => typeof v === 'string' && /^[a-f0-9]{40}$/.test(v);
  if (args.length !== 2 || !valid(commit) || !valid(tree) ||
      provider.RAILWAY_GIT_COMMIT_SHA !== commit ||
      provider.RAILWAY_GIT_REPO_OWNER?.toLowerCase() !== 'patentfiles' ||
      provider.RAILWAY_GIT_REPO_NAME?.toLowerCase() !== 'strata-backend' ||
      provider.RAILWAY_GIT_BRANCH !== 'main')
    throw Error('provider_origin_mismatch');

  const git = (...argv) => execFileSync('git', ['--no-replace-objects', ...argv], {
    cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    env: {PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: ''}
  }).trim();
  if (git('rev-parse', '--show-toplevel') !== realpathSync(cwd) ||
      git('rev-parse', 'HEAD') !== commit || git('rev-parse', 'HEAD^{tree}') !== tree ||
      git('status', '--porcelain', '--untracked-files=all') !== '')
    throw Error('checkout_mismatch');
  return {commit, tree, clean: true, executionAuthority: 'NONE'};
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    console.log(JSON.stringify(checkOrigin(process.argv.slice(2), process.env)));
  } catch {
    console.error('build_origin_refused');
    process.exitCode = 1;
  }
}
