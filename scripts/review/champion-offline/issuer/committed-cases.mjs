// Only invoked inside check-pg17's empty-environment Unix-socket cluster.
// Never apply the installer, reference issuance function, or production grants.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

export async function realColumns(admin, root) {
  assert.equal(
    (
      await admin.query(`SELECT current_database()='v13_disposable_321' AND current_user='v13_test'
    AND session_user=current_user AND inet_server_addr() IS NULL AND current_setting('listen_addresses')=''
    AND to_regclass('pg_temp.seed') IS NOT NULL AND current_setting('server_version_num')::int/10000=17 AS ok`)
    ).rows[0].ok,
    true,
  );
  const text = readFileSync(
    new URL('docs/operations/flex-issuer-candidate/01-default-off-schema.sql', root),
    'utf8',
  );
  assert.equal(
    createHash('sha256').update(text).digest('hex'),
    '6ea0117fb0733bb53497ee061b19ed8fc04840bfd068bc120ae0d0f4197c6290',
  );
  const tables = text.match(/CREATE TABLE private\.strata_champion_flex_[^;]+;/g);
  assert.equal(tables.length, 4);
  await admin.query(`
    ALTER TABLE private.strata_owner_arm_attempt ADD PRIMARY KEY(request_id);
    ALTER TABLE private.strata_champion_flex_staged_receipt_v3 RENAME TO seed_staged;
    ALTER TABLE private.strata_champion_flex_transition_v3 RENAME TO seed_transition;
    ALTER TABLE private.strata_champion_flex_ready_v3 RENAME TO seed_ready;
    DROP TABLE private.strata_champion_flex_active_run_v3;
    ${tables.join('\n')}
    INSERT INTO private.strata_champion_flex_staged_receipt_v3
      SELECT (jsonb_populate_record(NULL::private.strata_champion_flex_staged_receipt_v3,to_jsonb(t))).* FROM private.seed_staged t;
    INSERT INTO private.strata_champion_flex_transition_v3
      SELECT (jsonb_populate_record(NULL::private.strata_champion_flex_transition_v3,
              to_jsonb(t)||jsonb_build_object('cash_evidence_digest',repeat('6',64)))).* FROM private.seed_transition t;
    INSERT INTO private.strata_champion_flex_ready_v3
      SELECT (jsonb_populate_record(NULL::private.strata_champion_flex_ready_v3,to_jsonb(t))).* FROM private.seed_ready t;
    DROP TABLE private.seed_staged,private.seed_transition,private.seed_ready;
  `);
}

export async function compare({ admin, observer, locker, open, args, probe, fresh, sleep, sql }) {
  await admin.query(sql('committed-worker.fixture'));
  const worker = open('v13_check_worker');
  await worker.connect();
  const [owner, request, session, expiry, release, binding, slot] = args;
  const baseline = [owner, request, session, expiry, release, binding, slot];
  const holder = randomUUID(),
    fence = 10,
    checks = [];
  let expiryHoldMs;
  const mark = (name) => checks.push(name);
  const denyPrivilege = async (client, query) => {
    await assert.rejects(client.query(query), (e) => e.code === '42501');
  };
  async function inspect(input) {
    await worker.query("BEGIN ISOLATION LEVEL READ COMMITTED; SET LOCAL lock_timeout='1800ms'");
    try {
      return (
        await worker.query(
          'SELECT private.review_committed($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) AS result',
          input,
        )
      ).rows[0].result;
    } finally {
      await worker.query('ROLLBACK');
    }
  }
  // The external fixture alone records an inert observation. The issuer has
  // no registry write permission and never acquires one, even temporarily.
  async function record(input, scope, rollback) {
    await observer.query('BEGIN ISOLATION LEVEL READ COMMITTED');
    try {
      const observed = (
        await observer.query('SELECT private.review_scope($1,$2,$3,$4,$5,$6,$7,$8) AS v', input.slice(0, 8))
      ).rows[0].v;
      assert.deepEqual(observed, scope);
      assert.equal(observed.permissionRecorded, false);
      assert.equal(observed.executionAuthority, false);
      await admin.query('BEGIN');
      try {
        const result = await admin.query(
          `
          INSERT INTO private.strata_champion_flex_active_run_v3(
            receipt_id,request_id,account_id,owner_id,control_epoch,release_sha,policy_id,policy_hash,
            saved_receipt_id,stake_revision,stake_cents,fee_model_id,fee_digest,cash_digest,owner_session_digest,
            custody_id,issued_at,start_by)
          SELECT $1,b.request_id,b.account_id,b.owner_id,b.control_epoch,b.release_sha,a.policy_id,b.policy_hash,
            b.saved_receipt_id,b.stake_revision,b.stake_cents,b.fee_model_id,b.fee_digest,a.evidence_digest,b.owner_session_digest,
            $2,clock_timestamp(),to_timestamp($3::numeric/1000)
          FROM private.strata_champion_flex_ready_v3 b JOIN public.v13_production_account a ON a.id=b.account_id
          WHERE b.request_id=$4 AND b.stake_revision=$5 AND b.stake_cents=$6
          RETURNING execution_authority`,
          [input[8], slot, scope.expiresMs, request, scope.revision, scope.cents],
        );
        assert.deepEqual(result.rows, [{ execution_authority: false }]);
        await admin.query(rollback ? 'ROLLBACK' : 'COMMIT');
      } catch (e) {
        await admin.query('ROLLBACK');
        throw e;
      }
    } finally {
      await observer.query('ROLLBACK');
    }
  }
  const setPhase = async (started) => {
    await admin.query('BEGIN');
    try {
      await admin.query('UPDATE private.strata_owner_arm_attempt SET state=$1', [
        started ? 'STARTED' : 'READY',
      ]);
      await admin.query(
        'UPDATE private.kalshi_account_worker_lease SET state=$1,arm_requested=$2,holder_id=$3,heartbeat_at=clock_timestamp(),fencing_token=$4',
        started ? ['owned', true, holder, fence] : ['released', false, null, fence - 1],
      );
      await admin.query('COMMIT');
    } catch (e) {
      await admin.query('ROLLBACK');
      throw e;
    }
  };
  async function blocked(input, sql, commit, expiresMs) {
    await locker.query('BEGIN');
    await locker.query(sql);
    const pending = inspect(input);
    let seen = false;
    try {
      for (let i = 0; i < 80; i++) {
        if (
          (
            await admin.query('SELECT $1::int=ANY(pg_blocking_pids($2)) AS wait', [
              locker.processID,
              worker.processID,
            ])
          ).rows[0].wait
        ) {
          seen = true;
          break;
        }
        await sleep(4);
      }
      if (expiresMs) {
        assert(seen && Date.now() < expiresMs, 'fixture must reach the lock before expiry');
        const before = Date.now();
        await sleep(expiresMs - before + 40);
        expiryHoldMs = Date.now() - before;
      }
    } finally {
      await locker.query(commit ? 'COMMIT' : 'ROLLBACK');
    }
    const result = await pending;
    assert(seen, 'worker did not block on the changing row');
    return result;
  }
  try {
    for (const client of [observer, worker]) {
      await denyPrivilege(client, 'SELECT * FROM private.strata_champion_flex_active_run_v3');
      await denyPrivilege(client, 'INSERT INTO private.strata_champion_flex_active_run_v3 DEFAULT VALUES');
    }
    await denyPrivilege(worker, 'SELECT private.review_scope(NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL)');
    await denyPrivilege(
      observer,
      'SELECT private.review_committed(NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL)',
    );
    mark('isolated_roles');
    const change = async (query, reset, input, name) => {
      await admin.query(query);
      assert.equal(await inspect(input), null, name);
      await admin.query(reset);
      mark(name);
    };
    for (const [cents, revision] of [
      [2001, 4],
      [2503, 9],
    ]) {
      if (cents === 2503) {
        // Distinct synthetic case. Reset fixture data only, never an installed registry.
        await setPhase(false);
        await admin.query(`BEGIN;
          DELETE FROM private.strata_champion_flex_active_run_v3;
          UPDATE public.strata_configured_stake SET configured_stake_cents=2503,revision=9;
          UPDATE public.v13_live_money_policy SET max_entry_stake_cents=2503,max_entry_all_in_cents=2503;
          UPDATE private.strata_owner_arm_attempt SET final_stake_cents=2503;
          UPDATE private.strata_champion_flex_staged_receipt_v3 SET configured_stake_revision=8,stake_cents=2503,transition_xid=pg_current_xact_id();
          UPDATE private.strata_champion_flex_transition_v3 SET prior_stake_revision=8,stake_cents=2503,transition_xid=pg_current_xact_id();
          UPDATE private.strata_champion_flex_ready_v3 SET stake_revision=9,stake_cents=2503;
          COMMIT;`);
      }
      await fresh();
      if (cents === 2503)
        await admin.query(
          "UPDATE public.v13_production_account SET reconciled_at=clock_timestamp()-interval '4 seconds'",
        );
      const read = await probe();
      assert.equal(read.cents, cents);
      assert.equal(read.revision, revision);
      assert.equal(read.executionAuthority, false);
      const input = [...baseline, read.previewDigest, randomUUID(), holder, fence];
      if (cents === 2001) {
        await record(input, read, true);
        await setPhase(true);
        assert.equal(await inspect(input), null);
        await setPhase(false);
        mark('rolled_back_receipt_absent');
      }
      await record(input, read, false);
      assert.equal(await probe(), null);
      assert.equal(await inspect(input), null);
      mark('duplicate_preview_and_prestart_refused_' + cents);
      await setPhase(true);
      const expected = {
        policyId: 'class-flex-v3-' + release + '-' + 'd'.repeat(64),
        policyHash: 'a'.repeat(64),
        previewDigest: read.previewDigest,
        cents,
        revision,
        executionAuthority: false,
        permissionRecorded: false,
      };
      assert.deepEqual(await inspect(input), expected);
      mark('same_committed_scope_' + cents + '_rev_' + revision);
      if (cents === 2503) {
        assert.equal(
          await blocked(input, 'UPDATE public.strata_configured_stake SET revision=10', true),
          null,
        );
        mark('concurrent_committed_revision_refused');
        await admin.query('UPDATE public.strata_configured_stake SET revision=9');
        assert.deepEqual(await inspect(input), expected);
        assert.equal(
          await blocked(
            input,
            'SELECT id FROM private.strata_direct_review_custody_v1 FOR UPDATE',
            false,
            read.expiresMs,
          ),
          null,
        );
        mark('expires_during_confirmed_lock_wait');
        continue;
      }
      for (const [idx, value, name] of [
        [0, randomUUID(), 'owner'],
        [1, randomUUID(), 'request'],
        [2, '0'.repeat(64), 'session'],
        [3, expiry + 1, 'retimed_expiry'],
        [4, '1'.repeat(40), 'release'],
        [5, { ...binding, serviceId: randomUUID() }, 'provider'],
        [6, randomUUID(), 'custody'],
        [7, '0'.repeat(64), 'scope_digest'],
        [8, randomUUID(), 'receipt'],
        [9, randomUUID(), 'holder'],
        [10, fence + 1, 'fence'],
      ]) {
        const m = [...input];
        m[idx] = value;
        assert.equal(await inspect(m), null, name);
        mark(name);
      }
      await change(
        'UPDATE public.v13_production_account SET subaccount=2',
        'UPDATE public.v13_production_account SET subaccount=1',
        input,
        'wrong_fixture_subaccount',
      );
      await change(
        'UPDATE public.v13_production_account SET exchange_index=1',
        'UPDATE public.v13_production_account SET exchange_index=2',
        input,
        'wrong_fixture_index',
      );
      await change(
        "UPDATE public.v13_live_money_policy SET entry_limit_source='SIGNAL_REFERENCE_OFFER'",
        "UPDATE public.v13_live_money_policy SET entry_limit_source='DIRECT_CHAMPION_FLEX_ALL_IN_V1'",
        input,
        'predecessor_refused',
      );
      await change(
        'UPDATE public.strata_configured_stake SET revision=3',
        'UPDATE public.strata_configured_stake SET revision=4',
        input,
        'prior_revision_refused',
      );
      await change(
        'UPDATE private.strata_champion_flex_ready_v3 SET stake_revision=5',
        'UPDATE private.strata_champion_flex_ready_v3 SET stake_revision=4',
        input,
        'stale_ready',
      );
      await change(
        'UPDATE private.strata_champion_flex_active_run_v3 SET owner_id=gen_random_uuid()',
        'UPDATE private.strata_champion_flex_active_run_v3 SET owner_id=(SELECT owner FROM seed)',
        input,
        'other_owner_row',
      );
      await change(
        "UPDATE private.strata_champion_flex_active_run_v3 SET account_id='strata-account-'||repeat('5',24)",
        'UPDATE private.strata_champion_flex_active_run_v3 SET account_id=(SELECT id FROM public.v13_production_account)',
        input,
        'other_account_row',
      );
      await change(
        "UPDATE private.strata_champion_flex_active_run_v3 SET owner_session_digest=repeat('5',64)",
        'UPDATE private.strata_champion_flex_active_run_v3 SET owner_session_digest=(SELECT session FROM seed)',
        input,
        'other_session_row',
      );
      await change(
        "UPDATE private.kalshi_account_worker_lease SET credential_fingerprint=repeat('5',64)",
        "UPDATE private.kalshi_account_worker_lease SET credential_fingerprint=repeat('b',64)",
        input,
        'replaced_credential',
      );
      await change(
        "UPDATE private.strata_champion_flex_active_run_v3 SET policy_hash=repeat('5',64)",
        "UPDATE private.strata_champion_flex_active_run_v3 SET policy_hash=repeat('a',64)",
        input,
        'other_policy',
      );
      await change(
        'UPDATE private.strata_champion_flex_active_run_v3 SET revoked_at=clock_timestamp()',
        'UPDATE private.strata_champion_flex_active_run_v3 SET revoked_at=NULL',
        input,
        'revoked_run',
      );
      await change(
        'UPDATE private.strata_durable_owner_fee_state SET entry_revoked=true WHERE model_id=(SELECT model FROM seed)',
        'UPDATE private.strata_durable_owner_fee_state SET entry_revoked=false WHERE model_id=(SELECT model FROM seed)',
        input,
        'fee_revoked',
      );
      await change(
        'UPDATE public.v13_production_account SET kill_switch=true',
        'UPDATE public.v13_production_account SET kill_switch=false',
        input,
        'stopped',
      );
      await change(
        'UPDATE public.v13_production_account SET reserved_micros=1',
        'UPDATE public.v13_production_account SET reserved_micros=0',
        input,
        'reserved',
      );
      await change(
        "UPDATE private.kalshi_account_worker_lease SET heartbeat_at=clock_timestamp()-interval '5 seconds'",
        'UPDATE private.kalshi_account_worker_lease SET heartbeat_at=clock_timestamp()',
        input,
        'stale_lease',
      );
      assert.deepEqual(
        await blocked(input, 'UPDATE public.strata_configured_stake SET revision=6', false),
        expected,
      );
      mark('concurrent_revision_rollback_original_visible');
    }
    assert.equal(
      (
        await admin.query(
          'SELECT count(*)::int n FROM private.strata_champion_flex_active_run_v3 WHERE execution_authority',
        )
      ).rows[0].n,
      0,
    );
    assert.equal(
      (await admin.query('SELECT count(*)::int n FROM private.strata_champion_flex_active_run_v3')).rows[0].n,
      1,
    );
    assert.equal(checks.length, 35);
    return {
      checks,
      scopeComparisons: checks.length,
      expiryHoldMs,
      storedPermissions: 0,
      syntheticInertRows: 1,
    };
  } finally {
    await worker.end();
  }
}
