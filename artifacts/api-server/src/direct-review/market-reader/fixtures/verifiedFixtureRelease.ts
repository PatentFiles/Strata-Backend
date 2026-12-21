// This module belongs exclusively to the two disposable tests. Require the
// three clean outputs from this checkout before seeding synthetic scopes.
// A matching local checkout does not attest to a running provider deployment.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

export function verifiedFixtureRelease() {
  const git = (...args: string[]) =>
    execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const revision = git('rev-parse', 'HEAD'),
    tree = git('rev-parse', 'HEAD^{tree}');
  assert.match(revision, /^[a-f0-9]{40}$/);
  assert.match(tree, /^[a-f0-9]{40}$/);
  assert.equal(git('status', '--porcelain', '--untracked-files=normal'), '', 'dirty_fixture_checkout');
  const components = ['build', 'direct-owner-private', 'private-reader'];
  for (const component of components) {
    const envelope = JSON.parse(readFileSync('dist/' + component + '-manifest.json', 'utf8'));
    const source = component === 'build' ? envelope : envelope.build;
    assert.equal(source.revision, revision);
    assert.equal(source.tree, tree);
    assert.equal(source.provenance, 'git-at-build');
    assert.equal(source.executionAuthority, 'NONE');
    assert.equal(source.dirty, false);
    assert.match(source.sourceSha256, /^[a-f0-9]{64}$/);
  }
  console.log(JSON.stringify({ fixtureRelease: revision, tree, components, executionAuthority: 'NONE' }));
  return revision;
}
