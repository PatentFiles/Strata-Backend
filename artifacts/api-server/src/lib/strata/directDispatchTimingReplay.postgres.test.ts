import test from 'node:test';
import assert from 'node:assert/strict';
import {runEconomicDischargeFullCycle} from './heldSupervisorDispatch.postgres.fixture';

// The disposable runner starts a fresh database and fences every external connection.
const [source, lane, adverse, mode] = (process.env.V13_DIRECT_TIMING_CASE ?? '').split('/');
assert.ok(source === 'reviewed' || source === 'durable');
assert.ok(lane === 'serial' || lane === 'overlap' || lane === 'candidate' || lane === 'final_only');
assert.ok(adverse === undefined || adverse === 'duplicate_latency' || adverse === 'wire_expiry' || adverse === 'protective_cycle' || adverse === 'yes_1523' || adverse === 'yes_1523_db' || adverse === 'yes_1523_plan' || adverse === 'yes_1523_work' || adverse === 'yes_1523_lock' || adverse === 'yes_1523_lock_bounded' || adverse === 'mismatch' || adverse === 'revoked' || adverse === 'wire_fee_deadline' || adverse === 'post_exit_resume' || adverse === 'post_exit_stop' || adverse === 'post_commit_overlap' || adverse === 'post_commit_moved' || adverse === 'post_commit_timeout' || adverse === 'post_commit_stop' || adverse === 'post_commit_ab_candidate' || adverse === 'post_commit_ab_expired' || adverse === 'post_commit_ab_serial' || adverse === 'post_commit_fee_stale');
assert.ok(mode===undefined||(mode==='same_rest'&&lane==='candidate'&&(adverse==='yes_1523_lock'||adverse==='yes_1523_lock_bounded')));
test('native direct worker timing and outcome', {timeout:120_000},
  () => runEconomicDischargeFullCycle(false, lane, source === 'durable', adverse, mode==='same_rest'));
