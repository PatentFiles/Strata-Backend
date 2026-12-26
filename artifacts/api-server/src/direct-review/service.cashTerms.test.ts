import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {ownerClient} from './ownerClient';
import {reviewedRunStake} from './service';

const cash=(x:number):Record<string,unknown>=>({
  stakeCents:x, entryCents:x, capitalCents:x, presetId:'strata-cash-all-in-no-loss-v1',
  presetRevision:1, stakeRevision:5, policyId:'class-v2-'+'a'.repeat(40)+'-'+'b'.repeat(64),
  policyHash:'d'.repeat(64), feeDigest:'e'.repeat(64)
});
test('cash terms must come from a complete, consistently priced class run',()=>{
  assert.equal(reviewedRunStake({stakeCents:1500}),true);
  assert.equal(reviewedRunStake({stakeCents:1500,presetId:'wrong'}),false);
  for(const x of [500,1500,2000,2500,3000,3333,2500000])assert.equal(reviewedRunStake(cash(x)),true);
  for(const x of [0,499,2500001,NaN,Infinity,2000.9])assert.equal(reviewedRunStake(cash(x)),false);
  const original=cash(2000);
  for(const k of Object.keys(original)){
    const value={...original};delete value[k];assert.equal(reviewedRunStake(value),false,k);
  }
  for(const d of [{entryCents:1500},{capitalCents:4500},{stakeCents:'2000'},{presetRevision:2},
    {stakeRevision:0},{stakeRevision:'5'},{policyId:'bad'},{policyHash:'bad'},{feeDigest:'bad'}]){
    assert.equal(reviewedRunStake({...original,...d}),false);
  }
});

async function policyPreview(entryCents:number,capitalCents:number,successor:boolean) {
  const els:Record<string,any>={};
  const el=(id:string)=>els[id]??={value:id==='account'?'synthetic':''};
  const v={ok:true,releaseAuthorized:false,tradingAuthorized:false,reviewRecorded:false,
    accountId:'synthetic',reason:'owner_policy_preview',previewUntilMs:Date.now()+60000,
    releaseSha:'a'.repeat(40),policyHash:'d'.repeat(64),entryVersion:'DIRECT_CHAMPION_IOC_V2:SCOUT=520000:CONFIRM=530000:NATIVE_ZERO=1',
    terms:{scoutCents:52,confirmCents:53,entryCents,capitalCents},feeMode:'reviewed',action:'approve',
    confirmation:'APPROVE_CHAMPION_CEILING_V2_WITH_HOLD',modelConsent:null,feeConsent:null,
    previousFeeMs:5000,feeMs:5000,quoteMs:5000,parameterHash:'314e7b49f5cd9782175dbb88fb7a05bbf80bb4c5e1458d0d48a15348b35f6161',
    ...(successor?{previousRelease:'b'.repeat(40),successorConsent:'APPROVE_SAME_CHAMPION_TERMS_FOR_NEW_RELEASE_V1',
      previewDigest:'c'.repeat(64)}:{})};
  runInNewContext(ownerClient,{document:{documentElement:{dataset:{}},getElementById:el},
    setInterval:()=>0,clearInterval:()=>{},addEventListener:()=>{},AbortSignal,
    fetch:async(path:string)=>{assert.equal(path,'/rounding/direct/owner/policy/preview');return {ok:true,json:async()=>v};}});
  await el('policy').onclick();
  return el('evidence').textContent;
}
test('owner pricing page renders only the exact approved budget and preserves fixed migration',async()=>{
  assert.ok((await policyPreview(1500,4500,false)).includes('$15 all-in per entry · $45 capital'));
  for(const n of [2000,2500,3000,3333]){
    const label='$'+(n/100).toFixed(2);
    assert.ok((await policyPreview(n,n,true)).includes(label+' all-in per entry · '+label+' capital'));
    assert.equal(await policyPreview(n,n,false),'');
    assert.equal(await policyPreview(n,n+1,true),'');
  }
});
