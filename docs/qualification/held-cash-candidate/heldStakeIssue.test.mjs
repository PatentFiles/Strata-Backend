// Offline only. SQLite is a transaction double, not a PG role or signer proof.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {heldStakeIssuer} from './heldStakeIssue.ts';
import {controlledRunRules,policyDigest,retainedDiagnostic} from '../../../artifacts/api-server/src/lib/strata/directRoundingReviewEvidence.ts';
import {heldPostgresPort} from './heldPostgresPort.ts';
import {computeV13LiveMoneyPolicyHash as policyHash} from '../../../artifacts/api-server/src/lib/v13MoneyPolicyCodec.ts';
const digest=x=>createHash('sha256').update(x).digest('hex');
const h=()=>digest(randomUUID());
const save=(amount,revision=1)=>({configuredStakeCents:amount,policyConfirmation:'I_APPROVE_MY_OWN_STAKE_RISK_POLICY_REVISION',
 presetSelection:{capitalBudgetCents:amount,presetId:'strata-cash-all-in-no-loss-v1',presetRevision:1},revision});
const consent=({previewDigest,modelConsent,confirmation,stakeConsent})=>({previewDigest,modelConsent,confirmation,stakeConsent});
const repoId='repository-july-07-2026-c326a69f-v1',feeDigest='c326a69f596a11e8f8be2620402d39a8d4823920c21cc97c93a114d862699601';
const manualId='platform-upload-'+feeDigest;
function setup({manual=false,monitor='never_checked'}={}){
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
 const z={owner,account,sha,custody,issuerDigest,custodyExpires:now+60000,evidenceValidUntilMs:now+30000,policy,proofDigest,priorChainVerified:true,
   held:{name:'HOLD_TO_SETTLEMENT_V1',policyId:policy.id,policyHash:policy.policyHash,ownerId:owner,accountId:account},
   stake:{id:'strata-fixed-15-no-loss-cap-v1',revision:1,amount:1500,capital:4500,presetRevision:1},
   route:{connection:randomUUID(),provider:randomUUID(),executionId:randomUUID(),verificationId:randomUUID(),
     executionAt:'1781000010.120340',verificationAt:'1781000011.000001',verification:h()},
   accountRevision:'7',epoch:'5',fence:'1',credentialBinding:h(),executionFingerprint:h(),
   killSwitch:true,executionEnabled:false,accountClear:true,released:true,armRequested:false,
   cashMicros:'80000000',reservedMicros:'0',signedCashDigest:h(),signedAt:now-15,flat:true,
   model:{id:modelId,policyHash:policy.policyHash,owner,account,source:'c326a69f596a11e8f8be2620402d39a8d4823920c21cc97c93a114d862699601',
    mode:'OWNER_ATTESTED_HISTORICAL_BASELINE',bindingVerified:true,entryRevoked:false,monitor,release:'a'.repeat(40),
    confirmation:'I_APPROVE_OWNER_ATTESTED_HISTORICAL_FEE_TERMS_V1',approvedAtMs:now-5900,sourceCaptureId:null,
    genuineSourceVerified:false,knownPublicationChange:false,accountCaptureConflict:false,platformCaptureConflict:false,
    policyVersion:policy.feePolicyVersion,formula:policy.feeFormulaVersion,effectiveDate:'2026-07-07',
    baselineId:manual?manualId:repoId,baselineEnabled:true,baselineKind:'OWNER_ATTESTED_HISTORICAL_BASELINE',
    baselineDate:'2026-07-07',baselineFormula:policy.feeFormulaVersion,baselineDigest:feeDigest,retainedDigest:feeDigest,
    upload:manual?{id:'73',latestId:'73',baselineId:manualId,terms:'kalshi-july-07-2026-eea4ebde-v1',withdrawn:false}:null}};
 db.prepare('insert into state values(1,?)').run(JSON.stringify(z));
 db.prepare('insert into policy values(?,?)').run(policy.id,policy.policyHash);
 db.prepare('insert into fee values(?,1)').run(modelId);
 const read=()=>{let x=JSON.parse(db.prepare('select data from state').get().data);
   x.policy.approvedAt=new Date(x.policy.approvedAt);x.policy.championSelectedAt=new Date(x.policy.championSelectedAt);x.now=Date.now();return x};
 const fault={};
 const port={snapshot:async()=>read(),refresh:async(s,request)=>{
   const current=read();
   assert.equal(request.priorDigest,current.signedCashDigest);
   if(current.signedAt===Date.now())await new Promise(resolve=>setTimeout(resolve,2));
   const signedAt=Date.now(),signedCashDigest=h();
   db.prepare("UPDATE state SET data=json_set(data,'$.signedAt',?,'$.signedCashDigest',?)").run(signedAt,signedCashDigest);
   return {owner:current.owner,account:current.account,sha:current.sha,nonce:request.nonce,
     priorRevision:request.priorRevision,accountRevision:current.accountRevision,
     signedCashDigest,signedAt,cashMicros:current.cashMicros,reservedMicros:current.reservedMicros,flat:current.flat,...fault.refresh};
 },serializable:async(s,cb)=>{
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
       const receipt=JSON.parse(x.proofText);
       assert.equal(receipt.rules,controlledRunRules);assert.equal(receipt.documentation,policyDigest);
       assert.equal(receipt.diagnostic,retainedDiagnostic.receiptDigest);
       for(const [key,value] of Object.entries(row.route))assert.equal(receipt[key],value);
       assert.equal(receipt.cashDigest,row.signedCashDigest);assert.equal(receipt.signedAtMs,row.signedAt);
       assert.notEqual(receipt.cashDigest,receipt.previousCashDigest);
       assert.equal(receipt.publicationMonitor,row.model.monitor);
       assert.equal(receipt.genuineSourceVerified,false);assert.equal(receipt.sourceCaptureId,null);
       assert.equal(receipt.baseline,row.model.baselineId);assert.equal(receipt.marketFeeCheckRequired,true);
       assert.equal(receipt.retainedDigest,feeDigest);assert.equal(receipt.uploadId,row.model.upload?.id??null);
       assert.equal('publicationCapture' in receipt,false);
       row.model={...row.model,id:x.nonce,policyHash:x.next.policyHash,approvedAtMs:Date.now(),monitor:'never_checked'};row.policy=x.next;row.proofDigest=x.decision;
       row.held={...row.held,policyId:x.next.id,policyHash:x.next.policyHash};
       row.accountRevision=String(Number(row.accountRevision)+1);
       const revision=x.selection.revision+1;
       row.stake={id:x.selection.savedId,revision,amount,capital:amount,presetRevision:1};
       assert.equal(db.prepare('update state set revision=?, data=? where revision=?').run(revision,JSON.stringify(row),revision-1).changes,1);
       const persisted=read(),pol=persisted.policy,st=persisted.stake;
       const view={ownerUserId:persisted.owner,executionAccountId:persisted.account,executionAccountExists:!!persisted.account,
         configuredStakeCents:st.amount,riskCapitalCents:st.capital,riskPresetId:st.id,riskPresetRevision:st.presetRevision,
         stakeRevision:st.revision,policyApproved:pol.state==='APPROVED',policyVersion:pol.version,policyId:pol.id,
         policyHash:pol.policyHash,approvedMaxEntryStakeCents:pol.maxEntryStakeCents,
         approvedMaxEntryAllInCents:pol.maxEntryAllInCents,...fault.view};
       const policy=JSON.parse(JSON.stringify(Object.fromEntries(Object.entries({...pol,...fault.policy})
         .map(([key,value])=>[key.replace(/[A-Z]/g,c=>'_'+c.toLowerCase()),value]))));
       return {view,policy,amount,presetId:st.id,revision,decision:x.decision,modelId:x.nonce,
        retired:true,armInvalidated:true,noActivePriorApprovals:true,priorApprovalsRevoked:0,commissioningDigest:x.commissioningDigest,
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
   assert.equal(a.model.monitor,'never_checked');assert.equal(a.model.sourceCaptureId,null);assert.equal(a.model.genuineSourceVerified,false);
   assert.equal(a.executionEnabled,false);assert.equal(a.killSwitch,true);
   await assert.rejects(issuer.confirm(session,consent(p)));
 }
 assert.equal(db.prepare('select count(*) n from fee where current=1').get().n,1);db.close();
});
test('reject invalid wallet and insufficient signed cash',async()=>{
 const {db,issuer,session}=setup();
 for(const n of [0,499,2500001,NaN,2000.1,8001,'2000'])await assert.rejects(issuer.preview(session,save(n)));
 for(const b of [{owner:session.subject},{revision:2},{policyConfirmation:'approve'},{presetSelection:{...save(2000).presetSelection,presetId:'strata-cash-all-in-allocation-99pct-v1'}},
   {presetSelection:{...save(2000).presetSelection,presetId:'strata-cash-all-in-allocation-100pct-v1'}},{presetSelection:{...save(2000).presetSelection,capitalBudgetCents:2001}}])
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
  {state:z=>z.model.monitor='changed'},{state:z=>z.model.sourceCaptureId='2'},{state:z=>z.model.id=randomUUID()},
  {state:z=>z.policy.maxQuoteAgeMs=5001},{state:z=>z.epoch='6'},{state:z=>z.fence='2'},{state:z=>z.accountRevision='8'},
  {state:z=>z.armRequested=true},{state:z=>z.executionEnabled=true},{state:z=>z.killSwitch=false},{state:z=>z.flat=false},
  {state:z=>z.signedAt=Date.now()-5001},{state:z=>z.priorChainVerified=false},{state:z=>z.held.policyId='unrelated'},
  {proof:{policyConfirmation:'omitted'}},{proof:{capitalCents:3000}},{proof:{stakeRevision:8}},{proof:{successorConsent:'renew'}},
  {proof:{selectedPresetId:'strata-cash-all-in-allocation-100pct-v1'}},{result:{presetId:'strata-cash-all-in-allocation-100pct-v1'}},
  {result:{armInvalidated:false}},{result:{priorApprovalsRevoked:-1}},{result:{noActivePriorApprovals:false}},
  {result:{priorApprovalsRevoked:null}},{result:{policy:{policyHash:'test'}}},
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

test('repository and current manual terms preserve unknown publication freshness on each successor',async()=>{
 for(const manual of [false,true])for(const monitor of ['never_checked','unchanged','unavailable']){
   const {db,session,issuer,read}=setup({manual,monitor});
   for(const [rev,amount] of [[1,2000],[2,2500],[3,3000]]){
     const p=await issuer.preview(session,save(amount,rev));
     assert.equal(p.publicationMonitor,rev===1?monitor:'never_checked');
     assert.equal(p.historicalSourceAuthenticityVerified,false);assert.equal(p.publicationKnownCurrent,false);
     assert.equal(p.marketFeeCheckRequired,true);assert.equal(p.tradingAuthorized,false);
     await issuer.confirm(session,consent(p));
     assert.equal(read().model.baselineId,manual?manualId:repoId);
     assert.equal(read().model.monitor,'never_checked');assert.equal(read().model.sourceCaptureId,null);
     assert.equal(db.prepare('select count(*) n from fee where current=1').get().n,1);
   }
   db.close();
 }
});
test('locked recheck rejects changed identity, provenance, publication, revocation, or expiry',async()=>{
 const {db,session,issuer,fault,read}=setup();
 for(const changes of [{source:h()},{mode:'FRESH_CANONICAL_CAPTURE'},{owner:randomUUID()},{account:randomUUID()},
   {release:'c'.repeat(40)},{entryRevoked:true},{knownPublicationChange:true},{platformCaptureConflict:true},
   {accountCaptureConflict:true},{monitor:'changed'},{monitor:'unknown'},{monitor:'unchanged'},{monitor:'unavailable'},
   {approvedAtMs:Date.now()+60000},{approvedAtMs:Date.now()-5000},{bindingVerified:false},{baselineEnabled:false},
   {genuineSourceVerified:true},{sourceCaptureId:'1'},{sourceCaptureId:undefined},{confirmation:'other'},{formula:'other'},
   {effectiveDate:'2025-01-01'},{policyVersion:'other'},{baselineDate:'2027-01-01'},{baselineKind:'other'},
   {baselineFormula:'other'},{baselineId:manualId},{baselineId:'other'},{retainedDigest:h()},{baselineDigest:h()},
   {upload:{id:'1',terms:'incorrect'}}]){
   const p=await issuer.preview(session,save(2000));
   fault.state=z=>Object.assign(z.model,changes);
   await assert.rejects(issuer.confirm(session,consent(p)));
   assert.equal(read().stake.revision,1);
 }
 for(const changes of [{knownPublicationChange:true},{publicationMonitor:'unchanged'},{publicationCapture:'1'},
    {sourceCaptureId:'1'},{genuineSourceVerified:true},{modelConfirmation:'other'},{retainedDigest:h()},
    {marketFeeCheckRequired:false},{baseline:manualId},{feeMs:5001}]){
   delete fault.state;fault.proof=changes;
   const p=await issuer.preview(session,save(2000));await assert.rejects(issuer.confirm(session,consent(p)));
 }
 delete fault.proof;
 for(const mutation of [z=>z.evidenceValidUntilMs=Date.now()-1,z=>z.signedAt=Date.now()-5001]){
   const p=await issuer.preview(session,save(2000));fault.state=mutation;
   await assert.rejects(issuer.confirm(session,consent(p)));
 }
 assert.equal(db.prepare('select count(*) n from receipt').get().n,0);db.close();
});
test('manual upload must be the current supported nonwithdrawn baseline on every approval',async()=>{
 const {db,session,issuer,fault}=setup({manual:true});
 for(const changes of [{id:'72'},{latestId:'74'},{withdrawn:true},{withdrawn:null},{terms:'other'},{baselineId:repoId},
    {id:'74',latestId:'74'}]){
  const p=await issuer.preview(session,save(2000));fault.state=z=>Object.assign(z.model.upload,changes);
  await assert.rejects(issuer.confirm(session,consent(p)));
 }
 assert.equal(db.prepare('select count(*) n from receipt').get().n,0);db.close();
});

test('exact all-in $15 to $20, saved revision 3 to 4, matches the authenticated wallet',async()=>{
 const {db,read,session,issuer}=setup();
 db.exec("UPDATE state SET revision=3,data=json_set(data,'$.stake.revision',3)");
 const body=save(2000,3),selected=body.presetSelection;
 const preview=await issuer.preview(session,body);
 assert.equal(preview.previous,1500);assert.equal(preview.selectedId,selected.presetId);
 assert.equal(preview.allocationPercent,100);assert.equal(preview.includesFees,true);
 const result=await issuer.confirm(session,consent(preview));
 const view=result.view,persisted=read(),proof=JSON.parse(db.prepare('SELECT payload FROM receipt').get().payload);
 assert.equal(proof.selectedPresetId,selected.presetId);assert.equal(proof.presetId,selected.presetId);
 assert.equal(proof.policyConfirmation,body.policyConfirmation);
 assert.equal(persisted.stake.id,selected.presetId);assert.equal(persisted.stake.revision,4);
 assert.deepEqual(view,{ownerUserId:session.subject,executionAccountId:session.account,executionAccountExists:true,
   configuredStakeCents:2000,riskCapitalCents:2000,riskPresetId:selected.presetId,riskPresetRevision:1,stakeRevision:4,
   policyApproved:true,policyVersion:9,policyId:persisted.policy.id,policyHash:persisted.policy.policyHash,
   approvedMaxEntryStakeCents:2000,approvedMaxEntryAllInCents:2000});
 assert.equal(persisted.held.policyHash,view.policyHash);assert.equal(persisted.held.name,'HOLD_TO_SETTLEMENT_V1');
 assert.equal(result.tradingAuthorized,false);assert.equal(result.releaseAuthorized,false);
 db.close();
});
test('roll back when the persisted wallet would not confirm the same decision',async()=>{
 const {db,issuer,session,fault,read}=setup();
 for(const changes of [{ownerUserId:randomUUID()},{executionAccountId:randomUUID()},{executionAccountExists:false},
    {configuredStakeCents:1500},{riskCapitalCents:4500},{riskPresetId:'strata-cash-all-in-allocation-100pct-v1'},
    {riskPresetRevision:2},{stakeRevision:1},{policyApproved:false},{policyVersion:8},{policyId:'old'},
    {policyHash:h()},{approvedMaxEntryStakeCents:1500},{approvedMaxEntryAllInCents:2001},{extra:true},null]){
   if(changes===null)fault.result={view:null};else fault.view=changes;
   const p=await issuer.preview(session,save(2000));
   await assert.rejects(issuer.confirm(session,consent(p)),/held_stake_refused/);
   assert.equal(read().stake.revision,1);assert.equal(read().stake.amount,1500);
   assert.equal(db.prepare('SELECT count(*) n FROM receipt').get().n,0);
   assert.equal(db.prepare('SELECT count(*) n FROM policy').get().n,1);
   assert.equal(db.prepare('SELECT count(*) n FROM fee WHERE current=1').get().n,1);
 }
 db.close();
});

test('private transaction controls use one connection, verify before COMMIT and never replay an unknown result',async()=>{
 const {session,db,read}=setup();
 for(const fault of ['none','role','custody','secondPreflight','readback','lostCommit','rollbackInstead','withdrawal','unlockFailure']){
  const calls=[];let checks=0,releases=0,discarded=false;
  const c={
   query:async(sql,args)=>{
    if(sql.includes('pg_try_advisory_lock_shared')){calls.push('pin');return {rows:[{acquired:fault!=='withdrawal'}]}}
    if(sql.includes('pg_advisory_unlock_shared')){calls.push('unlock');return {rows:[{released:fault!=='unlockFailure'}]}}
    calls.push(sql.split(' ')[0]);
    if(sql.startsWith('SET '))assert.equal(sql,"SET LOCAL lock_timeout='1500ms'; SET LOCAL statement_timeout='4s'");
    if(sql.startsWith('SELECT session_user')){
     assert.deepEqual(args,['off']);
     return {rows:[{valid:fault!=='role'}]};
    }
    if(sql==='COMMIT'&&fault==='lostCommit')throw Error('lost reply');
    return {command:sql==='COMMIT'&&fault==='rollbackInstead'?'ROLLBACK':sql};
   },
   release:discard=>{releases++;discarded=discard}
  };
  const pool={connect:async()=>c};
  const gate={
   preflight:async(client,s)=>{assert.equal(client,c);assert.equal(s,session);checks++;
     return fault!=='custody'&&!(fault==='secondPreflight'&&checks===2)},
   inspect:async(client,s,lock)=>{assert.equal(client,c);assert.equal(lock,true);return read()},
   prepare:async(client,s,fields)=>{assert.equal(client,c);return JSON.stringify(fields)},
   record:async(client,s,x)=>{assert.equal(client,c);calls.push('record');return {decision:x.decision}}
  };
  const port=heldPostgresPort(pool,gate);
  const attempt=()=>port.serializable(session,async tx=>{
   const prior=await tx.inspect();
   const proofText=await tx.prepare({fixture:true});
   const receipt=await tx.record({prior,proofText,owner:session.subject,account:session.account,
     sessionDigest:session.sessionDigest,decision:'decision',expires:prior.signedAt+5000});
   if(fault==='readback')throw Error('mismatch');
   assert.equal(receipt.decision,'decision');
   return 'checked';
  });
  if(fault==='none'||fault==='unlockFailure'){
   assert.equal(await attempt(),'checked');assert.equal(checks,2);
   assert.deepEqual(calls,['pin','BEGIN','SET','SELECT','record','SELECT','COMMIT','unlock']);
  }else if(fault==='withdrawal'){
   await assert.rejects(attempt(),/held_stake_refused/);
   assert.deepEqual(calls,['pin']);
  }else if(fault==='lostCommit'||fault==='rollbackInstead'){
   await assert.rejects(attempt(),/held_commit_unknown_read_back_before_retry/);
   assert.equal(calls.filter(x=>x==='COMMIT').length,1);
   assert.equal(calls.includes('ROLLBACK'),false);
  }else{
   await assert.rejects(attempt(),/held_stake_refused/);
   assert.equal(calls.includes('COMMIT'),false);assert.equal(calls.at(-1),'ROLLBACK');
   if(fault==='role'||fault==='custody')assert.equal(calls.includes('record'),false);
  }
  assert.equal(releases,1);assert.equal(discarded,fault!=='none');
 }
 db.close();
});
test('private preview never writes and cannot commit a partial decision',async()=>{
 const {db,read,session}=setup();const calls=[],modes=[];
 const c={query:async(sql,args)=>{
   if(sql.includes('pg_try_advisory_lock_shared'))return {rows:[{acquired:true}]};
   calls.push(sql.split(' ')[0]);
   if(sql.startsWith('BEGIN ')){
    assert.match(sql,/^BEGIN ISOLATION LEVEL SERIALIZABLE READ (ONLY|WRITE)$/);
    modes.push(sql.endsWith('READ ONLY')?'on':'off');
   }
   if(sql.startsWith('SET '))assert.equal(sql,"SET LOCAL lock_timeout='1500ms'; SET LOCAL statement_timeout='4s'");
   if(sql.startsWith('SELECT session_user')){assert.deepEqual(args,[modes.at(-1)]);return {rows:[{valid:true}]}}
   return {command:sql};
 },release:()=>{}};
 const gate={preflight:async()=>true,inspect:async(client,s,lock)=>{assert.equal(lock,false);return read()}};
 const port=heldPostgresPort({connect:async()=>c},gate);
 assert.equal((await port.snapshot(session)).stake.amount,1500);
 assert.equal(calls.at(-1),'ROLLBACK');
 await assert.rejects(port.serializable(session,async()=>({ok:true})),/held_stake_refused/);
 assert.deepEqual(modes,['on','off']);
 assert.equal(calls.filter(x=>x==='SET').length,2);
 assert.equal(calls.filter(x=>x==='ROLLBACK').length,2);assert.equal(calls.includes('COMMIT'),false);db.close();
});

test('time for owner review never extends the five-second signed cash deadline',async t=>{
 t.mock.timers.enable({apis:['Date'],now:Date.now()});
 const {session,db,issuer,read,fault}=setup();
 const p=await issuer.preview(session,save(2000));
 t.mock.timers.tick(8000);
 const result=await issuer.confirm(session,consent(p));
 assert.equal(result.view.configuredStakeCents,2000);
 assert.equal(read().signedAt,Date.now());
 t.mock.timers.tick(1);
 const next=await issuer.preview(session,save(2500,2));
 t.mock.timers.tick(8000);
 fault.refresh={signedAt:Date.now()-5001};
 await assert.rejects(issuer.confirm(session,consent(next)));
 assert.equal(read().stake.amount,2000);
 db.close();
});
test('reject substituted route, unbound cash, or missing worker evidence',async()=>{
 const {session,db,issuer,read,fault}=setup();
 const cases=[{refresh:{nonce:randomUUID()}},{refresh:{account:randomUUID()}},{refresh:{flat:false}},
   {refresh:{sha:'f'.repeat(40)}},{refresh:{signedCashDigest:h()}},{refresh:{cashMicros:'75000000'}},
   {refresh:{accountRevision:'9'}},{refresh:{owner:randomUUID()}},{refresh:{reservedMicros:'1'}},
   {state:z=>z.route.verification=z.executionFingerprint},{state:z=>z.route.executionAt='18000'},
   {state:z=>z.route.executionId=randomUUID()},{state:z=>z.route.verificationAt='1781000011.000000'}];
 for(const field of ['rules','documentation','diagnostic','connection','provider','executionId','verificationId',
     'execution','verification','executionAt','verificationAt','accountRevision','signedAtMs','confirmedAfterMs']){
   cases.push({proof:{[field]:undefined}},{proof:{[field]:h()}});
 }
 for(const change of cases){
  const p=await issuer.preview(session,save(2000));
  Object.assign(fault,change);
  await assert.rejects(issuer.confirm(session,consent(p)),/held_stake_refused/);
  delete fault[Object.keys(change)[0]];
  assert.equal(read().stake.amount,1500);
  assert.equal(db.prepare('select count(*) n from receipt').get().n,0);
 }
 db.close();
});
