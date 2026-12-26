// Offline only. SQLite is a transaction double, not a PG role or signer proof.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {heldStakeIssuer} from './heldStakeIssue.ts';
import {computeV13LiveMoneyPolicyHash as policyHash} from '../../../artifacts/api-server/src/lib/v13MoneyPolicyCodec.ts';
const digest=x=>createHash('sha256').update(x).digest('hex');
const h=()=>digest(randomUUID());
const save=(amount,revision=1)=>({configuredStakeCents:amount,policyConfirmation:'I_APPROVE_MY_OWN_STAKE_RISK_POLICY_REVISION',
 presetSelection:{capitalBudgetCents:amount,presetId:'strata-cash-all-in-allocation-100pct-v1',presetRevision:1},revision});
const consent=({previewDigest,modelConsent,confirmation,stakeConsent})=>({previewDigest,modelConsent,confirmation,stakeConsent});
function setup(){
 const db=new DatabaseSync(':memory:');
 db.exec('create table state(revision int primary key, data text not null);create table policy(id text primary key, digest text unique); create table fee(id text primary key, current int);create table receipt(decision text unique, payload text);');
 const owner=randomUUID(),account='synthetic-'+randomUUID(),sha='b'.repeat(40),now=Date.now(),custody=randomUUID(),issuerDigest=h();
 const session={subject:owner,aal:'aal2',sessionDigest:h(),expiresMs:now+60000,account,sha,custody,issuerDigest};
 const modelId=randomUUID(),proofDigest=h();
 const policy={id:'class-v2-'+'a'.repeat(40)+'-'+proofDigest,version:8,supersedesPolicyId:'old',executionAccountId:account,state:'APPROVED',
   strategyVersion:'V1.3',strategyParameterSetId:'v13-champion-2-c52-confirm53',
   strategyParameterHash:'314e7b49f5cd9782175dbb88fb7a05bbf80bb4c5e1458d0d48a15348b35f6161',
   entryPolicyVersion:'v13-first-qualifying-cross-v2',championSelectionReviewId:'review',championSelectionEvidenceHash:h(),
   championSelectedBy:owner,championSelectedAt:new Date(now-7000),capitalLimitCents:4500,maxEntryStakeCents:1500,maxEntryAllInCents:1500,
   maxOpenPositions:1,maxDailyLossCents:4500,maxTotalLossCents:4500,maxQuoteAgeMs:2400,maxFeeEvidenceAgeMs:2300,
   feePolicyVersion:'owner_attested_historical_terms_v1',feeSourceUrl:'strata-durable-owner-fee://'+modelId,
   feeFormulaVersion:'standard-quadratic-0.07-v1',requireFullDepth:true,entryTimeInForce:'IOC',
   entryLimitSource:'DIRECT_CHAMPION_IOC_V2:SCOUT=520000:CONFIRM=530000:NATIVE_ZERO=1',createdBy:owner,approvedBy:owner,approvedAt:new Date(now-6000)};
 policy.policyHash=policyHash(policy);
 const z={owner,account,sha,custody,issuerDigest,custodyExpires:now+60000,policy,proofDigest,priorChainVerified:true,
   held:{name:'HOLD_TO_SETTLEMENT_V1',policyId:policy.id,policyHash:policy.policyHash,ownerId:owner,accountId:account},
   stake:{id:'strata-fixed-15-no-loss-cap-v1',revision:1,amount:1500,capital:4500,presetRevision:1},
   accountRevision:'7',epoch:'5',fence:'1',credentialBinding:h(),executionFingerprint:h(),
   killSwitch:true,executionEnabled:false,accountClear:true,released:true,armRequested:false,
   cashMicros:'80000000',reservedMicros:'0',signedCashDigest:h(),signedAt:now-15,flat:true,
   model:{id:modelId,policyHash:policy.policyHash,owner,account,source:'c326a69f596a11e8f8be2620402d39a8d4823920c21cc97c93a114d862699601',
    mode:'OWNER_ATTESTED_HISTORICAL_BASELINE',bindingVerified:true,entryRevoked:false,monitor:'unchanged',capture:'1',expires:now+60000,release:'a'.repeat(40)}};
 db.prepare('insert into state values(1,?)').run(JSON.stringify(z));
 db.prepare('insert into policy values(?,?)').run(policy.id,policy.policyHash);
 db.prepare('insert into fee values(?,1)').run(modelId);
 const read=()=>{let x=JSON.parse(db.prepare('select data from state').get().data);
   x.policy.approvedAt=new Date(x.policy.approvedAt);x.policy.championSelectedAt=new Date(x.policy.championSelectedAt);x.now=Date.now();return x};
 const fault={};
 const port={snapshot:async()=>read(),serializable:async(s,cb)=>{
   db.exec('BEGIN IMMEDIATE');
   try{
    let row=read();fault.state?.(row);
    const result=await cb({inspect:async()=>row,prepare:async fields=>JSON.stringify({...fields,...fault.proof}),
     record:async x=>{
       assert.equal(x.decision,digest(x.proofText));
       assert.equal(x.next.policyHash,policyHash(x.next));
       assert.equal(x.next.supersedesPolicyId,row.policy.id);
       assert.equal(x.next.version,row.policy.version+1);
       assert.equal(x.next.maxQuoteAgeMs,2400);assert.equal(x.next.maxFeeEvidenceAgeMs,2300);
       const amount=x.selection.amount;
       assert.deepEqual([x.next.maxEntryStakeCents,x.next.capitalLimitCents,x.next.maxEntryAllInCents],Array(3).fill(amount));
       db.prepare('insert into receipt values(?,?)').run(x.decision,x.proofText);
       db.prepare('insert into policy values(?,?)').run(x.next.id,x.next.policyHash);
       assert.equal(db.prepare('update fee set current=0 where id=? and current=1').run(row.model.id).changes,1);
       if(fault.halfway)throw Error('interrupted');
       db.prepare('insert into fee values(?,1)').run(x.nonce);
       row.model={...row.model,id:x.nonce,policyHash:x.next.policyHash};row.policy=x.next;row.proofDigest=x.decision;
       row.held={...row.held,policyId:x.next.id,policyHash:x.next.policyHash};
       row.accountRevision=String(Number(row.accountRevision)+1);
       const revision=x.selection.revision+1;
       row.stake={id:x.selection.savedId,revision,amount,capital:amount,presetRevision:1};
       assert.equal(db.prepare('update state set revision=?, data=? where revision=?').run(revision,JSON.stringify(row),revision-1).changes,1);
       return {policy:{...x.next,...fault.policy},amount,presetId:row.stake.id,policyId:x.next.id,policyHash:x.next.policyHash,revision,decision:x.decision,modelId:x.nonce,
        retired:true,armInvalidated:true,priorApprovalRevoked:true,commissioningDigest:x.commissioningDigest,heldPolicyHash:x.next.policyHash,
        now:Date.now(),authority:'NONE',...fault.result};
    }});
    db.exec('COMMIT');return result;
   }catch(e){db.exec('ROLLBACK');throw e}
 }};
 return {db,read,fault,session,issuer:heldStakeIssuer(port)};
}
test('save $20, $25, $30, $33.33, then down to $15 and $5 with prior fee rebinding',async()=>{
 const {db,read,session,issuer}=setup();let rev=1;
 for(const amount of [2000,2500,3000,3333,1500,500]){
   const p=await issuer.preview(session,save(amount,rev));
   assert.equal(p.savedId,'strata-cash-all-in-no-loss-v1');assert.equal(p.allocationPercent,100);
   assert.equal(p.tradingAuthorized,false);assert.equal(p.releaseAuthorized,false);
   const r=await issuer.confirm(session,consent(p));assert.equal(r.revision,++rev);
   assert.equal(r.tradingAuthorized,false);assert.equal(r.releaseAuthorized,false);
   const a=read();assert.equal(a.policy.maxEntryAllInCents,amount);assert.equal(a.model.policyHash,a.policy.policyHash);
   assert.equal(a.stake.id,p.savedId);assert.equal(a.held.name,'HOLD_TO_SETTLEMENT_V1');assert.equal(a.held.policyId,a.policy.id);
   assert.equal(a.executionEnabled,false);assert.equal(a.killSwitch,true);
   await assert.rejects(issuer.confirm(session,consent(p)));
 }
 assert.equal(db.prepare('select count(*) n from fee where current=1').get().n,1);db.close();
});
test('reject invalid wallet and insufficient signed cash',async()=>{
 const {db,issuer,session}=setup();
 for(const n of [0,499,2500001,NaN,2000.1,8001,'2000'])await assert.rejects(issuer.preview(session,save(n)));
 for(const b of [{owner:session.subject},{revision:2},{policyConfirmation:'approve'},{presetSelection:{...save(2000).presetSelection,presetId:'strata-cash-all-in-allocation-99pct-v1'}},
   {presetSelection:{...save(2000).presetSelection,presetId:'strata-cash-all-in-no-loss-v1'}},{presetSelection:{...save(2000).presetSelection,capitalBudgetCents:2001}}])
   await assert.rejects(issuer.preview(session,{...save(2000),...b}));db.close();
});
test('reject stale, cross-session, cross-tenant, unauthorized or mislabeled confirmations',async()=>{
 const {db,issuer,session}=setup();
 for(const delta of [{account:randomUUID()},{subject:randomUUID()},{sessionDigest:h()},{sha:'c'.repeat(40)},{aal:'aal1'},{expiresMs:0}]){
   const p=await issuer.preview(session,save(2000));await assert.rejects(issuer.confirm({...session,...delta},consent(p)));
 }
 for(const delta of [{confirmation:'RESET'},{modelConsent:''},{stakeConsent:''},{amount:3000}]){
   const p=await issuer.preview(session,save(2000));await assert.rejects(issuer.confirm(session,{...consent(p),...delta}));
 }
 assert.equal(db.prepare('select count(*) n from receipt').get().n,0);db.close();
});
test('disallow stale double approvals and challenge replay',async()=>{
 const {db,issuer,session}=setup();
 const a=await issuer.preview(session,save(2000)),b=await issuer.preview(session,save(3000));
 await issuer.confirm(session,consent(a));await assert.rejects(issuer.confirm(session,consent(b)));db.close();
});
test('roll back on changed consent context, mismatched evidence, partial write or forged receipt',async()=>{
 const {db,issuer,session,fault,read}=setup();
 const cases=[{state:z=>z.cashMicros='1'},{state:z=>z.signedCashDigest=h()},{state:z=>z.model.entryRevoked=true},
  {state:z=>z.model.monitor='changed'},{state:z=>z.model.capture='2'},{state:z=>z.model.id=randomUUID()},
  {state:z=>z.policy.maxQuoteAgeMs=5001},{state:z=>z.epoch='6'},{state:z=>z.fence='2'},{state:z=>z.accountRevision='8'},
  {state:z=>z.armRequested=true},{state:z=>z.executionEnabled=true},{state:z=>z.killSwitch=false},{state:z=>z.flat=false},
  {state:z=>z.signedAt=Date.now()-5001},{state:z=>z.priorChainVerified=false},{state:z=>z.held.policyId='unrelated'},
  {proof:{capitalCents:3000}},{proof:{stakeRevision:8}},{proof:{successorConsent:'renew'}},
  {halfway:true},{policy:{executionAccountId:randomUUID()}},{policy:{maxEntryStakeCents:2200}},{result:{modelId:randomUUID()}},{result:{authority:'LIVE'}},{result:{revision:99}},{result:{retired:false}}];
 for(const c of cases){
   const p=await issuer.preview(session,save(2000));Object.assign(fault,c);
   await assert.rejects(issuer.confirm(session,consent(p)));delete fault[Object.keys(c)[0]];
   assert.equal(read().stake.revision,1);assert.equal(db.prepare('select count(*) n from policy').get().n,1);
   assert.equal(db.prepare('select count(*) n from fee where current=1').get().n,1);
   assert.equal(db.prepare('select count(*) n from receipt').get().n,0);
 }
 db.close();
});
