// File descriptor 0 only. No order or credentials integration.
import {readFileSync} from 'node:fs';
import {batch,resolveScenarios} from './replay';
if(process.env.STRATA_OFFLINE_ORDERS_DISABLED!=='true'||process.argv.length!==2)
  throw new Error('offline_only');
try {
  const input=JSON.parse(readFileSync(0,'utf8'));
  if(!input || Object.keys(input).sort().join(',')!=='outcomes,rows')throw new Error('schema');
  const scored=batch(input.rows);
  process.stdout.write(JSON.stringify(resolveScenarios(scored,input.outcomes))+'\n');
} catch {
  process.stderr.write('Invalid, ambiguous or insufficient research input.\n');
  process.exitCode=1;
}
