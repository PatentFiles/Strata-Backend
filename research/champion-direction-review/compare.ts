import {readFileSync} from 'node:fs';
import {study} from './policy';
if(process.argv.length!==2||process.env.STRATA_OFFLINE_ORDERS_DISABLED!=='true')throw Error('offline_only');
try{
 const input=JSON.parse(readFileSync(0,'utf8'));
 process.stdout.write(JSON.stringify(study(input))+'\n');
}catch{
 process.stderr.write('Refused invalid or conflicting evidence.\n');
 process.exitCode=1;
}
