import {readFileSync,writeFileSync,statSync} from 'node:fs';
import {resolve} from 'node:path';
import {evaluateCalibration,type CalibrationObservation} from '../src/lib/warren-runtime/v1/experiments/calibration';
import {experimentDigest} from '../src/lib/warren-runtime/v1/experiments/profiles';
/** Offline evaluation only. No DB, credentials, exchange transport, synthetic
 * fill, profile selection or live-money authority is imported. Input contains
 * one prespecified recorded prediction per distinct settled market. */
try{
 const [input,cutoff,output,...extra]=process.argv.slice(2);
 if(!input||!cutoff||!output||extra.length||resolve(input)===resolve(output))throw Error('usage: warren-evaluate-calibration INPUT.json TRAIN_END_ISO OUTPUT.json');
 if(statSync(input).size>64*1024*1024)throw Error('input_exceeds_64_mib');
 const rows=JSON.parse(readFileSync(input,'utf8')) as CalibrationObservation[],trainEnd=Date.parse(cutoff);
 const report=evaluateCalibration(rows,trainEnd),artifact={report,rows};
 writeFileSync(output,JSON.stringify(artifact,null,2)+'\n',{flag:'wx',mode:0o600});
 console.log(JSON.stringify({artifact:resolve(output),digest:experimentDigest(artifact),qualified:report.qualified,
  reasons:report.reasons,trainingMarkets:report.trainingMarkets,validationMarkets:report.validationMarkets,
  validationBrier:report.validationBrier,marketBrier:report.marketBrier,meanCalibrationError:report.meanCalibrationError,
  ordersSubmitted:0,productionChanges:0,profitabilityEstablished:false}));
}catch(e){console.error(e instanceof Error?e.message:'calibration_evaluation_failed');process.exitCode=1;}
