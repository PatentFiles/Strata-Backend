/** Run the existing production-ledger acceptance suite, with the
 * additive V3 schema installed in a brand-new disposable PostgreSQL cluster.
 * This proves old-row behavior, not a live mixed-history strategy cutover. */
import {before} from 'node:test';
import {readFileSync} from 'node:fs';
import {pool} from '@workspace/db';
import '../../v13-production/acceptance.test';
before(async()=>{
 await pool.query(readFileSync('../../sql/strata_warren_v3_native_execution.sql','utf8'));
});
