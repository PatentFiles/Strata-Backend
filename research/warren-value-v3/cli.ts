import {readFileSync,statSync,openSync,writeFileSync,closeSync,fsyncSync} from 'node:fs';import {resolve} from 'node:path';
import {WARREN_VALUE_V3,WARREN_VALUE_SPEC_HASH,NO_AUTHORITY,digest,requireThat} from '../../artifacts/api-server/src/lib/warren-value/v3/spec';
import {evaluateDecision} from '../../artifacts/api-server/src/lib/warren-value/v3/economics';
import {evaluateQualification,verifyQualification} from '../../artifacts/api-server/src/lib/warren-value/v3/qualification';
import {replayLifecycle,buildSyntheticJournal} from '../../artifacts/api-server/src/lib/warren-value/v3/journal';
import {independentRuntimeStatus} from '../../artifacts/api-server/src/lib/warren-value/v3/runtimeStatus';
import {input,book,risk,fee,plan,AT,ACCOUNT,POLICY,ID,ORDER} from '../../artifacts/api-server/src/lib/warren-value/v3/fixtures.test-support';
const read=(path:string)=>{const p=resolve(path);requireThat(statSync(p).isFile()&&statSync(p).size<=64*1024*1024,'input_file_size');return JSON.parse(readFileSync(p,'utf8'));};
function write(path:string,value:unknown){const fd=openSync(resolve(path),'wx',0o600);try{writeFileSync(fd,JSON.stringify(value,null,2)+'\n');fsyncSync(fd);}finally{closeSync(fd);}}
export async function main(args:string[]){const [mode,...paths]=args;const provenance={sourceCommit:process.env.WV3_SOURCE_COMMIT??null,sourceDirty:process.env.WV3_SOURCE_DIRTY!=='false',specHash:WARREN_VALUE_SPEC_HASH};
 if(mode==='inspect'){requireThat(paths.length===0,'inspect_takes_no_paths');console.log(JSON.stringify({...independentRuntimeStatus(null),provenance},null,2));return;}
 if(mode==='demo'){
  requireThat(paths.length===1,'demo_requires_new_output_file');const p=plan();let n=0;
  const ev=(type:string,atMs:number,fields:Record<string,unknown>={})=>({id:'00000000-0000-4000-8000-'+(++n).toString(16).padStart(12,'0'),type,atMs,...fields});
  const journal=buildSyntheticJournal({accountBinding:ACCOUNT,policyHash:POLICY,fence:'7'},[
   ev('PLAN',AT+5,{plan:p}),ev('SEND_STARTED',AT+10,{clientOrderId:'wv3-'+ID}),ev('SEND_UNKNOWN',AT+20),
   ev('OBSERVED_ORDER',AT+30,{accountBinding:ACCOUNT,policyHash:POLICY,fence:'7',orderId:ORDER,clientOrderId:'wv3-'+ID,planDigest:p.planDigest,
    complete:true,observedAtMs:AT+30,terminal:false,filledHundredths:0,fills:[],proofDigest:'f'.repeat(64)}),
   ev('TICK',AT+4000,{latestDecisionDigest:null,quoteStillValuable:false}),
   ev('OBSERVED_ORDER',AT+5000,{accountBinding:ACCOUNT,policyHash:POLICY,fence:'7',orderId:ORDER,clientOrderId:'wv3-'+ID,planDigest:p.planDigest,
    complete:true,observedAtMs:AT+5000,terminal:true,filledHundredths:0,fills:[],proofDigest:'f'.repeat(64)}),
   ev('RECONCILED_FLAT',AT+5100,{accountBinding:ACCOUNT,policyHash:POLICY,fence:'7',openOrders:0,quantityHundredths:0,reservedMicros:'0',observedAtMs:AT+5100,proofDigest:'f'.repeat(64)}),
  ] as never);
  const report={version:'WARREN_VALUE_DEMO_V3',dataKind:'SYNTHETIC_TEST',provenance,decision:evaluateDecision(input(),book(),fee(),risk(),null),
   lifecycle:replayLifecycle(journal),journal,status:independentRuntimeStatus(null),...NO_AUTHORITY};write(paths[0]!,report);
  console.log(JSON.stringify({output:resolve(paths[0]!),dataKind:'SYNTHETIC_TEST',journalEvents:report.lifecycle.events,offlineReplay:true,...NO_AUTHORITY}));return;
 }
 requireThat(paths.length===2,'input_and_new_output_files_required');const [source,out]=paths;requireThat(resolve(source!)!==resolve(out!),'output_overwrites_input');
 const data=read(source!);let result:unknown;
 if(mode==='qualify'){requireThat(data&&typeof data==='object'&&Number.isSafeInteger(data.evaluatedAtMs),'qualification_timestamp_required');
  const report=evaluateQualification(data.dataset,data.evaluatedAtMs);result={dataset:data.dataset,report,provenance,...NO_AUTHORITY};
 }else if(mode==='replay')result={...replayLifecycle(data),provenance};
 else if(mode==='decide'){
  requireThat(data&&typeof data==='object','decision_inputs_missing');const artifact=data.qualificationArtifact;
  const proof=artifact?verifyQualification(artifact,data.qualificationArtifactDigest,data.input?.nowMs):null;
  result={...evaluateDecision(data.input,data.book,data.fees,data.risk,proof),provenance};
 }else throw Error('wv3_command_unknown');
 write(out!,result);console.log(JSON.stringify({output:resolve(out!),inputDigest:digest(data),offlineReplay:true,...NO_AUTHORITY}));
}
void main(process.argv.slice(2)).catch(e=>{console.error(JSON.stringify({ok:false,reason:e instanceof Error&&/^wv3_[a-z_]+$/.test(e.message)?e.message:'wv3_invalid_input_or_output',...NO_AUTHORITY}));process.exitCode=1;});
