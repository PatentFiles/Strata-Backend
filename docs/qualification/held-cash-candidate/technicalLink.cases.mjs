import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

// Node 24, offline. Read only the case setup and assertion wrapper from the
// original PG17 test. Always rebuild the predicate from the operator source.
function generate(source, fixture) {
  const args = ('subject account terminal binding policy cents stake_rev epoch expected_decision ' +
    'expected_until next_slot next_until next_sha next_source old_digest next_binding ' +
    'prior_decision acct_revision lease_fence exec_fp verify_fp renewal_slot new_digest').split(' ');
  const once = (text, marker) => {
    const i = text.indexOf(marker);
    assert.ok(i >= 0 && i === text.lastIndexOf(marker), 'Unexpected SQL layout: ' + marker);
    return i;
  };
  const prefix = fixture.slice(0, once(fixture, '\ninput AS MATERIALIZED (') + 1);
  const suffix = fixture.slice(once(fixture, '\n ) AS answer\n'));
  const raw = source.slice(once(source, '\nWITH input AS MATERIALIZED (') + 6).trimEnd();
  assert.equal(once(raw, ';'), raw.length - 1);
  const left = once(raw, ', visible AS (');
  const right = once(raw, ', matched AS MATERIALIZED (');
  assert.ok(left < right);
  // The synthetic CTEs have no catalog ACLs. Simulate the visibility boundary only.
  const projected = raw.slice(0, left) +
    ", visible AS (SELECT t.label<>'partial_visibility' AS full_read)" + raw.slice(right, -1);
  const used = new Set();
  const sql = projected.replace(/\b(?:private|public)\.(\w+)/g, (_, relation) => {
    assert.ok(prefix.includes('\nfx_' + relation + ' AS MATERIALIZED ('), 'Missing fixture: ' + relation);
    return 'fx_' + relation;
  }).replace(/\$(\d+)/g, (_, n) => {
    const name = args[Number(n) - 1];
    assert.ok(name, 'Unbound parameter');
    used.add(name);
    return '(SELECT ' + name + ' FROM args)';
  });
  assert.equal(used.size, args.length);
  const result = prefix + sql + suffix;
  assert.doesNotMatch(result, /\b(?:private|public)\.|\$\d+/i);
  assert.equal(once(result, ';'), result.trimEnd().length - 1);
  return result;
}

const read = file => readFileSync(new URL(file, import.meta.url), 'utf8');
const fixture = read('technicalLink.cases.sql');
const sql = generate(read('technicalLink.precondition.sql'), fixture);
process.stdout.write(sql);
