import {readFileSync} from 'node:fs';
import {switchedDecisions,switchBeforeSubmission} from './afterGate';
if(process.env.STRATA_OFFLINE_ORDERS_DISABLED!=='true'||process.argv.length!==2)
  throw Error('offline_only');
try {
  const input=JSON.parse(readFileSync(0,'utf8'));
  const schema=Object.keys(input).sort().join(',');
  const choices=schema==='checks,rows'?switchBeforeSubmission(input.rows,input.checks)
    :schema==='gates,rows'?switchedDecisions(input.rows,input.gates):null;
  if(!choices)throw Error('schema');
  process.stdout.write(JSON.stringify(choices)+'\n');
} catch {
  process.stderr.write('Incomplete or conflicting gate evidence.\n');
  process.exitCode=1;
}
