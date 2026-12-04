import {createReadStream,readFileSync,writeFileSync,openSync,fsyncSync,closeSync} from 'node:fs';
import {resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {MatchedReplay} from './engine';
import {object,parseExperiment,reject} from './schema';
const MAX_LINE=2_000_000;
/** Bounded-memory byte-preserving JSONL reader: hashes ORIGINAL bytes rather
 * than reserialized JSON. No sorting, silent blank lines, or truncated tails. */
export async function replayJournal(experimentFile:string,captureFile:string, afterValidation?:(event:Record<string,unknown>)=>void){
 const experiment=parseExperiment(JSON.parse(readFileSync(experimentFile,'utf8')));
 const replay=new MatchedReplay(experiment),hash=createHash('sha256'),wholeFile=createHash('sha256');
 const decoder=new TextDecoder('utf-8',{fatal:true});
 let pending:Buffer<ArrayBufferLike>=Buffer.alloc(0),sealed=false,lines=0;
 for await(const chunk of createReadStream(captureFile,{highWaterMark:65_536})){
  pending=Buffer.concat([pending,Buffer.from(chunk)]);
  let newline:number;
  while((newline=pending.indexOf(10))!==-1){
   const bytes=pending.subarray(0,newline+1);pending=pending.subarray(newline+1);
   if(bytes.length>MAX_LINE||bytes.length===1)reject('JOURNAL_LINE_INVALID');
   if(sealed)reject('EVENT_AFTER_END');
   const event=object(JSON.parse(decoder.decode(bytes)));
   if(event.kind==='END'){
    const payload=object(event.payload);
    if(payload.captureSha256!==hash.digest('hex')||payload.eventCount!==lines)reject('JOURNAL_DIGEST_OR_COUNT_MISMATCH');
    sealed=true;
   }else hash.update(bytes);
   wholeFile.update(bytes);replay.push(event);afterValidation?.(event);lines++;
  }
  if(pending.length>MAX_LINE)reject('JOURNAL_LINE_TOO_LARGE');
 }
 if(pending.length)reject('JOURNAL_TRUNCATED_FINAL_LINE');
 if(!sealed)reject('JOURNAL_END_MISSING');
 return {...replay.finish({journalIntegrityVerified:true}),captureFileSha256:wholeFile.digest('hex')};
}
export async function cli(args:string[]){
 if(args.length!==3)reject('USAGE_EXPERIMENT_JSON_CAPTURE_JSONL_OUTPUT_JSON');
 const [experiment,capture,output]=args.map(p=>resolve(p));
 if(output===experiment||output===capture)reject('OUTPUT_MUST_NOT_OVERWRITE_INPUT');
 const config=parseExperiment(JSON.parse(readFileSync(experiment!,'utf8')));
 if(process.env.STRATA_RESEARCH_SOURCE_COMMIT!==config.baseCommit)reject('REPLAY_BUILD_COMMIT_MISMATCH');
 const result=await replayJournal(experiment!,capture!);
 const descriptor=openSync(output!,'wx',0o600);
 try{writeFileSync(descriptor,JSON.stringify(result,null,2)+'\n');fsyncSync(descriptor);}finally{closeSync(descriptor);}
 console.log(JSON.stringify({experimentId:result.experimentId,captureFileSha256:result.captureFileSha256,
  executionAuthority:result.executionAuthority,liveRolloutEnabled:false,releaseBlocks:result.releaseBlocks,
  events:result.capture.events,markets:result.coverage.length,comparisons:result.comparisons.length}));
}
