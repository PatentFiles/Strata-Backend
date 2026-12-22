import assert from 'node:assert/strict';
import test, {after} from 'node:test';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {digest as auditDigest} from '../v13-production/types';
import {pool} from '@workspace/db';
import {createIsolatedLedgerTestDatabase} from './isolatedLedgerTestDatabase';
import {ownerSelfActivationOutcome,OWNER_SELF_ACTIVATION_OUTCOME_SQL} from './ownerSelfAccountActivation';
import {OWNER_POLICY_RELEASE_APPROVALS_SQL,validateRiskSaveInvalidation} from './ownerPolicyReleaseRenewal';
import {ownerPolicyApprovalFixture} from '../strategies/ownerApprovedPolicyRenewal.testFixture';
import {approvedFromRow} from './approvedPolicyRow';
import {computeV13LiveMoneyPolicyHash} from '../v13LiveMoneyRisk';

// A new database on the explicitly fenced local test cluster. No production
// records, exchange credentials, activation writer, or worker are involved.
after(()=>pool.end());
const ownerA='11111111-1111-4111-8111-111111111111';
const ownerB='22222222-2222-4222-8222-222222222222';
const foreignOwner='99999999-9999-4999-8999-999999999999';
const sha='a'.repeat(40),otherSha='b'.repeat(40),policyA='c'.repeat(64),policyB='d'.repeat(64);
const approvalA='33333333-3333-4333-8333-333333333333',approvalB='55555555-5555-4555-8555-555555555555';
const qualificationA='44444444-4444-4444-8444-444444444444',qualificationB='66666666-6666-4666-8666-666666666666';
const reviewA='abababab-abab-4bab-8bab-abababababab',reviewB='cdcdcdcd-cdcd-4dcd-8dcd-cdcdcdcdcdcd';
const reviewQualificationA='12121212-1212-4212-8212-121212121212';
const qualificationDigestA='1'.repeat(64),qualificationDigestB='2'.repeat(64);
const observedAt='2026-01-01T00:00:00.000Z',expiresAt='2026-01-01T00:15:00.000Z';
const confirmedAt='2026-01-01T00:01:00.000Z',reviewedAt='2026-01-01T00:02:00.000Z';
const ownerConfirmation='I_AUTHORIZE_OWNER_ONLY_STANDING_EXECUTION_FOR_THIS_EXACT_SHA_ACCOUNT_POLICY_V1';
const reviewNote='The authenticated account owner authorizes this exact deployed release after the application signed technical qualification. This is owner consent, not an independent review or a claim of machine attestation.';
const reviewUrl='https://github.com/PatentFiles/Strata-Backend/commit/'+sha;
function reviewDigest(owner:string,account:string,policy:string,qid:string,qualification:string){
 return createHash('sha256').update(JSON.stringify({actor:owner,owner,sha,qid,account,policy,qualification,
  note:reviewNote,url:reviewUrl,scope:ownerConfirmation})).digest('hex');
}
const INDEX_NAME='strata_owner_activation_readback_lookup_v1';
const migration=readFileSync('../../supabase/migrations/20261222002555_owner_activation_readback_progress.sql','utf8');
type Row=Record<string,unknown>;
type Plan=Row&{Plans?:Plan[]};
function nodes(plan:Plan):Plan[]{return [plan,...(plan.Plans??[]).flatMap(nodes)];}

async function fixture(){
 const db=await createIsolatedLedgerTestDatabase();
 try{
  await db.exec(`CREATE SCHEMA private;
   DO $$BEGIN IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon; END IF;
    IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated; END IF;END$$;
   CREATE TABLE private.strata_owner_arm_attempt(request_id uuid PRIMARY KEY,stage text NOT NULL,state text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now());
   CREATE TABLE public.v13_production_account(id text PRIMARY KEY,owner_user_id uuid NOT NULL,
    policy_id text NOT NULL,execution_enabled boolean NOT NULL,kill_switch boolean NOT NULL);
   CREATE TABLE public.v13_live_money_policy(id text PRIMARY KEY,execution_account_id text NOT NULL,
    state text NOT NULL,policy_hash text NOT NULL);
   CREATE TABLE private.strata_protective_release_qualification(qualification_id uuid PRIMARY KEY,
    release_commit_sha text NOT NULL,owner_user_id uuid NOT NULL,execution_account_id text NOT NULL,
    evidence_digest text NOT NULL,observed_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL DEFAULT now()+interval '15 minutes',
    CHECK(expires_at>observed_at AND expires_at<=observed_at+interval '15 minutes'));
   CREATE TABLE private.strata_owner_sha_approvals(approval_id uuid PRIMARY KEY,owner_user_id uuid NOT NULL,
    execution_account_id text NOT NULL,release_commit_sha text NOT NULL,qualification_id uuid NOT NULL,
    qualification_digest text NOT NULL,confirmed_at timestamptz NOT NULL DEFAULT now(),revoked_at timestamptz);
   CREATE TABLE private.strata_standing_execution_reviews(release_id uuid PRIMARY KEY,owner_user_id uuid NOT NULL,
    execution_account_id text NOT NULL,release_commit_sha text NOT NULL,policy_hash text NOT NULL,
    independent_reviewer_id uuid,qualification_id uuid NOT NULL,evidence_digest text NOT NULL,
    confirmation text NOT NULL,state text NOT NULL DEFAULT 'approved',created_at timestamptz NOT NULL DEFAULT now(),
    revoked_at timestamptz,review_authority text NOT NULL,owner_authorizer_id uuid,review_note text NOT NULL,review_url text NOT NULL);
   CREATE TABLE private.kalshi_account_worker_lease(execution_account_id text PRIMARY KEY,owner_user_id uuid NOT NULL,
    state text NOT NULL,account_kill boolean NOT NULL,arm_requested boolean NOT NULL);
   CREATE TABLE public.v13_production_observation(id text PRIMARY KEY,account_id text NOT NULL,
    kind text NOT NULL,payload jsonb NOT NULL,digest text NOT NULL,observed_at timestamptz NOT NULL DEFAULT now());`);
  for(const [owner,account,policy,approval,qualification,review,digest] of [
   [ownerA,'activation-account-a',policyA,approvalA,qualificationA,reviewA,qualificationDigestA],
   [ownerB,'activation-account-b',policyB,approvalB,qualificationB,reviewB,qualificationDigestB],
  ]){
   await db.query('INSERT INTO public.v13_production_account VALUES($1,$2,$1,true,false)',[account,owner]);
   await db.query("INSERT INTO public.v13_live_money_policy VALUES($1,$1,'APPROVED',$2)",[account,policy]);
   await db.query('INSERT INTO private.strata_protective_release_qualification VALUES($1,$2,$3,$4,$5,$6,$7)',
    [qualification,sha,owner,account,digest,observedAt,expiresAt]);
   await db.query('INSERT INTO private.strata_owner_sha_approvals VALUES($1,$2,$3,$4,$5,$6,$7,NULL)',
    [approval,owner,account,sha,qualification,digest,confirmedAt]);
   await db.query(`INSERT INTO private.strata_standing_execution_reviews(
    release_id,owner_user_id,execution_account_id,release_commit_sha,policy_hash,independent_reviewer_id,
    qualification_id,evidence_digest,confirmation,state,created_at,revoked_at,review_authority,owner_authorizer_id,review_note,review_url)
    VALUES($1,$2,$3,$4,$5,NULL,$6,$7,$8,'approved',$9,NULL,'OWNER_SELF_V1',$2,$10,$11)`,
    [review,owner,account,sha,policy,qualification,reviewDigest(owner!,account!,policy!,qualification!,digest!),ownerConfirmation,reviewedAt,reviewNote,reviewUrl]);
   await db.query("INSERT INTO private.kalshi_account_worker_lease VALUES($1,$2,'released',false,false)",[account,owner]);
   const payload={ownerId:owner,accountId:account,sha,policyHash:policy,approvalId:approval,reviewId:review,qualificationId:qualification};
   await db.query(`INSERT INTO public.v13_production_observation(id,account_id,kind,payload,digest)
    VALUES($1,$2,'OWNER_SELF_ACCOUNT_ACTIVATED',$3::jsonb,$4)`,[account+'-receipt',account,JSON.stringify(payload),auditDigest(payload)]);
  }
  // Q2 is a later owner-review proof for the same scope. The durable SHA
  // approval retains its original Q1; neither immutable record is rewritten.
  await db.query('INSERT INTO private.strata_protective_release_qualification VALUES($1,$2,$3,$4,$5,$6,$7)',
   [reviewQualificationA,sha,ownerA,'activation-account-a','4'.repeat(64),observedAt,expiresAt]);
  // Most observations are runtime history. Some deliberately have the right
  // kind but a different owner or release, so a kind-only index is insufficient.
  await db.query(`INSERT INTO public.v13_production_observation(id,account_id,kind,payload,digest)
   SELECT 'unrelated-'||n,'activation-account-a',
    CASE WHEN n%8=0 THEN 'OWNER_SELF_ACCOUNT_ACTIVATED' ELSE 'RECONCILIATION' END,
    jsonb_build_object('ownerId',CASE WHEN n%16=0 THEN $1::text ELSE $2::text END,
     'sha',CASE WHEN n%16=0 THEN $3::text ELSE $4::text END,
     'sample',n,'details',repeat('unrelated runtime observation ',8)),repeat('f',64)
   FROM generate_series(1,40000) n`,[ownerA,foreignOwner,otherSha,sha]);
  await db.exec(`ANALYZE public.v13_production_observation;ANALYZE public.v13_production_account;
   ANALYZE public.v13_live_money_policy;ANALYZE private.strata_owner_sha_approvals;
   ANALYZE private.kalshi_account_worker_lease;ANALYZE private.strata_protective_release_qualification;
   ANALYZE private.strata_standing_execution_reviews;`);
  return db;
 }catch(error){await db.close();throw error;}
}

test('native activation readback avoids scanning accumulated history and retains exact authority checks',async t=>{
 const db=await fixture();
 const setReceipt=async(fields:Row,remove:string[]=[])=>{
  const row=(await db.query("SELECT payload FROM public.v13_production_observation WHERE id='activation-account-a-receipt'")).rows[0]!;
  const payload={...(row.payload as Row),...fields};for(const key of remove)delete payload[key];
  await db.query("UPDATE public.v13_production_observation SET payload=$1::jsonb,digest=$2 WHERE id='activation-account-a-receipt'",
   [JSON.stringify(payload),auditDigest(payload)]);
 };
 const setReviewQualification=async(qid:string)=>{
  const qualification=qid===qualificationA?qualificationDigestA:'4'.repeat(64);
  await db.query('UPDATE private.strata_standing_execution_reviews SET qualification_id=$1,evidence_digest=$2 WHERE release_id=$3',
   [qid,reviewDigest(ownerA,'activation-account-a',policyA,qid,qualification),reviewA]);
 };
 const explain=async()=>{
  const result=await db.query('EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON) '+OWNER_SELF_ACTIVATION_OUTCOME_SQL,[ownerA,sha]);
  const documents=result.rows[0]?.['QUERY PLAN'] as Array<{Plan:Plan;'Execution Time':number}>;
  assert.equal(documents.length,1);
  return documents[0]!;
 };
 try{
  await t.test('reproduce the unindexed history scan, then verify the narrow index removes it',async()=>{
   const before=await explain();
   const scans=nodes(before.Plan).filter(p=>p['Node Type']==='Seq Scan'&&p['Relation Name']==='v13_production_observation');
   assert.ok(scans.length>0,'baseline must reproduce the observation table scan');
   const discarded=scans.reduce((n,p)=>n+Number(p['Rows Removed by Filter']??0)*Number(p['Actual Loops']??1),0);
   assert.ok(discarded>=39990,'baseline must inspect the substantial unrelated history');
   const receiptsBefore=await db.query("SELECT id,payload,digest FROM public.v13_production_observation WHERE id IN ('activation-account-a-receipt','activation-account-b-receipt') ORDER BY id");
   await db.exec(migration);await db.exec(migration);
   assert.deepEqual((await db.query("SELECT id,payload,digest FROM public.v13_production_observation WHERE id IN ('activation-account-a-receipt','activation-account-b-receipt') ORDER BY id")).rows,
    receiptsBefore.rows,'the repeatable additive migration must preserve activation history');
   await db.exec('ANALYZE public.v13_production_observation');
   const indexed=await explain(),indexedNodes=nodes(indexed.Plan);
   assert.ok(indexedNodes.some(p=>p['Index Name']===INDEX_NAME),'the actual production lookup must use the receipt index');
   assert.equal(indexedNodes.some(p=>p['Node Type']==='Seq Scan'&&p['Relation Name']==='v13_production_observation'),false);
   assert.ok(indexed['Execution Time']<1000,'receipt lookup must finish well inside the owner ARM budget');
   console.info(JSON.stringify({event:'activation_readback_native_plan',noiseRows:40000,
    baselineMs:before['Execution Time'],indexedMs:indexed['Execution Time'],baselineDiscarded:discarded,index:INDEX_NAME}));
  });
  await t.test('the actual migration repairs invalid or not-ready indexes without rewriting the journal',async()=>{
   // The isolated harness created this fresh random database on a fenced local
   // cluster. Set only its catalog flags to model either interrupted concurrent
   // build phase deterministically, without canceling or touching other sessions.
   const location=(await db.query('SELECT current_database() AS name')).rows[0]!;
   assert.match(String(location.name),/^strata_ledger_test_[a-f0-9]{32}$/);
   const status=async()=>(await db.query(`SELECT i.indisvalid,i.indisready,i.indislive,n.nspname,
    pg_get_indexdef(i.indexrelid) AS definition FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid
    JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE i.indexrelid='public.strata_owner_activation_readback_lookup_v1'::regclass`)).rows[0]!;
   const journal=async()=>(await db.query(`SELECT count(*)::text AS rows,
    md5(string_agg(id||':'||xmin::text||':'||digest,'|' ORDER BY id)) AS fingerprint
    FROM public.v13_production_observation`)).rows;
   const before=await status(),journalBefore=await journal();
   assert.equal(before.indisvalid,true);assert.equal(before.indisready,true);assert.equal(before.nspname,'public');
   for(const wasReady of [true,false]){
    await db.query(`UPDATE pg_index SET indisvalid=false,indisready=$1
     WHERE indexrelid='public.strata_owner_activation_readback_lookup_v1'::regclass`,[wasReady]);
    const invalid=await status();assert.equal(invalid.indisvalid,false);assert.equal(invalid.indisready,wasReady);
    assert.equal(nodes((await explain()).Plan).some(p=>p['Index Name']===INDEX_NAME),false,
     'an invalid index must reproduce the unusable production state');
    await db.exec(migration);
    const repaired=await status();assert.equal(repaired.indisvalid,true);assert.equal(repaired.indisready,true);
    assert.equal(repaired.indislive,true);assert.equal(repaired.definition,before.definition);
    assert.ok(nodes((await explain()).Plan).some(p=>p['Index Name']===INDEX_NAME),'REINDEX restores planner use');
    assert.deepEqual(await journal(),journalBefore,'repair must not change any observation row, digest or row version');
   }
  });
  await t.test('the actual migration records stage timings durably and rejects replacement history',async()=>{
   const request='77777777-7777-4777-8777-777777777777';
   await db.query(`INSERT INTO private.strata_owner_arm_attempt(request_id,stage,state,progress_events)
    VALUES($1,'account','PREPARING','[{"stage":"forged-ready"}]')`,[request]);
   const progress=async()=>{
    const row=(await db.query('SELECT progress_events FROM private.strata_owner_arm_attempt WHERE request_id=$1',[request])).rows[0];
    assert.ok(row);return row.progress_events as Array<{stage:string;startedAt:string;completedAt:string|null}>;
   };
   const initial=await progress();assert.equal(initial.length,1);assert.equal(initial[0]!.stage,'account');
   assert.equal(initial[0]!.completedAt,null);assert.ok(Number.isFinite(Date.parse(initial[0]!.startedAt)));
   await db.query("UPDATE private.strata_owner_arm_attempt SET stage='reconciling',updated_at=clock_timestamp() WHERE request_id=$1",[request]);
   const reconciled=await progress();assert.equal(reconciled.length,2);
   assert.equal(reconciled[0]!.startedAt,initial[0]!.startedAt);
   assert.equal(reconciled[0]!.completedAt,reconciled[1]!.startedAt);
   assert.equal(reconciled[1]!.completedAt,null);
   assert.deepEqual(await progress(),reconciled,'another read or refresh sees the same committed timing');
   await db.query("UPDATE private.strata_owner_arm_attempt SET stage='activation_readback',updated_at=clock_timestamp() WHERE request_id=$1",[request]);
   await db.query("UPDATE private.strata_owner_arm_attempt SET state='BLOCKED',updated_at=clock_timestamp() WHERE request_id=$1",[request]);
   const blocked=await progress();assert.equal(blocked.length,3);
   assert.ok(blocked.every(event=>event.completedAt!==null));
   for(const event of blocked)assert.ok(Date.parse(event.completedAt!)>=Date.parse(event.startedAt));
   await db.query("UPDATE private.strata_owner_arm_attempt SET progress_events='[]'::jsonb WHERE request_id=$1",[request]);
   assert.deepEqual(await progress(),blocked,'a caller cannot overwrite the measured stage history');
   await db.exec(migration);assert.deepEqual(await progress(),blocked,'migration reapplication preserves timing history');
  });
  await t.test('later START records cannot rewrite an already completed ARM stage',async()=>{
   const request='88888888-8888-4888-8888-888888888888';
   const progress=async()=>(await db.query('SELECT progress_events FROM private.strata_owner_arm_attempt WHERE request_id=$1',[request])).rows[0]!.progress_events as Array<{stage:string;startedAt:string;completedAt:string|null}>;
   await db.query("INSERT INTO private.strata_owner_arm_attempt(request_id,stage,state) VALUES($1,'account','PREPARING')",[request]);
   await db.query("UPDATE private.strata_owner_arm_attempt SET stage='ready',state='READY',updated_at=clock_timestamp() WHERE request_id=$1",[request]);
   const ready=await progress();assert.equal(ready.length,2);assert.equal(ready[1]!.stage,'ready');
   assert.notEqual(ready[1]!.completedAt,null);
   await db.query("UPDATE private.strata_owner_arm_attempt SET stage='start_checks',state='STARTING',updated_at=clock_timestamp() WHERE request_id=$1",[request]);
   const starting=await progress();assert.equal(starting.length,3);
   assert.deepEqual(starting.slice(0,2),ready,'waiting for the owner to press START is not ARM validation time');
   assert.equal(starting[2]!.stage,'start_checks');assert.equal(starting[2]!.completedAt,null);
   await db.query("UPDATE private.strata_owner_arm_attempt SET stage='started',state='STARTED',updated_at=clock_timestamp() WHERE request_id=$1",[request]);
   const started=await progress();assert.equal(started.length,4);assert.deepEqual(started.slice(0,2),ready);
   assert.ok(started.every(event=>event.completedAt!==null));
  });
  await t.test('two owners read only their exact current activation and never authorize execution',async()=>{
   for(const [owner,account] of [[ownerA,'activation-account-a'],[ownerB,'activation-account-b']]){
    const result=await ownerSelfActivationOutcome(owner!,sha,db);
    assert.equal(result.outcome,'RECORDED');
    if(result.outcome!=='RECORDED')assert.fail('current receipt must be recorded');
    assert.equal(result.accountId,account);assert.equal(result.activationId,account+'-receipt');
    assert.equal(result.eligibilityCurrent,true);assert.equal(result.tradingAuthorized,false);
    assert.equal(result.workerStarted,false);assert.equal(result.ordersSubmitted,false);
   }
   const foreign=await ownerSelfActivationOutcome(foreignOwner,sha,db);
   assert.equal(foreign.outcome,'UNKNOWN');assert.equal('reason' in foreign?foreign.reason:undefined,'activation_receipt_missing');
   const wrongSha=await ownerSelfActivationOutcome(ownerA,otherSha,db);
   assert.equal(wrongSha.outcome,'UNKNOWN');assert.equal('reason' in wrongSha?wrongSha.reason:undefined,'activation_receipt_missing');
  });
  await t.test('a durable approval and a later owner review keep separate immutable qualification bindings',async()=>{
   await setReviewQualification(reviewQualificationA);
   await setReceipt({qualificationId:reviewQualificationA});
   const expected=async()=>{
    const result=await ownerSelfActivationOutcome(ownerA,sha,db);assert.equal(result.outcome,'RECORDED');
    if(result.outcome!=='RECORDED')assert.fail('both valid immutable qualification bindings must read back');
    assert.equal(result.reviewId,reviewA);assert.equal(result.reviewQualificationId,reviewQualificationA);
    assert.equal(result.approvalQualificationId,qualificationA);assert.equal(result.eligibilityCurrent,true);
    assert.equal(result.leaseReleased,true);assert.equal(result.tradingAuthorized,false);
   };
   try{
    const approvalBefore=(await db.query('SELECT * FROM private.strata_owner_sha_approvals WHERE approval_id=$1',[approvalA])).rows;
    const qualificationsBefore=(await db.query('SELECT * FROM private.strata_protective_release_qualification ORDER BY qualification_id')).rows;
    // The previous query imposed Qapproval=Qreview. This exact extra predicate
    // reproduces its false negative even though both stored proofs are valid.
    const oldBindingQuery=OWNER_SELF_ACTIVATION_OUTCOME_SQL.replace('ORDER BY o.observed_at DESC LIMIT 2',
     "AND oa.qualification_id::text=o.payload->>'qualificationId' ORDER BY o.observed_at DESC LIMIT 2");
    assert.notEqual(oldBindingQuery,OWNER_SELF_ACTIVATION_OUTCOME_SQL);
    assert.equal((await db.query(oldBindingQuery,[ownerA,sha])).rows.length,0);
    await expected(); // Historical receipt: no approvalQualificationId field.
    assert.deepEqual((await db.query('SELECT * FROM private.strata_owner_sha_approvals WHERE approval_id=$1',[approvalA])).rows,approvalBefore);
    assert.deepEqual((await db.query('SELECT * FROM private.strata_protective_release_qualification ORDER BY qualification_id')).rows,qualificationsBefore);
    await setReceipt({approvalQualificationId:qualificationA});
    await expected(); // New receipt explicitly identifies each proof.
    for(const incorrect of [reviewQualificationA,qualificationB,null]){
     await setReceipt({approvalQualificationId:incorrect});
     const result=await ownerSelfActivationOutcome(ownerA,sha,db);assert.equal(result.outcome,'UNKNOWN');
     assert.equal('reason' in result?result.reason:undefined,'activation_proof_unverified','an explicit wrong binding must never use legacy fallback');
    }
   }finally{
    await setReviewQualification(qualificationA);
    await setReceipt({qualificationId:qualificationA},['approvalQualificationId']);
   }
  });
  await t.test('legacy dual bindings require both proof scopes, historical validity, and current owner review',async()=>{
   await setReviewQualification(reviewQualificationA);
   await setReceipt({qualificationId:reviewQualificationA});
   // Deliberately corrupt one fixture field at a time. Production rows are
   // immutable; these mutations prove readback also fails closed if the stored
   // evidence is inconsistent rather than merely trusting its receipt string.
   const cases:Array<[string,string,string,string,string,unknown,unknown]>=[
    ['approval proof owner','private.strata_protective_release_qualification','qualification_id',qualificationA,'owner_user_id',ownerB,ownerA],
    ['approval proof account','private.strata_protective_release_qualification','qualification_id',qualificationA,'execution_account_id','activation-account-b','activation-account-a'],
    ['approval proof SHA','private.strata_protective_release_qualification','qualification_id',qualificationA,'release_commit_sha',otherSha,sha],
    ['approval proof digest','private.strata_protective_release_qualification','qualification_id',qualificationA,'evidence_digest',qualificationDigestB,qualificationDigestA],
    ['approval copied digest','private.strata_owner_sha_approvals','approval_id',approvalA,'qualification_digest',qualificationDigestB,qualificationDigestA],
    ['approval after expiry','private.strata_owner_sha_approvals','approval_id',approvalA,'confirmed_at',expiresAt,confirmedAt],
    ['approval before proof','private.strata_owner_sha_approvals','approval_id',approvalA,'confirmed_at','2025-12-31T23:59:59.000Z',confirmedAt],
    ['review proof owner','private.strata_protective_release_qualification','qualification_id',reviewQualificationA,'owner_user_id',ownerB,ownerA],
    ['review proof account','private.strata_protective_release_qualification','qualification_id',reviewQualificationA,'execution_account_id','activation-account-b','activation-account-a'],
    ['review proof SHA','private.strata_protective_release_qualification','qualification_id',reviewQualificationA,'release_commit_sha',otherSha,sha],
    ['review before proof','private.strata_protective_release_qualification','qualification_id',reviewQualificationA,'observed_at','2026-01-01T00:03:00.000Z',observedAt],
    ['review at proof expiry','private.strata_protective_release_qualification','qualification_id',reviewQualificationA,'expires_at',reviewedAt,expiresAt],
    ['review owner','private.strata_standing_execution_reviews','release_id',reviewA,'owner_user_id',ownerB,ownerA],
    ['review account','private.strata_standing_execution_reviews','release_id',reviewA,'execution_account_id','activation-account-b','activation-account-a'],
    ['review SHA','private.strata_standing_execution_reviews','release_id',reviewA,'release_commit_sha',otherSha,sha],
    ['review policy','private.strata_standing_execution_reviews','release_id',reviewA,'policy_hash',policyB,policyA],
    ['review qualification','private.strata_standing_execution_reviews','release_id',reviewA,'qualification_id',qualificationB,reviewQualificationA],
    ['review authority','private.strata_standing_execution_reviews','release_id',reviewA,'review_authority','INDEPENDENT_V1','OWNER_SELF_V1'],
    ['review authorizer','private.strata_standing_execution_reviews','release_id',reviewA,'owner_authorizer_id',ownerB,ownerA],
    ['review independent identity','private.strata_standing_execution_reviews','release_id',reviewA,'independent_reviewer_id',ownerB,null],
    ['review confirmation','private.strata_standing_execution_reviews','release_id',reviewA,'confirmation','invalid',ownerConfirmation],
    ['review revoked','private.strata_standing_execution_reviews','release_id',reviewA,'revoked_at','2026-01-01T00:03:00.000Z',null],
    ['review state','private.strata_standing_execution_reviews','release_id',reviewA,'state','invalid','approved'],
    ['review timestamp','private.strata_standing_execution_reviews','release_id',reviewA,'created_at',expiresAt,reviewedAt],
   ];
   try{
    for(const [label,table,key,id,column,invalid,valid] of cases){
     const query='UPDATE '+table+' SET '+column+'=$1 WHERE '+key+'=$2';
     await db.query(query,[invalid,id]);
     try{const result=await ownerSelfActivationOutcome(ownerA,sha,db);assert.equal(result.outcome,'UNKNOWN',label);
      assert.equal('reason' in result?result.reason:undefined,'activation_proof_unverified',label);}
     finally{await db.query(query,[valid,id]);}
    }
    const recovered=await ownerSelfActivationOutcome(ownerA,sha,db);assert.equal(recovered.outcome,'RECORDED');
   }finally{
    await setReviewQualification(qualificationA);
    await setReceipt({qualificationId:qualificationA});
   }
  });
  await t.test('a future Q1 approval is refused even inside its own valid qualification window',async()=>{
   await setReviewQualification(reviewQualificationA);await setReceipt({qualificationId:reviewQualificationA});
   // Keep the separate Q2 owner review valid in the past. Move the entire Q1
   // qualification window, not just confirmed_at, so expiry alone cannot reject
   // this fixture and the confirmed_at<=now() guard is exercised directly.
   await db.exec(`UPDATE private.strata_protective_release_qualification
    SET observed_at=now()+interval '1 day',expires_at=now()+interval '1 day 15 minutes'
    WHERE qualification_id='${qualificationA}'`);
   await db.query("UPDATE private.strata_owner_sha_approvals SET confirmed_at=now()+interval '1 day 1 minute' WHERE approval_id=$1",[approvalA]);
   try{
    const window=(await db.query(`SELECT q.observed_at<=a.confirmed_at AND a.confirmed_at<q.expires_at
     AND a.confirmed_at>clock_timestamp() AS valid_future_window
     FROM private.strata_owner_sha_approvals a JOIN private.strata_protective_release_qualification q
      ON q.qualification_id=a.qualification_id WHERE a.approval_id=$1`,[approvalA])).rows[0]!;
    assert.equal(window.valid_future_window,true);
    const missingGuard=OWNER_SELF_ACTIVATION_OUTCOME_SQL.replace(' AND oa.confirmed_at<=now()','');
    assert.notEqual(missingGuard,OWNER_SELF_ACTIVATION_OUTCOME_SQL);
    for(const explicit of [false,true]){
     if(explicit)await setReceipt({approvalQualificationId:qualificationA});else await setReceipt({},['approvalQualificationId']);
     const oldRows=(await db.query(missingGuard,[ownerA,sha])).rows;
     assert.equal(oldRows.length,1);assert.equal(oldRows[0]!.qualification_bindings_verified,true,
      'the missing present-time guard would have accepted this otherwise valid future Q1 chain');
     const result=await ownerSelfActivationOutcome(ownerA,sha,db);assert.equal(result.outcome,'UNKNOWN');
     assert.equal('reason' in result?result.reason:undefined,'activation_proof_unverified');
    }
   }finally{
    await db.query('UPDATE private.strata_protective_release_qualification SET observed_at=$1,expires_at=$2 WHERE qualification_id=$3',
     [observedAt,expiresAt,qualificationA]);
    await db.query('UPDATE private.strata_owner_sha_approvals SET confirmed_at=$1 WHERE approval_id=$2',[confirmedAt,approvalA]);
    await setReviewQualification(qualificationA);await setReceipt({qualificationId:qualificationA},['approvalQualificationId']);
   }
  });
  await t.test('stored review and activation digests remain mandatory for legacy and explicit split bindings',async()=>{
   await setReviewQualification(reviewQualificationA);await setReceipt({qualificationId:reviewQualificationA});
   const goodReviewDigest=reviewDigest(ownerA,'activation-account-a',policyA,reviewQualificationA,'4'.repeat(64));
   const invalid=async(label:string)=>{
    const result=await ownerSelfActivationOutcome(ownerA,sha,db);assert.equal(result.outcome,'UNKNOWN',label);
    assert.equal('reason' in result?result.reason:undefined,'activation_proof_unverified',label);
    assert.equal('eligibilityCurrent' in result,false,label);
   };
   try{
    for(const explicit of [false,true]){
     if(explicit)await setReceipt({approvalQualificationId:qualificationA});
     else await setReceipt({},['approvalQualificationId']);
     const mutations:Array<[string,string,unknown[],string,unknown[]]>=[
      ['review digest','UPDATE private.strata_standing_execution_reviews SET evidence_digest=$1 WHERE release_id=$2',['0'.repeat(64),reviewA],
       'UPDATE private.strata_standing_execution_reviews SET evidence_digest=$1 WHERE release_id=$2',[goodReviewDigest,reviewA]],
      ['review note','UPDATE private.strata_standing_execution_reviews SET review_note=$1 WHERE release_id=$2',[reviewNote+' Changed.',reviewA],
       'UPDATE private.strata_standing_execution_reviews SET review_note=$1 WHERE release_id=$2',[reviewNote,reviewA]],
      ['review URL','UPDATE private.strata_standing_execution_reviews SET review_url=$1 WHERE release_id=$2',[reviewUrl.replace(sha,otherSha),reviewA],
       'UPDATE private.strata_standing_execution_reviews SET review_url=$1 WHERE release_id=$2',[reviewUrl,reviewA]],
      ['review Q2 digest','UPDATE private.strata_protective_release_qualification SET evidence_digest=$1 WHERE qualification_id=$2',['5'.repeat(64),reviewQualificationA],
       'UPDATE private.strata_protective_release_qualification SET evidence_digest=$1 WHERE qualification_id=$2',['4'.repeat(64),reviewQualificationA]],
     ];
     for(const [label,change,args,restore,restoreArgs] of mutations){
      await db.query(change,args);try{await invalid(label);}finally{await db.query(restore,restoreArgs);}
     }
     const original=(await db.query("SELECT digest FROM public.v13_production_observation WHERE id='activation-account-a-receipt'")).rows[0]!.digest;
     await db.query("UPDATE public.v13_production_observation SET digest=$1 WHERE id='activation-account-a-receipt'",['0'.repeat(64)]);
     try{await invalid('activation receipt digest');}
     finally{await db.query("UPDATE public.v13_production_observation SET digest=$1 WHERE id='activation-account-a-receipt'",[original]);}
     await setReceipt({accountId:'activation-account-b'});
     try{await invalid('receipt account mismatch despite valid payload digest');}
     finally{await setReceipt({accountId:'activation-account-a'});}
    }
    const recovered=await ownerSelfActivationOutcome(ownerA,sha,db);assert.equal(recovered.outcome,'RECORDED');
   }finally{await setReviewQualification(qualificationA);await setReceipt({qualificationId:qualificationA},['approvalQualificationId']);}
  });
  await t.test('the actual native renewal query requires both proofs even with an explicit approval binding',async()=>{
   const source=ownerPolicyApprovalFixture();
   const nextPolicy:Row={...source.row.policy,id:'activation-next-policy-a',execution_account_id:'activation-account-a',
    supersedes_policy_id:'activation-account-a',created_by:ownerA,approved_by:ownerA,champion_selected_by:ownerA};
   nextPolicy.policy_hash=computeV13LiveMoneyPolicyHash(approvedFromRow(nextPolicy)!);
   // Add the real policy mapping fields to this otherwise minimal native
   // fixture so the actual SQL to_jsonb(np) feeds the production validator.
   const present=new Set(['id','execution_account_id','state','policy_hash']);
   for(const [column,value] of Object.entries(nextPolicy)){
    assert.match(column,/^[a-z_]+$/);
    if(present.has(column))continue;
    const sqlType=typeof value==='number'?'integer':typeof value==='boolean'?'boolean':column.endsWith('_at')?'timestamptz':'text';
    await db.exec('ALTER TABLE public.v13_live_money_policy ADD COLUMN IF NOT EXISTS '+column+' '+sqlType);
   }
   await db.query('INSERT INTO public.v13_live_money_policy SELECT * FROM jsonb_populate_record(NULL::public.v13_live_money_policy,$1::jsonb)',[JSON.stringify(nextPolicy)]);
   const renewalAt='2026-01-01T00:03:00.000Z';
   const scope={ownerId:ownerA,accountId:'activation-account-a',releaseSha:sha,policyId:String(nextPolicy.id),
    policyHash:String(nextPolicy.policy_hash),policyVersion:Number(nextPolicy.version)};
   const invalidation={ownerId:ownerA,accountId:scope.accountId,stakeCents:200,policyId:scope.policyId,
    priorApprovalsRevoked:1,reason:'stake_or_risk_envelope_changed_requires_requalification'};
   const amendment={...source.row.payload,ownerId:ownerA,accountId:scope.accountId,
    oldPolicyId:'activation-account-a',newPolicyId:scope.policyId};
   await setReviewQualification(reviewQualificationA);
   await setReceipt({qualificationId:reviewQualificationA,approvalQualificationId:qualificationA});
   await db.query('UPDATE private.strata_owner_sha_approvals SET revoked_at=$1 WHERE approval_id=$2',[renewalAt,approvalA]);
   for(const [id,kind,payload] of [
    ['native-renewal-invalidation','OWNER_STAKE_RELEASE_INVALIDATED',invalidation],
    ['native-renewal-amendment','OWNER_STAKE_POLICY_AMENDMENT',amendment],
   ] as const){
    await db.query('INSERT INTO public.v13_production_observation(id,account_id,kind,payload,digest,observed_at) VALUES($1,$2,$3,$4::jsonb,$5,$6)',
     [id,scope.accountId,kind,JSON.stringify(payload),auditDigest(payload),renewalAt]);
   }
   const actualRow=async()=>{
    const rows=(await db.query(OWNER_POLICY_RELEASE_APPROVALS_SQL,[ownerA,scope.accountId,sha])).rows;
    assert.equal(rows.length,1,'one exact revoked approval and immutable risk-SAVE chain');return rows[0]!;
   };
   try{
    for(const explicit of [true,false]){
     if(explicit)await setReceipt({approvalQualificationId:qualificationA});else await setReceipt({},['approvalQualificationId']);
     const valid=await actualRow();assert.equal(validateRiskSaveInvalidation(valid,scope).approvalId,approvalA);
     const mutations:Array<[string,string,unknown[],string,unknown[]]>=[
      ['approval qualification digest','UPDATE private.strata_owner_sha_approvals SET qualification_digest=$1 WHERE approval_id=$2',['0'.repeat(64),approvalA],
       'UPDATE private.strata_owner_sha_approvals SET qualification_digest=$1 WHERE approval_id=$2',[qualificationDigestA,approvalA]],
      ['review qualification owner','UPDATE private.strata_protective_release_qualification SET owner_user_id=$1 WHERE qualification_id=$2',[ownerB,reviewQualificationA],
       'UPDATE private.strata_protective_release_qualification SET owner_user_id=$1 WHERE qualification_id=$2',[ownerA,reviewQualificationA]],
      ['review evidence digest','UPDATE private.strata_standing_execution_reviews SET evidence_digest=$1 WHERE release_id=$2',['0'.repeat(64),reviewA],
       'UPDATE private.strata_standing_execution_reviews SET evidence_digest=$1 WHERE release_id=$2',[reviewDigest(ownerA,scope.accountId,policyA,reviewQualificationA,'4'.repeat(64)),reviewA]],
     ];
     for(const [label,change,args,restore,restoreArgs] of mutations){
      await db.query(change,args);
      try{const invalid=await actualRow();assert.throws(()=>validateRiskSaveInvalidation(invalid,scope),/authority_unverified/,label);}
      finally{await db.query(restore,restoreArgs);}
     }
    }
   }finally{
    await db.exec("DELETE FROM public.v13_production_observation WHERE id IN ('native-renewal-invalidation','native-renewal-amendment')");
    await db.query('UPDATE private.strata_owner_sha_approvals SET revoked_at=NULL WHERE approval_id=$1',[approvalA]);
    await setReviewQualification(qualificationA);await setReceipt({qualificationId:qualificationA},['approvalQualificationId']);
    await db.query('DELETE FROM public.v13_live_money_policy WHERE id=$1',[nextPolicy.id]);
   }
  });
  await t.test('current policy, approval, qualification and owner bindings remain mandatory',async()=>{
   const mutations:[string,unknown[],string,unknown[]][]=[
    ["UPDATE public.v13_live_money_policy SET policy_hash=$1 WHERE id='activation-account-a'",[policyB],
     "UPDATE public.v13_live_money_policy SET policy_hash=$1 WHERE id='activation-account-a'",[policyA]],
    ["UPDATE public.v13_live_money_policy SET state='REVOKED' WHERE id='activation-account-a'",[],
     "UPDATE public.v13_live_money_policy SET state='APPROVED' WHERE id='activation-account-a'",[]],
    ['UPDATE private.strata_owner_sha_approvals SET revoked_at=now() WHERE approval_id=$1',[approvalA],
     'UPDATE private.strata_owner_sha_approvals SET revoked_at=NULL WHERE approval_id=$1',[approvalA]],
    ['UPDATE private.strata_owner_sha_approvals SET qualification_id=$1 WHERE approval_id=$2',[qualificationB,approvalA],
     'UPDATE private.strata_owner_sha_approvals SET qualification_id=$1 WHERE approval_id=$2',[qualificationA,approvalA]],
    ['UPDATE private.strata_owner_sha_approvals SET owner_user_id=$1 WHERE approval_id=$2',[ownerB,approvalA],
     'UPDATE private.strata_owner_sha_approvals SET owner_user_id=$1 WHERE approval_id=$2',[ownerA,approvalA]],
    ['UPDATE private.strata_owner_sha_approvals SET release_commit_sha=$1 WHERE approval_id=$2',[otherSha,approvalA],
     'UPDATE private.strata_owner_sha_approvals SET release_commit_sha=$1 WHERE approval_id=$2',[sha,approvalA]],
   ];
   for(const [change,args,restore,restoreArgs] of mutations){
    await db.query(change,args);
    try{const result=await ownerSelfActivationOutcome(ownerA,sha,db);assert.equal(result.outcome,'UNKNOWN');
     const reason=change.includes('public.v13_live_money_policy')?'activation_receipt_missing':'activation_proof_unverified';
     assert.equal('reason' in result?result.reason:undefined,reason);}
    finally{await db.query(restore,restoreArgs);}
   }
   await db.query(`INSERT INTO public.v13_production_observation(id,account_id,kind,payload,digest)
    SELECT 'forged-foreign-owner',account_id,kind,jsonb_set(payload,'{ownerId}',to_jsonb($1::text)),digest
    FROM public.v13_production_observation WHERE id='activation-account-b-receipt'`,[ownerA]);
   try{const result=await ownerSelfActivationOutcome(ownerA,sha,db);
    assert.equal(result.outcome,'RECORDED');if(result.outcome==='RECORDED')assert.equal(result.accountId,'activation-account-a');}
   finally{await db.exec("DELETE FROM public.v13_production_observation WHERE id='forged-foreign-owner'");}
  });
  await t.test('recorded activation never overrides account kill or an armed, owned or killed worker',async()=>{
   const mutations:[string,string][]=[
    ["UPDATE public.v13_production_account SET execution_enabled=false WHERE id='activation-account-a'",
     "UPDATE public.v13_production_account SET execution_enabled=true WHERE id='activation-account-a'"],
    ["UPDATE public.v13_production_account SET kill_switch=true WHERE id='activation-account-a'",
     "UPDATE public.v13_production_account SET kill_switch=false WHERE id='activation-account-a'"],
    ["UPDATE private.kalshi_account_worker_lease SET state='owned' WHERE execution_account_id='activation-account-a'",
     "UPDATE private.kalshi_account_worker_lease SET state='released' WHERE execution_account_id='activation-account-a'"],
    ["UPDATE private.kalshi_account_worker_lease SET account_kill=true WHERE execution_account_id='activation-account-a'",
     "UPDATE private.kalshi_account_worker_lease SET account_kill=false WHERE execution_account_id='activation-account-a'"],
    ["UPDATE private.kalshi_account_worker_lease SET arm_requested=true WHERE execution_account_id='activation-account-a'",
     "UPDATE private.kalshi_account_worker_lease SET arm_requested=false WHERE execution_account_id='activation-account-a'"],
   ];
   for(const [change,restore] of mutations){await db.exec(change);
    try{const result=await ownerSelfActivationOutcome(ownerA,sha,db);assert.equal(result.outcome,'RECORDED');
     if(result.outcome==='RECORDED')assert.equal(result.eligibilityCurrent,false);}
    finally{await db.exec(restore);}
   }
  });
  await t.test('multiple current receipts remain ambiguous rather than accepting the latest one',async()=>{
   await db.exec(`INSERT INTO public.v13_production_observation(id,account_id,kind,payload,digest,observed_at)
    SELECT 'duplicate-current-receipt',account_id,kind,payload,digest,now()+interval '1 second'
    FROM public.v13_production_observation WHERE id='activation-account-a-receipt'`);
   try{const result=await ownerSelfActivationOutcome(ownerA,sha,db);assert.equal(result.outcome,'UNKNOWN');
    assert.equal('reason' in result?result.reason:undefined,'activation_receipt_ambiguous');}
   finally{await db.exec("DELETE FROM public.v13_production_observation WHERE id='duplicate-current-receipt'");}
  });
  await t.test('an actual PostgreSQL timeout differs from an absent receipt and never becomes authority',async()=>{
   // This timeout is injected into a read-only local query. It proves the
   // original failure class without waiting minutes or mutating money state.
   await db.exec("SET statement_timeout='20ms'");
   try{
    const delayed={query:async()=>db.query('SELECT pg_sleep(0.2)')};
    const result=await ownerSelfActivationOutcome(ownerA,sha,delayed);
    assert.equal(result.outcome,'UNKNOWN');assert.equal('reason' in result?result.reason:undefined,'activation_readback_query_failed');
    assert.equal('eligibilityCurrent' in result,false);assert.equal('tradingAuthorized' in result,false);
   }finally{await db.exec("SET statement_timeout='10s'");}
   const recovered=await ownerSelfActivationOutcome(ownerA,sha,db);assert.equal(recovered.outcome,'RECORDED');
  });
 }finally{await db.close();}
});
