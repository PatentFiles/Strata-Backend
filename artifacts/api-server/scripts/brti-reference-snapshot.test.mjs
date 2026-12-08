import assert from 'node:assert/strict';
import test from 'node:test';
import {build} from 'esbuild';
import {createRequire} from 'node:module';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';

test('route pairs the accepted tick after a database await and drops both fields on a sequence gap',async t=>{
 const dir=mkdtempSync(join(process.cwd(),'.brti-reference-'));
 const oldDb=process.env.DATABASE_URL;
 process.env.DATABASE_URL='postgresql://unused@127.0.0.1:1/unused';
 t.after(()=>{if(oldDb===undefined)delete process.env.DATABASE_URL;else process.env.DATABASE_URL=oldDb;});
 const oldSha=process.env.RAILWAY_GIT_COMMIT_SHA;
 process.env.RAILWAY_GIT_COMMIT_SHA='a'.repeat(40);
 t.after(()=>{rmSync(dir,{recursive:true,force:true});delete globalThis.referenceEngine;
   if(oldSha===undefined)delete process.env.RAILWAY_GIT_COMMIT_SHA;else process.env.RAILWAY_GIT_COMMIT_SHA=oldSha;});
 const file=join(dir,'reference.cjs');
 await build({stdin:{resolveDir:process.cwd(),contents:`
 export {readForwardTestBrtiReference} from './src/routes/forwardTest';
 export {openDecisionBrtiConnection} from './src/lib/brtiDecisionPublisher';
 export {parseKalshiFastBrtiTick} from './src/lib/cfBenchmarksFastReference';`},bundle:true,
 platform:'node',format:'cjs',outfile:file,external:['pg-native','pino','pino-pretty','pdfjs-dist'],
 plugins:[{name:'reference-test',setup(b){
 b.onResolve({filter:/^@workspace\/api-zod$/},()=>({path:'schemas',namespace:'unused'}));
 b.onLoad({filter:/.*/,namespace:'unused'},()=>({contents:'export const GetForwardTestHistoryResponse={},GetForwardTestStatusResponse={};'}));
 b.onLoad({filter:/forwardTestRepository\.ts$/},()=>({contents:'export const getEngineStatus=()=>globalThis.referenceEngine(),aggregateForwardTestStatistics=()=>{},FORWARD_TEST_ENGINE_ID="test";'}));
 b.onLoad({filter:/kalshiBrtiShadowStream\.ts$/},()=>({contents:'export const readKalshiBrtiShadowStatus=()=>({sourceFresh:true,fastState:"CONFIRMED",fastSourceFresh:true,fastIndex:null});'}));
 }}]});
 const api=createRequire(import.meta.url)(file);
 let now=Date.now()+100;
 t.mock.method(Date,'now',()=>now);
 const socket=api.openDecisionBrtiConnection();
 t.after(socket.close);
 socket.observe({type:'subscribed',id:3,msg:{channel:'cfbenchmarks_value_5hz',sid:7}},now);
 socket.observe({type:'cfbenchmarks_value_5hz_indexlist',id:4,sid:7,msg:{index_ids:['BRTI']}},now);
 function tick(seq){
   now+=200;
   const value=String(60000+seq);
   const row={type:'cfbenchmarks_value_5hz',sid:7,seq,msg:{index_id:'BRTI',source_ts_ms:now-2,received_at:now-1,value_usd:value,data:JSON.stringify({id:'BRTI',type:'value',time:now-2,value})}};
   socket.observe(row,now,api.parseKalshiFastBrtiTick(row,now));
 }
 tick(1);tick(2);
 async function crossAwait(move){
   let release;
   globalThis.referenceEngine=()=>new Promise(resolve=>{release=resolve;});
   const response=api.readForwardTestBrtiReference();
   assert.equal(typeof release,'function');move();release(null);return response;
 }
 const fresh=await crossAwait(()=>tick(3));
 assert.equal(fresh.fastIndex.valueUsd,'60003');
 assert.equal(fresh.fastIndex.sourceTimestampMs,fresh.decisionPublisherProof.providerAtMs);
 assert.equal(fresh.fastIndex.receivedAtMs,fresh.decisionPublisherProof.receivedAtMs);
 assert.equal(fresh.decisionPublisherProof.seq,3);assert.equal(fresh.fastSourceFresh,true);
 assert.equal(fresh.decisionPublisherProof.accountWorkerConsumptionProven,false);
 const gap=await crossAwait(()=>tick(5));
 assert.equal(gap.fastIndex,null);assert.equal(gap.fastSourceFresh,false);assert.equal(gap.decisionPublisherProof,null);
 const stale=await crossAwait(()=>{tick(6);tick(7);now+=3001;});
 assert.equal(stale.fastIndex,null);assert.equal(stale.decisionPublisherProof,null);
});
