import {createHash} from 'node:crypto';import {createReadStream,readFileSync,openSync,closeSync,writeFileSync,fsyncSync,statSync} from 'node:fs';import {resolve} from 'node:path';
import {FinalMinuteReplay} from './engine';import {object,parsePlan,reject} from './contract';
/** Hash original bytes and retain arrival order. No repaired/truncated journal. */
export async function replayCapture(planPath:string,capturePath:string){
 if(statSync(planPath).size>16384)reject('PLAN_SIZE_EXCEEDED');
 const p=parsePlan(JSON.parse(readFileSync(planPath,'utf8'))),engine=new FinalMinuteReplay(p),hash=createHash('sha256'),whole=createHash('sha256');
 const decode=new TextDecoder('utf-8',{fatal:true});let pending:Buffer<ArrayBufferLike>=Buffer.alloc(0),sealed=false,lines=0,bytes=0;
 for await(const chunk of createReadStream(capturePath,{highWaterMark:65536})){
  bytes+=chunk.length;if(bytes>512000000)reject('CAPTURE_STORAGE_LIMIT');pending=Buffer.concat([pending,Buffer.from(chunk)]);
  let n;while((n=pending.indexOf(10))!==-1){const line=pending.subarray(0,n+1);pending=pending.subarray(n+1);
   if(line.length<=1||line.length>2000000||sealed)reject('CAPTURE_LINE_OR_END_INVALID');
   const e=object(JSON.parse(decode.decode(line)));
   if(e.kind==='END'){const end=object(e.payload);if(end.captureSha256!==hash.digest('hex')||end.eventCount!==lines)reject('CAPTURE_DIGEST_MISMATCH');sealed=true;}
   else hash.update(line);whole.update(line);engine.push(e);lines++;
  }
  if(pending.length>2000000)reject('CAPTURE_LINE_BUDGET');
 }
 if(pending.length||!sealed)reject('CAPTURE_TRUNCATED');return {...engine.finish(),captureSha256:whole.digest('hex'),journalIntegrityVerified:true};
}
export async function main(args:string[]){
 if(args.length!==3)reject('USAGE_PLAN_JSON_CAPTURE_NDJSON_REPORT_JSON');const [p,c,o]=args.map(x=>resolve(x));
 if(o===p||o===c)reject('OUTPUT_OVERWRITES_EVIDENCE');if(statSync(p!).size>16384)reject('PLAN_SIZE_EXCEEDED');const plan=parsePlan(JSON.parse(readFileSync(p!,'utf8')));
 if(process.env.STRATA_RESEARCH_SOURCE_COMMIT!==plan.baseCommit)reject('REPLAY_EXACT_BUILD_REQUIRED');
 const r=await replayCapture(p!,c!),fd=openSync(o!,'wx',0o600);try{writeFileSync(fd,JSON.stringify(r,null,2)+'\n');fsyncSync(fd);}finally{closeSync(fd);}
 console.log(JSON.stringify({report:o,experiment:r.experimentId,captureSha256:r.captureSha256,qualifyingCapture:r.qualifyingCapture,executionAuthority:r.executionAuthority,profitabilityEstablished:false,comparisons:r.comparisons}));
}
