import test from 'node:test';
import {equal,rejects} from 'node:assert/strict';
import {generateKeyPairSync,randomBytes,randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openReaderBroker} from './persistentReaderBroker.mjs';

const hex=()=>randomBytes(32).toString('hex');
test('unknown enrollment can only reconcile the original read key and reviewed scope',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'reader-reconciliation-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const {publicKey}=generateKeyPairSync('rsa',{modulusLength:2048});
  const scope={ownerId:randomUUID(),accountId:randomUUID(),sessionDigest:hex(),releaseSha:hex().slice(0,40),
    subaccount:1,exchangeIndex:0,orderFingerprint:hex(),ticker:'KXBTC15M-TEST0-00',issuerBinding:hex()};
  let creates=0,reads=0,opens=0,authorized=true,now=0;
  const integrityKey=randomBytes(32),signal=new AbortController().signal;
  let change={};
  const boot=()=>openReaderBroker({directory,integrityKey,clock:()=>now,active:()=>true,
    keys:{
      getOrCreateForReference:async()=>({handle:randomUUID(),publicKey:publicKey.export({type:'spki',format:'pem'})}),
      openVerifiedPair:async()=>{opens++;return {observationsVerified:true}},
    },
    enrollment:{
      checkExactOwnerIntent:async()=>true,
      createExactReadKey:async()=>{creates++;throw Error('uncertain')},
      readIndependentEnrollment:async req=>{
        reads++;
        return {requestReference:req.requestReference,publicFingerprint:req.publicFingerprint,
          keyType:'rsa',subaccount:scope.subaccount,venueKeyRef:randomUUID(),scopes:['read'],metadataDigest:hex(),...change};
      },
    },
  });
  const first=await boot();
  const {id,publicFingerprint}=await first.stage(scope);
  equal((await first.beginExplicitEnrollment(id,scope,{})).status,'OUTCOME_UNKNOWN');
  const recovery=await boot();
  await rejects(recovery.beginExplicitEnrollment(id,scope,{}));
  const grant={reference:id,publicFingerprint,scope,revision:hex(),current:async()=>authorized,admit:async()=>true};
  const reconcile=(overrides={})=>recovery.reconcileReadOnly(id,{...grant,...overrides},signal);
  await rejects(reconcile({reference:hex()}));
  await rejects(reconcile({publicFingerprint:hex()}));
  for(const delta of [{sessionDigest:hex()},{subaccount:2},{exchangeIndex:1},{issuerBinding:hex()},
    {ticker:'KXBTC15M-OTHER-00'},{orderFingerprint:hex()},{accountId:randomUUID()},
    {ownerId:randomUUID()},{releaseSha:hex().slice(0,40)}]){
    await rejects(reconcile({scope:{...scope,...delta}}));
  }
  authorized=false;
  await rejects(reconcile());
  authorized=true;
  now=120000;
  await rejects(reconcile());
  now=0;
  equal(reads,0);
  for(change of [{scopes:['read','write']},{publicFingerprint:hex()},{requestReference:hex()},
    {subaccount:2},{metadataDigest:null}]){
    await rejects(reconcile());
  }
  change={};
  let currentChecks=0;
  await rejects(reconcile({current:async()=>++currentChecks===1}));
  equal(currentChecks,2);
  const results=await Promise.allSettled([reconcile(),reconcile()]);
  equal(results.filter(r=>r.status==='fulfilled'&&r.value.status==='VERIFIED').length,1);
  await rejects(reconcile());
  equal(creates,1);
  equal(reads,7);
  const reader=await boot();
  const verify=(proof=grant)=>reader.openForVerifiedReader(id,proof,scope.ticker,signal);
  await rejects(verify({...grant,revision:hex()}));
  authorized=false;
  equal(await verify(),null);
  equal(opens,0);
  authorized=true;
  equal((await verify()).observationsVerified,true);
  equal(opens,1);
  equal(creates,1);
});
