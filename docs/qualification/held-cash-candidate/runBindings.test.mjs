// Offline SQL predicate tests. Execute the actual SELECTs on in-memory rows,
// with adapters for the PostgreSQL operators below. No connection, permission,
// signature or lock behavior is inferred from SQLite. Run the full function
// on disposable PostgreSQL under the restricted roles before release.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';

const body=readFileSync(new URL('./run-binding.fragment.sql',import.meta.url),'utf8');
const sha=s=>createHash('sha256').update(s).digest('hex');
function part(start,end){
 const a=body.indexOf(start),b=body.indexOf(end,a);
 assert.ok(a>0&&b>a,start);return body.slice(a,b);
}
const select=part('SELECT r.request_id,r.control_epoch',';\n  IF attempt.terms');
const credential=part('SELECT e.id AS eid',';\n\n routing:=');
const revoke=part('prior.state=\'APPROVED\' AND prior.review_provenance=',') IS TRUE THEN\n  binding:=prior.run_binding');

test('the class receipt join distinguishes the locked V1 evidence from cr.evidence',()=>{
 // Reject ambiguous PL/pgSQL identifiers before the SQLite adapter can mask them.
 assert.doesNotMatch(select,/(?<![.'])\b(?:evidence|decision)\b/);
 for(const key of ['executionFingerprint','verificationFingerprint'])
   assert.ok(select.includes("legacy->'evidence'->>'"+key+"'"));
});

test('account-first lock order, exact immutable decision and audited readback',()=>{
 const locks=['FOR UPDATE OF a','FOR SHARE OF k','FOR SHARE OF r,st,pol','INTO STRICT attempt','INSERT INTO private.strata_direct_rounding_review_audit'];
 for(let i=1;i<locks.length;i++)assert.ok(body.indexOf(locks[i-1])>0&&body.indexOf(locks[i-1])<body.indexOf(locks[i]));
 assert.equal(sha(part(' IF (can_approve OR can_revoke)','\nEND;')),
   'e34242440c46b07b1e7cb324ea93b7e4b1c28344ceeee728b58e4195cfdba1b5');
 assert.match(body,/IF NOT can_approve AND .*prior\.review_provenance='OWNER_APPROVED'/);
 assert.match(body,/binding:=prior\.run_binding;\s+can_revoke:=true;/);
 assert.doesNotMatch(body,/\b(?:GRANT|ALTER|CREATE|DROP|TRUNCATE)\s/i);
});

const exact='strata-cash-all-in-no-loss-v1';
const fixed='strata-fixed-15-no-loss-cap-v1';
const direct='DIRECT_CHAMPION_IOC_V2:SCOUT=520000:CONFIRM=530000:NATIVE_ZERO=1';
const release='a'.repeat(40),policyHash=sha('policy'),fee=sha('fee'),actor='synthetic-user',account='synthetic-account';
const binding={issuerRevision:release,documentationPolicyDigest:sha('documentation'),diagnostic:{receiptDigest:sha('diagnostic')}};
const evidence={provider:'synthetic-provider',connection:'synthetic-connection',executionFingerprint:sha('e'),
 verificationFingerprint:sha('v'),executionVerifiedAt:13,verificationVerifiedAt:14};
const routing={connection:evidence.connection,provider:evidence.provider,executionId:'e',verificationId:'v',
 executionAt:'13',verificationAt:'14',rules:sha('DIRECT_OWNER_RUN_V2:1:2:CHAMPION:NATIVE_ZERO:'+binding.documentationPolicyDigest)};
function rows(cents=2000,legacy=false,mutateProof=()=>{}){
 const budget=legacy?4500:cents,presetId=legacy?fixed:exact;
 const parameterHash='314e7b49f5cd9782175dbb88fb7a05bbf80bb4c5e1458d0d48a15348b35f6161';
 const proof={...routing,owner:actor,account,sha:release,previous:'before',hash:sha('old'),version:direct,
  champion:'v13-champion-2-c52-confirm53',parameters:parameterHash,action:'approve',aal:'aal2',
  confirmation:'APPROVE_CHAMPION_CEILING_V2_WITH_HOLD',execution:evidence.executionFingerprint,
  verification:evidence.verificationFingerprint,documentation:binding.documentationPolicyDigest,
  diagnostic:binding.diagnostic.receiptDigest,hold:'HOLD_TO_SETTLEMENT_V1',feeDigest:fee,
  feeVersion:'owner_attested_historical_terms_v1',formula:'formula',quoteMs:3000,feeMs:3000,
  scoutMicros:520000,confirmMicros:530000,brtiMs:3000,entryCents:cents,capitalCents:budget};
 if(!legacy)Object.assign(proof,{stakeConsent:'APPROVE_HELD_CHAMPION_CASH_ALL_IN_V1',
   policyConfirmation:'I_APPROVE_MY_OWN_STAKE_RISK_POLICY_REVISION',modelConsent:'BIND_SAME_HISTORICAL_FEE_SOURCE_TO_CHAMPION_POLICY_V1',
   allInCents:cents,presetId,selectedPresetId:presetId,allocationPercent:100,presetRevision:1,stakeRevision:4,
   marketFeeCheckRequired:true,genuineSourceVerified:false,sourceCaptureId:null,successorModel:'m',
   sessionDigest:sha('session'),previewDigest:sha('preview'),cashDigest:sha('cash')});
 mutateProof(proof);
 const decision=sha(JSON.stringify(proof)),id='class-v2-'+release+'-'+decision;
 const creds={owner_user_id:actor,financial_account_id:evidence.connection,provider_connection_id:evidence.provider,
   verification_reason:'credential_verified',revoked_at:null};
 return {
   v13_production_account:[{id:account,owner_user_id:actor,commissioned:true,subaccount:1,exchange_index:2,
     key_fingerprint:evidence.executionFingerprint,kalshi_connection_id:evidence.connection,fee_artifact_digest:fee,
     owner_control_epoch:8,execution_enabled:true,kill_switch:false,blocked_reason:null,policy_id:id,
     owner_held_policy:{name:proof.hold,ownerId:actor,accountId:account,policyId:id,policyHash}}],
   kalshi_connection_credentials:[{...creds,id:'e',role:'restricted_execution',key_fingerprint:evidence.executionFingerprint,verified_at:13},
    {...creds,id:'v',role:'verification',key_fingerprint:evidence.verificationFingerprint,verified_at:14}],
   strata_owner_arm_attempt:[{request_id:'req',execution_account_id:account,owner_user_id:actor,control_epoch:8,
     release_commit_sha:release,final_key_fingerprint:evidence.executionFingerprint,final_fee_digest:fee,
     final_policy_hash:policyHash,final_stake_cents:cents,state:'READY',created_at:55,expires_at:500}],
   v13_live_money_policy:[{id,execution_account_id:account,state:'APPROVED',policy_hash:policyHash,approved_at:49,
     approved_by:actor,created_by:actor,entry_limit_source:direct,supersedes_policy_id:'before',
     max_quote_age_ms:3000,max_fee_evidence_age_ms:3000,max_entry_stake_cents:cents,max_entry_all_in_cents:cents,
     max_open_positions:1,require_full_depth:true,capital_limit_cents:budget,max_daily_loss_cents:budget,
     max_total_loss_cents:budget,strategy_parameter_set_id:'v13-champion-2-c52-confirm53',strategy_parameter_hash:parameterHash,
     version:9,strategy_version:'V1.3',entry_policy_version:'v13-first-qualifying-cross-v2',champion_selected_by:actor,
     entry_time_in_force:'IOC',fee_policy_version:'owner_attested_historical_terms_v1',fee_formula_version:'formula',
     fee_source_url:'strata-durable-owner-fee://m'}],
   strata_configured_stake:[{execution_account_id:account,configured_stake_cents:cents,risk_capital_cents:budget,
     risk_preset_id:presetId,risk_preset_revision:1,revision:legacy?3:4}],
   strata_class_review_v2:[{account_id:account,owner_id:actor,policy_id:id,policy_hash:policyHash,predecessor:'before',
     confirmed_at:49,previous_hash:sha('old'),release_sha:release,decision,evidence:proof}],
   strata_current_class_v2:[{policy_id:id,decision}],
   strata_direct_rounding_authority:[{account_id:account,run_binding:{requestId:'prior'}}]
 };
}
function evaluate(data,revocation){
 const db=new DatabaseSync(':memory:');
 try{
   db.function('shaOf',sha);db.function('clock_timestamp',()=>100);
   db.function('regexp',(pattern,s)=>Number(typeof s==='string'&&new RegExp(pattern).test(s)));
   db.function('contains_json',(row,part)=>{
     if(row==null||part==null)return 0;
     const source=JSON.parse(row);
     return Number(Object.entries(JSON.parse(part)).every(([k,v])=>Object.hasOwn(source,k)&&source[k]===v));
   });
   for(const [name,items] of Object.entries(data)){
     const fields=Object.keys(items[0]);
     db.exec('CREATE TABLE '+name+' ('+fields.join(',')+')');
     const put=db.prepare('INSERT INTO '+name+' VALUES ('+fields.map(()=>'?').join(',')+')');
     for(const row of items)put.run(...fields.map(k=>row[k]==null?null:typeof row[k]==='string'?row[k]:
       typeof row[k]==='object'?JSON.stringify(row[k]):Number(row[k])));
   }
   const str=x=>"'"+JSON.stringify(x).replaceAll("'","''")+"'";
   function query(sql){
     const adapted=sql.replaceAll(/(?:public|private)\./g,'').replaceAll(/INTO STRICT (?:pair|attempt)\b/g,'')
       .replaceAll(/::(?:text|jsonb|numeric|timestamptz)/g,'').replaceAll('SELECT FROM','SELECT 1 FROM')
       .replaceAll(/extract\(epoch FROM ([ev]\.verified_at)\)/g,'$1')
       .replaceAll("encode(sha256(convert_to(cr.evidence,'UTF8')),'hex')","shaOf(cr.evidence)")
       .replaceAll("cr.evidence?'stakeRevision'","json_type(cr.evidence,'$.stakeRevision') IS NOT NULL")
       .replaceAll("p_binding#>>'{diagnostic,receiptDigest}'","p_binding->>'$.diagnostic.receiptDigest'")
       .replaceAll(/\bp_binding\b/g,str(binding)).replaceAll(/(?<![.'])\bevidence\b/g,str(evidence))
       .replaceAll(/\blegacy\b/g,str({evidence}))
       .replaceAll(/\bp_subject\b/g,"'"+actor+"'").replaceAll(/\bp_account\b/g,"'"+account+"'")
       .replaceAll(/(cr.evidence|prior.run_binding) @> routing/g,"contains_json($1,"+str(routing)+")")
       .replaceAll(/cr\.evidence @> jsonb_build_object\(([\s\S]*?)\)/g,'contains_json(cr.evidence,json_object($1))')
       .replaceAll("'marketFeeCheckRequired',true,'genuineSourceVerified',false","'marketFeeCheckRequired',json('true'),'genuineSourceVerified',json('false')")
       .replaceAll('jsonb_build_object','json_object').replaceAll(' ~ ',' REGEXP ');
     return db.prepare(adapted).all();
   }
   if(query(credential).length!==1)return null;
   if(revocation)return query('SELECT 1 FROM strata_direct_rounding_authority prior WHERE '+revoke).length===1;
   const found=query(select);
   return found.length===1&&found[0].terms!=null?JSON.parse(found[0].terms):null;
 }finally{db.close()}
}

test('legacy $15, exact $20 and repeat edits including a return to $15',()=>{
 assert.deepEqual(evaluate(rows(1500,true)),{});
 for(const cents of [500,1500,2000,2500,3000,3333,2500000])
   assert.deepEqual(evaluate(rows(cents)),{entryCents:cents,capitalCents:cents,presetId:exact,presetRevision:1,stakeRevision:4});
 for(const cents of [499,2500001])assert.equal(evaluate(rows(cents)),null);
});
test('active owner, release, both credentials, clock, lease-independent READY and risk terms must agree',()=>{
 const cases=[
   ['v13_production_account','owner_user_id','other'],['v13_production_account','execution_enabled',false],
   ['v13_production_account','kill_switch',true],['v13_production_account','owner_held_policy',{}],
   ['kalshi_connection_credentials','verified_at',10],['kalshi_connection_credentials','revoked_at',10],
   ['kalshi_connection_credentials','provider_connection_id','moved',1],['kalshi_connection_credentials','verified_at',16,1],
   ['strata_owner_arm_attempt','state','STARTED'],['strata_owner_arm_attempt','expires_at',99],
   ['strata_owner_arm_attempt','final_stake_cents',1500],['strata_owner_arm_attempt','final_fee_digest','old'],
   ['strata_owner_arm_attempt','final_policy_hash','old'],['strata_owner_arm_attempt','release_commit_sha','stale'],
   ['strata_owner_arm_attempt','control_epoch',7],['strata_configured_stake','revision',3],
   ['strata_configured_stake','risk_capital_cents',4500],['strata_configured_stake','risk_preset_id',fixed],
   ['v13_live_money_policy','max_entry_all_in_cents',1500],['v13_live_money_policy','state','REVOKED'],
   ['strata_current_class_v2','decision','revoked'],['strata_class_review_v2','policy_hash','old'],
   ['strata_direct_rounding_authority','run_binding',{requestId:'req'}]];
 for(const [table,k,v,i=0] of cases){
   const data=rows();data[table][i][k]=v;assert.equal(evaluate(data),null,table+'.'+k);
 }
 const duplicate=rows();duplicate.kalshi_connection_credentials.push(duplicate.kalshi_connection_credentials[0]);
 assert.equal(evaluate(duplicate),null);
});
test('otherwise consistent receipts cannot substitute consent, routing or allocations',()=>{
 for(const k of ['rules','documentation','execution','verification','connection','provider','executionAt','verificationAt',
    'executionId','verificationId','stakeConsent','modelConsent','policyConfirmation','stakeRevision','selectedPresetId',
    'sessionDigest','cashDigest','previewDigest','marketFeeCheckRequired','sourceCaptureId','allocationPercent','allInCents']){
    assert.equal(evaluate(rows(2000,false,proof=>delete proof[k])),null,k);
 }
});
test('prior revocation can outlive READY and wallet terms but stays owner and credential scoped',()=>{
 const data=rows();
 data.strata_owner_arm_attempt[0].state='EXPIRED';
 data.strata_configured_stake[0].configured_stake_cents=2500;
 const prev=data.strata_direct_rounding_authority[0];
 Object.assign(prev,{state:'APPROVED',review_provenance:'OWNER_APPROVED',reviewed_by_user_id:actor,owner_user_id:actor,
   revoked_at:null,expires_at:'infinity',execution_fingerprint:evidence.executionFingerprint,
   verification_fingerprint:evidence.verificationFingerprint,documentation_policy_digest:binding.documentationPolicyDigest,
   run_binding:{...routing,kind:'DIRECT_OWNER_RUN_V2',releaseSha:release,requestId:'prior',stakeCents:2000}});
 assert.equal(evaluate(data),null);assert.equal(evaluate(data,true),true);
 for(const change of [{state:'REVOKED'},{owner_user_id:'other'},{revoked_at:15},{run_binding:{...prev.run_binding,verificationId:'other'}}]){
   const delta=structuredClone(data);Object.assign(delta.strata_direct_rounding_authority[0],change);
   assert.equal(evaluate(delta,true),false);
 }
});
