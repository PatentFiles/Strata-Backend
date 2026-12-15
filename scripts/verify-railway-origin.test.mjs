import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {copyFileSync, existsSync, mkdtempSync, rmSync, writeFileSync, mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {checkOrigin} from './verify-railway-origin.mjs';

test('only the independently pinned clean Git root matches the supplied provider record', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'origin-check-'));
  t.after(() => rmSync(cwd, {recursive: true, force: true}));
  const git = (...args) => execFileSync('git', args, {cwd, encoding: 'utf8'}).trim();
  git('init', '-q', '-b', 'main');
  writeFileSync(join(cwd, 'tracked'), 'a');
  git('add', 'tracked');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'commit.gpgSign=false', 'commit', '-qm', 'fixture');
  const commit = git('rev-parse', 'HEAD'), tree = git('rev-parse', 'HEAD^{tree}');
  const fixture = {RAILWAY_GIT_REPO_OWNER: 'PatentFiles', RAILWAY_GIT_REPO_NAME: 'Strata-Backend',
    RAILWAY_GIT_BRANCH: 'main', RAILWAY_GIT_COMMIT_SHA: commit};
  const verify = () => checkOrigin([commit, tree], fixture, cwd);
  assert.deepEqual(verify(), {commit, tree, clean: true, executionAuthority: 'NONE'});
  for (const k of Object.keys(fixture)) for (const value of [undefined, 'other'])
    assert.throws(() => checkOrigin([commit, tree], {...fixture, [k]: value}, cwd));
  assert.throws(() => checkOrigin([commit, commit], fixture, cwd));
  assert.throws(() => checkOrigin([tree, tree], {...fixture, RAILWAY_GIT_COMMIT_SHA: tree}, cwd));
  mkdirSync(join(cwd, 'nested'));
  assert.throws(() => checkOrigin([commit, tree], fixture, join(cwd, 'nested')));
  writeFileSync(join(cwd, 'tracked'), 'changed');
  assert.throws(verify);
  git('add', 'tracked');
  assert.throws(verify);
  git('restore', '--staged', '--worktree', 'tracked');
  writeFileSync(join(cwd, 'extra'), 'unexpected');
  assert.throws(verify);
  rmSync(join(cwd, 'extra'));
  assert.equal(verify().clean, true);
});

// Synthetic provider fields exercise matching only. Railway must independently
// supply them for a real deployment. No service or database runs in this test.
test('the verified build entrypoint refuses wrong origins, dirty outputs and partial receipts', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'verified-build-'));
  t.after(() => rmSync(cwd, {recursive: true, force: true}));
  const git = (...args) => execFileSync('git', args, {cwd, encoding: 'utf8'}).trim();
  git('init', '-q', '-b', 'main');
  mkdirSync(join(cwd, 'scripts'));
  for (const file of ['build-railway-origin.mjs', 'verify-railway-origin.mjs', 'build-metadata.mjs'])
    copyFileSync(new URL(file, import.meta.url), join(cwd, 'scripts', file));
  const api = join(cwd, 'artifacts/api-server');
  mkdirSync(join(api, 'scripts'), {recursive: true});
  // Minimal compiler fixture records actual Git metadata and never loads an app.
  writeFileSync(join(api, 'scripts/build-direct-review.mjs'), `
    import {captureBuildMetadata} from '../../../scripts/build-metadata.mjs';
    import {existsSync, mkdirSync, writeFileSync} from 'node:fs';
    import {createHash} from 'node:crypto';
    const m = captureBuildMetadata('.', ['scripts']);
    const bytes = 'fixture';
    mkdirSync('artifacts/api-server/dist', {recursive: true});
    writeFileSync('artifacts/api-server/dist/direct-review.cjs', bytes);
    if (existsSync('mutate')) writeFileSync('unexpected', 'late');
    console.log(JSON.stringify({...m, component:'direct-review', target:'preflight-only',
      dirty: existsSync('unknown') ? null : m.dirty, sourceDigest:m.sourceSha256,
      bundleDigest:createHash('sha256').update(bytes).digest('hex')}));
  `);
  writeFileSync(join(cwd, '.gitignore'), 'dist/\n');
  const commit = () => {
    git('add', '.');
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
      '-c', 'commit.gpgSign=false', 'commit', '-qm', 'fixture');
    return [git('rev-parse', 'HEAD'), git('rev-parse', 'HEAD^{tree}')];
  };
  const [sha, tree] = commit();
  const run = (revision, expectedTree, overrides = {}, target = 'preflight-only') =>
    spawnSync(process.execPath, ['scripts/build-railway-origin.mjs', target, revision, expectedTree], {
      cwd, encoding:'utf8', env: {PATH: process.env.PATH, RAILWAY_GIT_BRANCH:'main',
        RAILWAY_GIT_REPO_OWNER:'PatentFiles', RAILWAY_GIT_REPO_NAME:'Strata-Backend',
        RAILWAY_GIT_COMMIT_SHA:revision, ...overrides}});
  const output = join(api, 'dist/direct-review.cjs');
  function refused(r) {
    assert.equal(r.status, 1);
    assert.equal(r.stdout, '');
    assert.equal(r.stderr.trim(), 'verified_railway_build_refused');
  }
  for (const key of ['RAILWAY_GIT_REPO_OWNER','RAILWAY_GIT_REPO_NAME','RAILWAY_GIT_COMMIT_SHA','RAILWAY_GIT_BRANCH'])
    for (const value of [undefined, 'wrong']) refused(run(sha, tree, {[key]: value}));
  refused(run(sha, sha));
  refused(run(tree, tree));
  refused(run(sha, tree, {}, 'start'));
  assert.equal(existsSync(output), false);
  const verified = run(sha, tree);
  assert.equal(verified.status, 0);
  const r = JSON.parse(verified.stdout);
  assert.deepEqual([r.commit, r.tree, r.dirty, r.executionAuthority], [sha, tree, false, 'NONE']);
  refused(run(sha, tree)); // no recycled artifact
  rmSync(output);
  writeFileSync(join(cwd, 'unknown'), 'partial');
  refused(run(...commit()));
  assert.equal(existsSync(output), true);
  rmSync(output);
  rmSync(join(cwd, 'unknown'));
  writeFileSync(join(cwd, 'mutate'), 'after capture');
  refused(run(...commit()));
  assert.equal(existsSync(join(cwd, 'unexpected')), true);
});
