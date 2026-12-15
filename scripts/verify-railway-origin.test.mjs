import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync, mkdirSync} from 'node:fs';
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
