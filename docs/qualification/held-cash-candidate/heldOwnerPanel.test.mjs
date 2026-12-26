// Synthetic DOM and authenticated transport doubles. No listener or provider.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {randomUUID} from 'node:crypto';
import {heldOwnerClient,heldOwnerMarkup} from '../../../artifacts/api-server/src/direct-review/heldOwnerPanel.ts';

function panel(){
 const ownerUserId=randomUUID(),executionAccountId='strata-account-'+'1'.repeat(24);
 const identity={ownerUserId,executionAccountId};
 const envelope={ok:true,recorded:false,executionAuthority:'NONE',releaseAuthorized:false,tradingAuthorized:false};
 const presetId='strata-cash-all-in-no-loss-v1';
 const confirmation='APPROVE_CHAMPION_CEILING_V2_WITH_HOLD';
 const stakeConsent='APPROVE_HELD_CHAMPION_CASH_ALL_IN_V1';
 const modelConsent='BIND_SAME_HISTORICAL_FEE_SOURCE_TO_CHAMPION_POLICY_V1';
 const current={...identity,configuredStakeCents:1500,riskCapitalCents:4500,stakeRevision:3};
 const fields=[...heldOwnerMarkup.matchAll(/id="(\w+)"/g)].map(m=>m[1]);
 assert.equal(new Set(fields).size,fields.length);
 const controls=Object.fromEntries([...fields,'lookup','account','policy','preview','logout'].map(name=>[name,
   {value:'',textContent:'',checked:false,disabled:false,hidden:false,addEventListener(ev,cb){this['on'+ev]=cb}}]));
 for(const name of ['heldPreview','heldSave'])controls[name].disabled=true;
 for(const name of ['heldEditor','heldReview'])controls[name].hidden=true;
 const calls=[],fault={};let now=Date.now(),tick,hide,n;
 const ctx={el:id=>controls[id],busy:false,uncertain:false,access:'synthetic-session',clear:()=>{},
   addEventListener(ev,cb){assert.equal(ev,'pagehide');hide=cb},Date:{now:()=>now},
   setInterval(cb){tick=cb;return 1},clearInterval(){tick=null},
   request:async(path,body)=>{
     const action=path.split('/')[1];
     calls.push(action);
     assert.equal(path,'held-stake/'+action);
     const input=JSON.parse(JSON.stringify(body));
     if(action==='current'){assert.deepEqual(input,{});return {...envelope,...current,...fault.current};}
     if(action==='preview'){
       n=input.configuredStakeCents;
       assert.deepEqual(input,{configuredStakeCents:n,revision:current.stakeRevision,
         policyConfirmation:'I_APPROVE_MY_OWN_STAKE_RISK_POLICY_REVISION',
         presetSelection:{presetId,presetRevision:1,capitalBudgetCents:n}});
       fault.duringPreview?.();
       return {...envelope,...identity,confirmation,stakeConsent,modelConsent,previewDigest:'a'.repeat(64),
         expires:now+60000,previous:current.configuredStakeCents,revision:current.stakeRevision,
         presetId,presetRevision:1,amount:n,capitalCents:n,allInCents:n,allocationPercent:100,includesFees:true,
         lossHistoryCutoff:false,maxOpenPositions:1,scoutCents:52,confirmCents:53,hold:'HOLD_TO_SETTLEMENT_V1',
         feeFormula:'standard-quadratic-0.07-v1',feeMode:'OWNER_ATTESTED_HISTORICAL_BASELINE',
         feeSource:'c326a69f596a11e8f8be2620402d39a8d4823920c21cc97c93a114d862699601',
         publicationKnownCurrent:false,historicalSourceAuthenticityVerified:false,marketFeeCheckRequired:true,
         publicationMonitor:'never_checked',...fault.preview};
     }
     assert.equal(action,'confirm');
     assert.deepEqual(input,{previewDigest:'a'.repeat(64),confirmation,stakeConsent,modelConsent});
     if(fault.refused){ctx.uncertain=false;throw Error('refused');}
     Object.assign(current,{configuredStakeCents:n,riskCapitalCents:n,stakeRevision:current.stakeRevision+1});
     if(fault.lost)throw Error('connection lost');
     return {...envelope,recorded:true,view:{...current,riskPresetId:presetId,riskPresetRevision:1,policyApproved:true,
       policyVersion:9,executionAccountExists:true,approvedMaxEntryStakeCents:n,approvedMaxEntryAllInCents:n,...fault.view}};
   }};
 vm.runInNewContext(heldOwnerClient,ctx);
 const edit=value=>{controls.heldAmount.value=value;controls.heldAmount.oninput()};
 const check=()=>{controls.heldAck.checked=true;controls.heldAck.onchange()};
 const offer=async(value='20')=>{await controls.heldLoad.onclick();edit(value);await controls.heldPreview.onclick()};
 return {controls,calls,ctx,fault,offer,check,edit,current,hide,expire:()=>{now+=60000;tick?.()}};
}
test('owner reads the revision, previews, then confirms $20, $25, $30, $20 all-in with a fresh decision each time',async()=>{
 const {controls:c,calls,current,offer,check}=panel();
 for(const value of ['20','25.00','30.0','20.00']){
   const before=current.stakeRevision;
   await offer(value);
   assert.equal(c.heldAck.checked,false);assert.equal(c.heldSave.disabled,true);
   assert.match(c.heldTerms.textContent,/100%/);assert.match(c.heldTerms.textContent,/Hold through settlement/);
   assert.match(c.heldTerms.textContent,/0\.07/);assert.match(c.heldTerms.textContent,/may be out of date/);
   assert.ok(c.heldConsent.textContent.includes('$'+Number(value).toFixed(2)));
   await c.heldSave.onclick();assert.equal(current.stakeRevision,before);
   check();assert.equal(c.heldSave.disabled,false);
   await Promise.all([c.heldSave.onclick(),c.heldSave.onclick()]);
   assert.equal(current.stakeRevision,before+1);assert.equal(current.configuredStakeCents,Number(value)*100);
   assert.equal(c.heldReview.hidden,true);assert.equal(c.heldSave.disabled,true);
   assert.match(c.heldStatus.textContent,/No release, ARM, START or orders were authorized/);
   assert.deepEqual(calls.slice(-3),['current','preview','confirm']);
 }
 assert.equal(calls.length,12);
});
test('reject malformed cents, stale or changed input and conflicting account or policy terms',async()=>{
 const f=panel();await f.controls.heldLoad.onclick();
 for(const s of ['4.99','25000.01','20.001','1e3','NaN','20.','-20','20e2','0','']){
   f.edit(s);await f.controls.heldPreview.onclick();
 }
 assert.deepEqual(f.calls,['current']);
 for(const change of [x=>x.expire(),x=>x.edit('25.00'),x=>{x.controls.heldAmount.value='30'},
   x=>x.controls.account.oninput(),x=>x.controls.policy.onclick(),x=>x.hide()]){
   const x=panel();await x.offer();x.check();change(x);await x.controls.heldSave.onclick();
   assert.deepEqual(x.calls,['current','preview']);
 }
 for(const delta of [{ownerUserId:randomUUID()},{executionAccountId:'other'},{previous:1550},{revision:2},
   {amount:2500},{allInCents:3000},{allocationPercent:90},{includesFees:false},{hold:'sell'},{scoutCents:53},
   {feeSource:'d'.repeat(64)},{marketFeeCheckRequired:false},{modelConsent:''},{tradingAuthorized:true},
   {executionAuthority:'ANY'},{expires:0}]){
   const x=panel();x.fault.preview=delta;await x.offer();assert.equal(x.controls.heldReview.hidden,true);
   x.check();await x.controls.heldSave.onclick();assert.deepEqual(x.calls,['current','preview']);
 }
 const x=panel();x.fault.duringPreview=()=>x.edit('25');await x.offer();
 assert.equal(x.controls.heldReview.hidden,true);assert.equal(x.controls.heldSave.disabled,true);
});
test('lost or mismatched confirmation permits readback only and never automatically retries',async()=>{
 for(const failure of [{lost:true},{view:{ownerUserId:randomUUID()}},{view:{executionAccountId:'other'}},
    {view:{approvedMaxEntryAllInCents:1500}},{view:{stakeRevision:5}},{view:{riskPresetRevision:2}}]){
   const {controls:c,calls,ctx,fault,offer,check}=panel();Object.assign(fault,failure);
   await offer();check();await c.heldSave.onclick();
   assert.equal(ctx.uncertain,true);assert.match(c.heldStatus.textContent,/unknown/);
   await c.heldSave.onclick();await c.heldLoad.onclick();await c.heldPreview.onclick();
   assert.deepEqual(calls,['current','preview','confirm','current']);
   assert.match(c.heldSaved.textContent,/\$20\.00/);assert.equal(c.heldEditor.hidden,true);
   assert.equal(ctx.uncertain,true);assert.equal(c.heldSave.disabled,true);
 }
 const x=panel();x.fault.refused=true;await x.offer();x.check();await x.controls.heldSave.onclick();
 assert.equal(x.ctx.uncertain,false);assert.equal(x.current.stakeRevision,3);assert.equal(x.controls.heldReview.hidden,true);
});
