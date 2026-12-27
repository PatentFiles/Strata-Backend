// Offline assembly only. No session, credentials or account information.
// Emit exactly one installation transaction, defaulting to rollback.
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {heldMigration} from '../../../artifacts/api-server/src/lib/strata/heldMigration.ts';
const read=name=>readFileSync(new URL(name,import.meta.url),'utf8');
const queue=read('heldCashQueue.review.sql');
if(createHash('sha256').update(queue).digest('hex')!=='1685ce65f208f245649d47e782886fbe47ecbf43c8f15fa0100571819747d189')
 throw Error('unreviewed_held_cash_queue');
const [mode,...extra]=process.argv.slice(2);
if(extra.length||(mode!==undefined&&mode!=='--commit'&&mode!=='--rollback'))
 throw Error('expected --rollback or --commit');
process.stdout.write(['BEGIN ISOLATION LEVEL SERIALIZABLE READ WRITE;',heldMigration(read),queue,
 mode==='--commit'?'COMMIT;':'ROLLBACK;',''].join('\n'));
