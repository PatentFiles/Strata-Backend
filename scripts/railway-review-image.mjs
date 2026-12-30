// Temporary image evidence only. Never used by the normal check or serve target.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {reviewEnvironment,verifyHeldModule} from './railway-review-launch.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const read=(name,ext)=>readFileSync(root+'artifacts/api-server/dist/'+name+ext);
const manifest=name=>JSON.parse(read(name,'-manifest.json'));
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const env=process.env;
try {
  const phase=process.argv[2];
  assert.ok(process.argv.length===3&&(phase==='image-check'||phase==='image-hold'));
  const pre=manifest('direct-review'),owner=manifest('direct-owner-private');
  const held=manifest('direct-held-private'),proof=manifest('direct-image');
  const derived=reviewEnvironment(env,pre,read('direct-review','.cjs'),'preflight-only');
  reviewEnvironment(env,owner,read('direct-owner-private','.cjs'),'private-owner');
  verifyHeldModule(owner,held,read('direct-held-private','.cjs'));
  const image=read('direct-image','.cjs');
  assert.equal(proof.version,'STRATA_IMAGE_EVIDENCE_V1');
  assert.equal(proof.target,'catalog-only');
  assert.equal(proof.bundleSha256,digest(image));
  assert.deepEqual(owner.build,pre.build);
  assert.deepEqual(proof.build,pre.build);
  assert.equal(pre.build.version,'STRATA_BUILD_V1');
  assert.equal(derived.STRATA_DIRECT_HELD_CASH_SHA,pre.build.revision);
  assert.equal(env.STRATA_REVIEW_IMAGE_ONLY_SHA,pre.build.revision);
  const verified=await new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,[root+'artifacts/api-server/dist/direct-image.cjs',phase],
      {env:derived,cwd:root,stdio:['ignore','pipe','ignore'],timeout:18000,killSignal:'SIGKILL'});
    let result='';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data',chunk=>{result+=chunk;if(result.length>32)child.kill('SIGKILL');});
    child.once('error',reject);
    child.once('close',(code,sig)=>resolve(code===0&&!sig&&result==='CATALOG_VERIFIED\n'));
  });
  assert.equal(verified,true);
  const remain=Date.parse(env.STRATA_REVIEW_IMAGE_UNTIL)-Date.now();
  assert.ok(remain>0&&remain<=1800000);
  if(phase==='image-check'){
    // A pre-deploy success is never a receipt for a running image.
    console.log('issuer_image_check_only');
  } else {
    console.log(JSON.stringify({event:'issuer_image_evidence_only',phase,revision:pre.build.revision,
    tree:pre.build.tree,sourceDigest:pre.build.sourceSha256,deployment:env.RAILWAY_DEPLOYMENT_ID,
    service:env.RAILWAY_SERVICE_ID,until:env.STRATA_REVIEW_IMAGE_UNTIL,
    preflight:pre.bundleSha256,owner:owner.bundleSha256,held:held.bundleSha256,proof:proof.bundleSha256,
    catalogVerified:true,ownerReviewReady:false,ownerChecked:false,listener:false,
    reviewRecorded:false,executionAuthority:'NONE',workerStarted:false}));
  // DB session is already closed. No HTTP, polling, signing or automatic retry.
    setTimeout(()=>process.exit(0),remain);
  }
} catch {
  console.error('issuer_image_evidence_refused');
  process.exitCode=1;
}
