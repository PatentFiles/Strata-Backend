import {createHash} from 'node:crypto';import {fstatSync,readSync,readFileSync,openSync,closeSync,writeFileSync,fsyncSync,statSync} from 'node:fs';import {resolve} from 'node:path';
import {FinalMinuteReplay} from './engine';import {object,parsePlan,reject,type Plan} from './contract';
// Consume each borrowed line before requesting the next one. Bound both
// physical bytes and an unterminated line without loading the whole capture.
export function* captureLines(path:string, plan:Plan){
 const limit=plan.journalProfile==='DEPTH_768M_V1'?768000000:512000000;
 const fd=openSync(path,'r');
 try{
  const opened=fstatSync(fd);
  if(!opened.isFile()||opened.size>limit)reject('CAPTURE_STORAGE_LIMIT');
  const read=Buffer.allocUnsafe(65536),pending=Buffer.allocUnsafe(2000000);
  let bytes=0,used=0;
  for(;;){
   const n=readSync(fd,read,0,read.length,null);
   if(n===0)break;
   bytes+=n;if(bytes>limit)reject('CAPTURE_STORAGE_LIMIT');
   const block=read.subarray(0,n);
   for(let i=0;i<n;){
    const lf=block.indexOf(10,i),until=lf<0?n:lf+1;
    if(used+until-i>pending.length)reject('CAPTURE_LINE_BUDGET');
    used+=block.copy(pending,used,i,until);i=until;
    if(lf>=0){
     if(used<=1)reject('CAPTURE_LINE_OR_END_INVALID');
     yield pending.subarray(0,used);used=0;
    }
   }
  }
  const closed=fstatSync(fd);
  if(used||bytes!==opened.size||closed.size!==bytes||closed.mtimeMs!==opened.mtimeMs)reject('CAPTURE_TRUNCATED');
 }finally{closeSync(fd);}
}
/** Hash original bytes and retain arrival order. No repaired/truncated journal. */
export async function replayCapture(planPath:string,capturePath:string){
 if(statSync(planPath).size>16384)reject('PLAN_SIZE_EXCEEDED');
 const p=parsePlan(JSON.parse(readFileSync(planPath,'utf8'))),engine=new FinalMinuteReplay(p),hash=createHash('sha256'),whole=createHash('sha256');
 const decode=new TextDecoder('utf-8',{fatal:true});let sealed=false,lines=0;
 for(const line of captureLines(capturePath,p)){
  if(sealed)reject('CAPTURE_LINE_OR_END_INVALID');
  const e=object(JSON.parse(decode.decode(line)));
  if(e.kind==='END'){
   const end=object(e.payload);
   if(end.captureSha256!==hash.digest('hex')||end.eventCount!==lines)reject('CAPTURE_DIGEST_MISMATCH');
   if(p.journalProfile&&(end.complete!==true||end.ordersEnabled!==false))reject('CAPTURE_INCOMPLETE');
   sealed=true;
  }else hash.update(line);
  whole.update(line);engine.push(e);lines++;
 }
 if(!sealed)reject('CAPTURE_TRUNCATED');return {...engine.finish(),captureSha256:whole.digest('hex'),journalIntegrityVerified:true};
}
export async function main(args:string[]){
 if(args.length!==3)reject('USAGE_PLAN_JSON_CAPTURE_NDJSON_REPORT_JSON');const [p,c,o]=args.map(x=>resolve(x));
 if(o===p||o===c)reject('OUTPUT_OVERWRITES_EVIDENCE');if(statSync(p!).size>16384)reject('PLAN_SIZE_EXCEEDED');const plan=parsePlan(JSON.parse(readFileSync(p!,'utf8')));
 if(process.env.STRATA_RESEARCH_SOURCE_COMMIT!==plan.baseCommit)reject('REPLAY_EXACT_BUILD_REQUIRED');
 const r=await replayCapture(p!,c!),fd=openSync(o!,'wx',0o600);try{writeFileSync(fd,JSON.stringify(r,null,2)+'\n');fsyncSync(fd);}finally{closeSync(fd);}
 console.log(JSON.stringify({report:o,experiment:r.experimentId,captureSha256:r.captureSha256,qualifyingCapture:r.qualifyingCapture,executionAuthority:r.executionAuthority,profitabilityEstablished:false,comparisons:r.comparisons}));
}
