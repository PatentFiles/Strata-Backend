import {readFileSync} from 'node:fs';
import {reviewBatch,reviewTerms} from './review';
if(process.env.STRATA_OFFLINE_ORDERS_DISABLED!=='true')throw Error('offline_only');
if(process.argv.length===3&&process.argv[2]==='--terms'){
 process.stdout.write(JSON.stringify(reviewTerms)+'\n');
}else if(process.argv.length!==2)throw Error('offline_only');
else try{
 const input=JSON.parse(readFileSync(0,'utf8'));
 const evidence=reviewBatch(input);
 process.stdout.write(JSON.stringify({reviewTerms,evidence})+'\n');
}catch{
 process.stderr.write('Refused invalid terms, scope, or original decision evidence.\n');
 process.exitCode=1;
}
