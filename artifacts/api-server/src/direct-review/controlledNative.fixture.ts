import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {once} from "node:events";
import {readFileSync,writeSync} from "node:fs";
import {request} from "node:http";
import type {AddressInfo} from "node:net";
import {Pool} from "pg";
import {createLocalJWKSet,exportJWK,generateKeyPair,SignJWT} from "jose";
import {preflight,reviewApp} from "./service";
import type {IssuerScope} from "./config";
import {createDirectRoundingRegistry} from "../lib/strata/directRoundingRegistry";
import {createDirectRoundingRuntime} from "../lib/strata/directRoundingRuntime";
import {createDirectRoundingOwnedAdapters} from "../lib/strata/directRoundingOwnedAdapters";
import {createDirectRoundingTransport} from "../lib/strata/directRoundingTransport";
import {spawnSync} from "node:child_process";
import {claimWorkerLease} from "../lib/strata/personalExecutionSupervisor";
import {RELEASE_LEASE_SQL} from "../lib/strata/accountScopedExecution";
import type {OwnerArmFence} from "../lib/strata/ownerArmContext";
import {beginOwnerArm,finishOwnerArm,beginPreparedStart,finishPreparedStart,armTransaction} from "../lib/strata/ownerArmStore";
import {cancelOwnerArmInTransaction,withOwnerArmFence} from "../lib/strata/ownerArmContext";
import {readDirectRun,requiresDirectRun} from "../lib/strata/directControlledRun";
import {CLASS_IOC_V2} from "../lib/v13ClassIocTerms";
import {controlledRunRules,retainedDiagnostic,sha256} from "../lib/strata/directRoundingReviewEvidence";

// The child receives only the disposable URL and synthetic receipt commitments.
// Never pass an account secret, credential, key, token or parent environment.
export async function loseAfterFencedClaim(){
  const url=process.env.V13_DISPOSABLE_DATABASE_URL!;
  assert.equal(process.env.NODE_ENV,"test");assert.equal(process.env.STRATA_OFFLINE_ORDERS_DISABLED,"true");
  assert.equal(process.env.STRATA_TEST_CONTROLLED_RUN,"true");
  assert.equal(process.env.STRATA_DISPOSABLE_CLAIM_LOSS,"true");
  assert.equal(retainedDiagnostic.deploymentId,"10000000-0000-4000-8000-000000000001");
  assert.ok(url===process.env.DATABASE_URL&&/^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/.test(url));
  const sha=process.env.STRATA_COMBINED_FIXTURE_SHA!;
  Object.assign(process.env,{NODE_ENV:"production",RAILWAY_GIT_COMMIT_SHA:sha,
    STRATA_DIRECT_PRECISION_ENABLED:"true",STRATA_DIRECT_PRECISION_RELEASE_SHA:sha,STRATA_DIRECT_OWNER_RUN_SHA:sha,
    STRATA_NATIVE_ZERO_RECROSS_ENABLED:"true",STRATA_NATIVE_ZERO_RECROSS_SHA:sha,
    STRATA_LIVE_BRTI_ENABLED:"true",STRATA_LIVE_BRTI_SHA:sha,
    STRATA_CF_BRTI_SHADOW_ENABLED:"true",STRATA_CF_BRTI_5HZ_SHADOW_ENABLED:"true"});
  const dsn=new URL(url);dsn.username="strata_native_registration_fixture";
  const db=new Pool({connectionString:dsn.href,max:2});
  const {rows}=await db.query(`SELECT owner_user_id AS "ownerId",execution_account_id AS "accountId",
    request_id AS "requestId",control_epoch::text AS epoch,release_commit_sha AS sha,
    state AS phase FROM private.strata_owner_arm_attempt WHERE state='STARTING'`);
  assert.equal(rows.length,1);assert.equal(rows[0].sha,sha);
  await claimOnly(db,rows[0]);
  // This fixed non-secret witness is emitted only after the real disposable
  // claim transaction has returned. It distinguishes abrupt loss from an
  // assertion failure on Windows, which reports self-SIGKILL as exit code 1.
  writeSync(1,"STRATA_DISPOSABLE_CLAIM_COMMITTED_BEFORE_KILL\n");
  process.kill(process.pid,"SIGKILL");
}

async function claimOnly(worker:Pool,fence:OwnerArmFence){
  const {rows:[lease]}=await worker.query(`SELECT financial_account_id AS "financialAccountId",
    provider_connection_id AS "providerConnectionId",vault_secret_id AS "vaultSecretId",
    credential_fingerprint AS fingerprint FROM private.kalshi_account_worker_lease WHERE execution_account_id=$1`,
    [fence.accountId]);
  const claimed=await withOwnerArmFence(fence,()=>claimWorkerLease(worker,{...lease,
    ownerUserId:fence.ownerId,executionAccountId:fence.accountId,holderId:"offline-"+randomUUID(),
    now:new Date().toISOString(),staleBefore:new Date(Date.now()-30000).toISOString()}));
  assert.ok(claimed.ok,"disposable fenced claim refused");
}
let prepared:{owner:string;requestId:string}|undefined;
export async function withControlledStart<T extends {ok:boolean}>(worker:Pool,start:()=>Promise<T>){
  const current=prepared;assert.ok(current);prepared=undefined;
  const {startPreparedOwner}=await import("../lib/strata/ownerArmPreparation");
  const {OWNER_START_CONFIRM}=await import("../lib/strata/ownerArmScope");
  let actual:T|undefined,calls=0;
  // Only the route's cash adapter and response view are synthetic. Its actual
  // coordinator reaches the real scheduler and restricted worker transaction.
  const port={
    reconcileCash:async(owner:string,body:unknown)=>{
      assert.equal(owner,current.owner);assert.deepEqual(body,{confirmation:"RECORD_OWNED_SUBACCOUNT_CASH"});
      return {ok:true,reason:"disposable_only",transferAttempted:false};
    },
    control:async(owner:string,action:string)=>{
      assert.equal(owner,current.owner);assert.equal(action,"START");assert.equal(++calls,1);
      return actual=await start();
    }
  } as unknown as Parameters<typeof startPreparedOwner>[2];
  const body={requestId:current.requestId,confirmation:OWNER_START_CONFIRM};
  const result=await startPreparedOwner(current.owner,body,port,worker);
  assert.ok(result.ok,result.reason);assert.ok(actual);
  assert.equal((await startPreparedOwner(current.owner,body,port,worker)).ok,false);
  assert.equal(calls,1);return actual;
}

export async function installControlledRun(setup:Pool,worker:Pool,owner:string,account:string,legacy:IssuerScope){
  const url=process.env.V13_DISPOSABLE_DATABASE_URL!;
  assert.ok(url===process.env.DATABASE_URL&&/^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/.test(url));
  assert.equal(process.env.STRATA_OFFLINE_ORDERS_DISABLED,"true");
  assert.equal(process.env.STRATA_TEST_CONTROLLED_RUN,"true");
  assert.equal(retainedDiagnostic.deploymentId,"10000000-0000-4000-8000-000000000001");
  const sha=legacy.binding.issuerRevision,scope={ownerId:owner,accountId:account,releaseSha:sha};
  assert.equal(sha,process.env.STRATA_COMBINED_FIXTURE_SHA);
  assert.equal(await requiresDirectRun(worker,scope),false);
  const original=await createDirectRoundingRegistry(worker,owner)(account);
  if(process.env.STRATA_FIXTURE_POLICY_SUCCESSOR==="true"){
    assert.equal(process.env.STRATA_FIXTURE_FEE_WINDOW,"5000");
    assert.equal(original,null);
    assert.deepEqual((await setup.query(`SELECT state,review_provenance FROM private.strata_direct_rounding_authority
      WHERE account_id=$1 ORDER BY scope_generation`,[account])).rows,[
       {state:"REVOKED",review_provenance:"OWNER_APPROVED"},{state:"REVOKED",review_provenance:"OWNER_REVOKED"}]);
  }else assert.ok(original&&original.authorityExpiresAtMs!==null&&original.scopeGeneration===1);
  assert.equal(await createDirectRoundingRegistry(worker,owner,()=>Date.now()+7200001)(account),null);
  await setup.query(readFileSync("../../docs/qualification/direct-review-controlled-run.sql","utf8").replaceAll("\r\n","\n"));
}
export async function qualifyOwnerRun(setup:Pool,worker:Pool,owner:string,account:string,legacy:IssuerScope,installed=false){
  if(!installed)await installControlledRun(setup,worker,owner,account,legacy);
  const url=process.env.V13_DISPOSABLE_DATABASE_URL!;
  const sha=legacy.binding.issuerRevision,scope={ownerId:owner,accountId:account,releaseSha:sha};
  const inventory=await worker.connect();
  try{
    await inventory.query("BEGIN READ ONLY");
    const checks=await inventory.query(readFileSync("../../docs/qualification/direct-run-worker-preflight.sql","utf8"));
    assert.deepEqual(checks.rows,[{worker_isolated:true,issuer_scoped:true,binding_guarded:true}]);
  }finally{await inventory.query("ROLLBACK");inventory.release();}
  process.env.STRATA_DIRECT_OWNER_RUN_SHA=sha;
  assert.equal(await requiresDirectRun(worker,scope),true);
  assert.equal(await createDirectRoundingRegistry(worker,owner)(account),null);
  assert.deepEqual((await worker.query(`SELECT has_function_privilege(session_user,
    'private.strata_direct_run_gate_v2(uuid,jsonb,uuid,text,text)','EXECUTE') AS issue,
    has_any_column_privilege(session_user,'private.strata_direct_rounding_authority','INSERT,UPDATE') AS edit,
    has_function_privilege('strata_direct_review_service',
    'private.strata_direct_review_gate_v1(uuid,jsonb,uuid,text,text)','EXECUTE') AS downgrade`)).rows,[{issue:false,edit:false,downgrade:false}]);
  const dsn=new URL(url);dsn.username="strata_direct_review_service";
  const db=new Pool({connectionString:dsn.href,max:2});
  const issuer={...legacy,runMode:true};
  const kp=await generateKeyPair("RS256");
  const keys=createLocalJWKSet({keys:[{...await exportJWK(kp.publicKey),use:"sig",alg:"RS256"}]});
  const sign=(subject:string,aal:string)=>new SignJWT({aal,role:"authenticated"}).setProtectedHeader({alg:"RS256"})
    .setSubject(subject).setIssuer(issuer.binding.authIssuer).setAudience("authenticated")
    .setIssuedAt().setExpirationTime("120s").sign(kp.privateKey);
  const token=await sign(owner,"aal2");
  const server=reviewApp(db,issuer,keys).listen(0,"127.0.0.1");await once(server,"listening");
  const post=(action:string,body:object,auth=token)=>new Promise<Record<string,any>>((resolve,reject)=>{
    const req=request({host:"127.0.0.1",port:(server.address() as AddressInfo).port,method:"POST",
      path:"/rounding/direct/owner/"+action,headers:{authorization:"Bearer "+auth,"content-type":"application/json"}},
    res=>{let bytes="";res.on("data",s=>bytes+=s);res.on("end",()=>resolve(JSON.parse(bytes)));});
    req.on("error",reject);req.end(JSON.stringify(body));
  });
  const fresh=async()=>{
    let v=await post("preview",{accountId:account});assert.ok(v.ok,v.reason);
    if(v.previewUntilMs<Date.now()+3000){
      await new Promise(r=>setTimeout(r,3100));v=await post("preview",{accountId:account});
    }
    assert.ok(v.ok&&v.reviewRecorded===false&&v.controlledRun.releaseSha===sha);
    assert.equal(v.controlledRun.rules,controlledRunRules);
    return {accountId:account,previewDigest:v.previewDigest,confirmation:v.confirmation??v.revocation,
      diagnosticDigest:v.diagnosticDigest,documentationPolicyDigest:v.documentationPolicyDigest};
  };
  const prepare=async()=>{
    const {rows:[terms]}=await worker.query(`SELECT a.owner_control_epoch::text AS epoch,
      a.fee_artifact_digest AS "feeDigest",a.key_fingerprint AS fingerprint,p.policy_hash AS "policyHash",
      st.configured_stake_cents::int AS "stakeCents" FROM public.v13_production_account a
      JOIN public.v13_live_money_policy p ON p.id=a.policy_id JOIN public.strata_configured_stake st
      ON st.execution_account_id=a.id WHERE a.id=$1`,[account]);
    assert.equal(terms.stakeCents,1500);
    const requestId=randomUUID();
    const fence=await beginOwnerArm({owner,account,requestId,scopeDigest:sha256(requestId),sha,
      expectedEpoch:terms.epoch},worker);
    assert.ok(fence);await withOwnerArmFence(fence,()=>finishOwnerArm(fence,terms,worker));
    return requestId;
  };
  const stop=()=>armTransaction(worker,async c=>{
    await cancelOwnerArmInTransaction(c,owner);
    await c.query(RELEASE_LEASE_SQL,[account,owner,new Date().toISOString()]);
  });
  const record=async(requestId:string,generation:number)=>{
    const packet=await fresh();
    const ack=await post("confirm",packet);
    assert.ok(ack.ok,ack.reason);assert.equal(ack.generation,generation);assert.equal(ack.requestId,requestId);
    assert.equal(ack.provenance,"OWNER_APPROVED");assert.equal(ack.tradingAuthorized,false);
    assert.equal(ack.expiresAtMs,undefined);
    assert.equal((await post("confirm",packet)).reviewRecorded,false);
    await assert.rejects(prepare(),/direct_owner_run_stop_required/);
  };
  const approve=async(requestId:string,generation:number)=>{
    await record(requestId,generation);
    const fence=await beginPreparedStart(owner,requestId,sha,worker);
    assert.equal(await readDirectRun(worker,scope),null);
    assert.ok(await readDirectRun(worker,scope,true));
    return fence;
  };
  const start=async(requestId:string,generation:number)=>{
    const fence=await approve(requestId,generation);
    await claimOnly(worker,fence);
    assert.equal(await readDirectRun(worker,scope),null,"missing STARTED response fails closed");
    await withOwnerArmFence(fence,()=>finishPreparedStart(fence,worker));
    const grant=await readDirectRun(worker,scope);
    assert.ok(grant&&grant.authorityExpiresAtMs===null&&grant.runId===requestId);
    return grant;
  };
  // Hold the actual account lock and prove the competing transaction is
  // queued in PostgreSQL before allowing the mock dispatch to linearize.
  const compete=async<T>(other:()=>Promise<T>)=>{
    const c=await worker.connect();let pending:Promise<T>|undefined;
    try{
      await c.query("BEGIN");
      const {rows:[lock]}=await c.query("SELECT pg_backend_pid() AS pid FROM public.v13_production_account WHERE id=$1 FOR UPDATE",[account]);
      assert.ok(await readDirectRun(c,scope));
      pending=other();
      let waited=false;
      for(let i=0;i<60&&!waited;i++){
        const r=await setup.query("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))) AS blocked",[lock.pid]);
        waited=r.rows[0].blocked;if(!waited)await new Promise(r=>setTimeout(r,5));
      }
      assert.ok(waited,"STOP/revoke must wait for the dispatch account lock");
      assert.ok(await readDirectRun(c,scope));
    }finally{await c.query("ROLLBACK");c.release();}
    return await pending!;
  };
  try{
    assert.equal((await preflight(db,legacy)).ok,false);
    const check=await preflight(db,issuer);assert.ok(check.ok,check.reason);
    const a=await prepare();
    await assert.rejects(beginPreparedStart(owner,a,sha,worker),/direct_owner_approval_required_for_this_run/);
    assert.equal((await post("preview",{accountId:account},await sign(owner,"aal1"))).ok,false);
    assert.equal((await post("preview",{accountId:account},await sign(randomUUID(),"aal2"))).ok,false);
    const stale=await fresh();
    assert.equal((await post("confirm",{...stale,expiresAtMs:Date.now()+60000})).ok,false);
    assert.equal((await post("confirm",{...stale,previewDigest:sha256("fake")})).ok,false);
    await stop();
    assert.equal((await post("confirm",stale)).ok,false);
    const orphan=await approve(await prepare(),2);
    // An audit without the matching transactional worker claim is insufficient.
    await assert.rejects(withOwnerArmFence(orphan,()=>finishPreparedStart(orphan,worker)),/claim_unverified/);
    const child=spawnSync(process.execPath,[__filename],{timeout:12000,encoding:"utf8",env:{
      NODE_ENV:"test",NODE_PATH:process.env.NODE_PATH,NODE_OPTIONS:process.env.NODE_OPTIONS,
      DATABASE_URL:url,V13_DISPOSABLE_DATABASE_URL:url,STRATA_COMBINED_FIXTURE_SHA:sha,
      STRATA_OFFLINE_NATIVE_ZERO:process.env.STRATA_OFFLINE_NATIVE_ZERO,STRATA_OFFLINE_ORDERS_DISABLED:"true",
      STRATA_TEST_CONTROLLED_RUN:"true",STRATA_RESTRICTED_RUNTIME_AUTH:"true",
      ...(process.env.STRATA_DIRECT_CHAMPION_IOC_V2_SHA===sha?
        {STRATA_DIRECT_CHAMPION_IOC_V2_SHA:sha,STRATA_DIRECT_FIRST_READ_BATCH_SHA:sha}:{}),
      STRATA_DISPOSABLE_CLAIM_LOSS:"true",STRATA_DISPOSABLE_RECEIPT:JSON.stringify(retainedDiagnostic),
      LIVE_EXECUTION_ENABLED:"false",V13_PRODUCTION_EXECUTION_ENABLED:"false",FORWARD_TEST_PRODUCTION_WORKER_ENABLED:"false"
    }});
    assert.equal(child.error,undefined,"isolated child must not time out or fail to spawn");
    assert.equal(child.stdout.split(/\r?\n/).filter(line=>line==="STRATA_DISPOSABLE_CLAIM_COMMITTED_BEFORE_KILL").length,1);
    if(process.platform==="win32"){
      assert.equal(child.status,1,"Windows self-SIGKILL must terminate abruptly");
      assert.equal(child.signal,null);
    }else{
      assert.equal(child.signal,"SIGKILL","claim was not durably committed in the isolated child");
      assert.equal(child.status,null);
    }
    // Independently verify the committed PostgreSQL claim below on every OS.
    assert.deepEqual((await worker.query(`SELECT w.state AS lease,w.arm_requested,r.state,
      (SELECT count(*)::int FROM private.strata_direct_rounding_authority g WHERE g.account_id=w.execution_account_id) AS decisions,
      (SELECT count(*)::int FROM public.v13_production_observation WHERE id='direct-run-claim:'||r.request_id::text) AS claims
      FROM private.kalshi_account_worker_lease w JOIN private.strata_owner_arm_attempt r
      ON r.execution_account_id=w.execution_account_id WHERE r.request_id=$1`,[orphan.requestId])).rows,
      [{lease:"owned",arm_requested:true,state:"STARTING",decisions:2,claims:1}]);
    assert.equal(await readDirectRun(worker,scope),null);
    await assert.rejects(beginPreparedStart(owner,orphan.requestId,sha,worker),/not_current/);
    await assert.rejects(prepare(),/already_preparing/);
    await stop();
    await assert.rejects(withOwnerArmFence(orphan,()=>finishPreparedStart(orphan,worker)),/interrupted/);
    const first=await start(await prepare(),3);
    await assert.rejects(prepare(),/direct_owner_run_stop_required/);
    const probe=await setup.connect();
    try{
      await probe.query("BEGIN");
      await probe.query("UPDATE private.kalshi_account_worker_lease SET heartbeat_at=clock_timestamp()-interval '16 seconds' WHERE execution_account_id=$1",[account]);
      assert.equal(await readDirectRun(probe,scope),null);
    }finally{await probe.query("ROLLBACK");probe.release();}
    const nowAtStart=Date.now();let time=nowAtStart;
    const make=()=>{
      const deps=createDirectRoundingOwnedAdapters(worker,owner);
      return createDirectRoundingRuntime(account,first.executionCredentialFingerprint,{...deps,now:()=>time,
        productionSignedGet:createDirectRoundingTransport({now:()=>time}),
        readCurrentAuthority:createDirectRoundingRegistry(worker,owner,()=>time)});
    };
    const cache=make(),wire={};assert.ok(await cache.refresh());await cache.read(wire);cache.assertWire(wire);
    time+=8*3600000;assert.throws(()=>cache.assertWire(wire));
    await assert.rejects(cache.read({}));assert.equal(await cache.refresh(),true);
    const renewed=await cache.read({});assert.deepEqual(renewed.currentScope,first);
    assert.equal(renewed.evidence.observedAtMs,time);assert.equal(renewed.evidence.expiresAtMs,time+15000);
    // Actual lease version and local cache are replaceable, owner run is not.
    await setup.query(`UPDATE private.kalshi_account_worker_lease SET fencing_token=fencing_token+1,
      heartbeat_at=clock_timestamp() WHERE execution_account_id=$1`,[account]);
    const restarted=make();await assert.rejects(restarted.read({}));
    assert.ok(await restarted.refresh());assert.deepEqual((await restarted.read({})).currentScope,first);
    time+=15000;await assert.rejects(restarted.read({}));
    assert.equal(await readDirectRun(worker,{...scope,releaseSha:"0".repeat(40)}),null);
    assert.equal(await readDirectRun(worker,{...scope,ownerId:randomUUID()}),null);
    assert.equal(await readDirectRun({query:(q,v)=>worker.query(q,v.map((s,i)=>i===3?sha256("new routing rules"):s))},scope),null);
    for(const role of ["verification","restricted_execution"]){
      const c=await setup.connect();
      try{
        await c.query("BEGIN");
        await c.query(`UPDATE private.kalshi_connection_credentials SET key_fingerprint=$1
          WHERE role=$2 AND owner_user_id=$3`,[sha256("rotated"),role,owner]);
        assert.equal(await readDirectRun(c,scope),null);
      }finally{await c.query("ROLLBACK");c.release();}
    }
    if(process.env.STRATA_DIRECT_CHAMPION_IOC_V2_SHA===sha){
      const hasNew=(await worker.query(`SELECT p.entry_limit_source<>'SIGNAL_REFERENCE_OFFER' AS amended
        FROM public.v13_production_account a JOIN public.v13_live_money_policy p ON p.id=a.policy_id
        WHERE a.id=$1 AND a.owner_user_id=$2`,[account,owner])).rows[0]?.amended;
      assert.equal(typeof hasNew,"boolean");
      delete process.env.STRATA_DIRECT_CHAMPION_IOC_V2_SHA;
      try{assert.equal(!!await readDirectRun(worker,scope),!hasNew);}
      finally{process.env.STRATA_DIRECT_CHAMPION_IOC_V2_SHA=sha;}
      assert.ok(await readDirectRun(worker,scope));
      console.log("CLASS_PIN_ISOLATION_VERIFIED");
    }
    process.env.STRATA_LIVE_BRTI_SHA="0".repeat(40);
    assert.equal(await readDirectRun(worker,scope),null);
    process.env.STRATA_LIVE_BRTI_SHA=sha;
    delete process.env.STRATA_DIRECT_OWNER_RUN_SHA;
    assert.equal(await requiresDirectRun(worker,scope),true);
    assert.equal(await createDirectRoundingRegistry(worker,owner)(account),null);
    process.env.STRATA_DIRECT_OWNER_RUN_SHA=sha;
    const revocation=await fresh();
    const revoked=await compete(()=>post("revoke",revocation));
    assert.ok(revoked.ok&&revoked.generation===4&&revoked.provenance==="OWNER_REVOKED");
    assert.equal(await readDirectRun(worker,scope),null);
    assert.equal((await post("revoke",revocation)).ok,false);
    time+=1000;assert.equal(await restarted.refresh(),false);
    await stop();
    const after=await start(await prepare(),5);
    await compete(stop);assert.equal(await readDirectRun(worker,scope),null);
    const next=await prepare();
    const savedClass=(await worker.query(`SELECT p.entry_limit_source FROM public.v13_production_account a
      JOIN public.v13_live_money_policy p ON p.id=a.policy_id WHERE a.id=$1`,[account])).rows[0]?.entry_limit_source===CLASS_IOC_V2;
    if(savedClass){
      // An explicit new START can reuse unchanged saved monetary terms. It
      // must not manufacture another issuer decision, claim a worker, or send.
      const decisions=async()=>(await worker.query(`SELECT to_jsonb(g) AS record
        FROM private.strata_direct_rounding_authority g WHERE account_id=$1 ORDER BY scope_generation`,[account])).rows;
      const before=await decisions();
      const selected=await beginPreparedStart(owner,next,sha,worker);
      assert.equal(selected.requestId,next);assert.notEqual(selected.epoch,after.controlEpoch);
      const continuing=await readDirectRun(worker,scope,true);
      assert.ok(continuing&&continuing.authorityExpiresAtMs===null&&continuing.runId===next&&continuing.scopeGeneration===after.scopeGeneration);
      assert.equal(continuing.ownerDecisionDigest,after.ownerDecisionDigest);
      assert.equal(await readDirectRun(worker,scope),null,'new START without its owned lease is not trading permission');
      assert.deepEqual(await decisions(),before,'saved consent remains byte-for-byte unchanged');
      await stop();
      console.log('SAVED_CLASS_EXPLICIT_RESTART_WITHOUT_REAPPROVAL_VERIFIED');
    }else{
      // Historical non-class single-run approval still cannot be borrowed.
      await assert.rejects(beginPreparedStart(owner,next,sha,worker),/direct_owner_approval_required_for_this_run/);
    }
    const competing=await prepare();
    await assert.rejects(beginPreparedStart(owner,next,sha,worker),/not_current/);
    await record(competing,6);
    prepared={owner,requestId:competing};
    assert.equal(await readDirectRun(worker,scope,true),null,"READY never selects");
    assert.notEqual(competing,after.runId);
    assert.ok(await requiresDirectRun(worker,scope));
    console.log("CONTROLLED_RUN_CHECKS_PASS",{elapsedWorkerHours:8,leaseRotation:true,coldRestart:true,claimProcessKilled:true,ambiguousRetryDenied:true,
      signedRenewal:true,stopFence:true,revocationFence:true,changedScopeRejected:true,legacyDowngradeRejected:true});
    return async()=>{
      const active=await readDirectRun(worker,scope);
      assert.ok(active&&active.authorityExpiresAtMs===null&&active.runId===competing);
      assert.notEqual(active.controlEpoch,after.controlEpoch);assert.equal(active.scopeGeneration,6);
      await assert.rejects(prepare(),/direct_owner_run_stop_required/);
      const history=await setup.query(`SELECT a.scope_generation::int AS n,a.review_provenance AS origin,
        b.review_bytes::jsonb->>'kind' AS kind,a.state,a.run_binding IS NOT NULL AS controlled
        FROM private.strata_direct_rounding_authority a JOIN private.strata_direct_rounding_review_audit b
        USING(account_id,scope_generation,review_record_digest) WHERE a.account_id=$1 ORDER BY a.scope_generation`,[account]);
      assert.deepEqual(history.rows.map(r=>[r.n,r.origin,r.kind,r.state,r.controlled]),[
        [1,"OWNER_APPROVED","DIRECT_ACCOUNT_OWNER_DECISION_V1","REVOKED",false],
        [2,"OWNER_APPROVED","DIRECT_OWNER_RUN_DECISION_V2","REVOKED",true],
        [3,"OWNER_APPROVED","DIRECT_OWNER_RUN_DECISION_V2","REVOKED",true],
        [4,"OWNER_REVOKED","DIRECT_OWNER_RUN_DECISION_V2","REVOKED",true],
        [5,"OWNER_APPROVED","DIRECT_OWNER_RUN_DECISION_V2","REVOKED",true],
        [6,"OWNER_APPROVED","DIRECT_OWNER_RUN_DECISION_V2","APPROVED",true]]);
    };
  }finally{server.close();await once(server,"close");await db.end();}
}
