import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {randomUUID} from "node:crypto";
import {Pool} from "pg";
import {once} from "node:events";
import {request} from "node:http";
import type {AddressInfo} from "node:net";
import {createLocalJWKSet,generateKeyPair,exportJWK,SignJWT} from "jose";
import type {IssuerScope} from "../../direct-review/config";
import {preflight,reviewApp} from "../../direct-review/service";
import {checkIssuerRoles} from "../../direct-review/preflight";
import {checkPriceIssuer} from "../../direct-review/pricePreflight";
import {readDirectRun} from "./directControlledRun";
import {controlledRunRules,policyDigest,retainedDiagnostic} from "./directRoundingReviewEvidence";
import {CLASS_IOC_V2} from "../v13ClassIocTerms";

const key="sb_publishable_disposabletestonly0001";
const sql=(name:string)=>readFileSync("../../docs/qualification/champion-v2-"+name+".sql","utf8");
const retired="SIGNAL_REFERENCE_OFFER";
const consent="ACCEPT_CHAMPION_MAX_FEE_EVIDENCE_15000_TO_5000_MS_V1";
const windowCase=process.env.STRATA_FIXTURE_FEE_WINDOW;
const endpoint="/rounding/direct/owner/";
const path=endpoint+"policy/";

async function browserDecision(origin:string,auth:string,low:string,high:string,account:string,sha:string,durable:boolean,previous:number){
  assert.ok(process.env.STRATA_TEST_CHROME);
  const {chromium}=require("playwright"),factor=randomUUID(),challenge=randomUUID();
  const browser=await chromium.launch({headless:true,executablePath:process.env.STRATA_TEST_CHROME,
    args:["--disable-background-networking","--disable-sync","--no-first-run","--disable-quic",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1","--proxy-server=http://127.0.0.1:1","--proxy-bypass-list=127.0.0.1"]});
  try{
    const ctx=await browser.newContext({serviceWorkers:"block"}),page=await ctx.newPage();
    page.setDefaultTimeout(5000);
    let invalid=0,logins=0,verified=0;
    const received:string[]=[];
    page.on("pageerror",()=>invalid++);
    page.on("console",(m:any)=>{if([high,low].some(t=>m.text().includes(t)))invalid++;});
    await ctx.route("**/*",async(r:any)=>{
      const req=r.request(),url=req.url(),h=req.headers();
      if(url===origin+endpoint||url===origin+endpoint+"client.js")return r.continue();
      if((url===origin+path+"preview"||url===origin+path+"confirm")&&req.method()==="POST"
          &&h.authorization==="Bearer "+high&&h.origin===origin){received.push(url.slice((origin+path).length));return r.continue();}
      const reply=(body:object)=>r.fulfill({status:200,json:body,headers:{"access-control-allow-origin":origin,
        "access-control-allow-methods":"POST","access-control-allow-headers":"apikey,authorization,content-type"}});
      if(url.startsWith(auth+"/")&&req.method()==="OPTIONS")return reply({});
      if(req.method()==="POST"&&h.apikey===key){
        if(url===auth+"/token?grant_type=password"){logins++;return reply({access_token:low,
          user:{factors:[{id:factor,status:"verified",factor_type:"totp"}]}});}
        if(url===auth+"/factors/"+factor+"/challenge"&&h.authorization==="Bearer "+low)return reply({id:challenge});
        if(url===auth+"/factors/"+factor+"/verify"&&h.authorization==="Bearer "+low&&
          req.postDataJSON().challenge_id===challenge&&req.postDataJSON().code==="123456"){verified++;return reply({access_token:high});}
      }
      invalid++;return r.abort();
    });
    await page.goto(origin+endpoint);
    await page.fill("#email","owner@example.invalid");await page.fill("#password","disposable-only");
    await page.click("#signin");await page.fill("#code","123456");await page.click("#verify");
    await page.fill("#account",account);await page.getByText("Preview Champion pricing",{exact:true}).click();
    await page.waitForSelector("#review");
    const text=await page.textContent("#evidence");
    for(const phrase of [account,sha,"50¢ SCOUT may pay 52¢","53¢","$15","$45",durable?"durable":"reviewed","Hold to settlement"])
      assert.ok(text.includes(phrase),"class_missing_term");
    if(durable){
      assert.ok(text.includes("The historical document may be out of date."));
      assert.ok((await page.textContent("#attest")).includes("bind the same historical fee document"));
    }
    assert.deepEqual(received,["preview"]);assert.ok(await page.isDisabled("#approve"));
    await page.check("#ack");
    if(previous===15000){
      assert.ok(text.includes("Current fee evidence limit 15,000 ms. Proposed limit 5,000 ms."));
      assert.ok(await page.isVisible("#feeAck"));assert.ok(!await page.isChecked("#feeAck"));
      assert.ok(await page.isDisabled("#approve"));
      await page.check("#feeAck");await page.uncheck("#feeAck");
      assert.ok(await page.isDisabled("#approve"));assert.deepEqual(received,["preview"]);
      await page.check("#feeAck");
    }else{
      assert.ok(text.includes("Fee evidence up to "+previous+" ms"));
      assert.equal(await page.isVisible("#feeAck"),false);
    }
    await page.getByText("Approve Champion pricing",{exact:true}).click();
    await page.getByText(/Champion pricing approved/).waitFor();
    assert.deepEqual(received,["preview","confirm"]);assert.deepEqual([logins,verified,invalid],[1,1,0]);
    assert.equal(await page.evaluate(()=>localStorage.length+sessionStorage.length),0);
    console.log("CLASS_BROWSER_AAL2_EXPLICIT_VERIFIED");
  }finally{await browser.close();}
}

export async function exercisePolicyAmendment(db:Pool,worker:Pool,owner:string,account:string,legacy:IssuerScope,durable:boolean,referenceOnly:boolean) {
  const url=process.env.V13_DISPOSABLE_DATABASE_URL!,sha=legacy.binding.issuerRevision;
  assert.ok(url===process.env.DATABASE_URL&&/^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/.test(url));
  assert.equal(process.env.STRATA_OFFLINE_ORDERS_DISABLED,"true");assert.equal(process.env.STRATA_TEST_CONTROLLED_RUN,"true");
  assert.equal(retainedDiagnostic.deploymentId,"10000000-0000-4000-8000-000000000001");
  assert.equal(sha,process.env.STRATA_COMBINED_FIXTURE_SHA);assert.equal(legacy.binding.issuerSourceDigest,process.env.STRATA_FIXTURE_ISSUER_DIGEST);
  assert.equal(process.env.RAILWAY_GIT_COMMIT_SHA,sha);
  const dsn=new URL(url);dsn.username="strata_direct_review_service";
  const scope={...legacy,runMode:true};
  const original=async()=> (await db.query(`SELECT a.policy_id,a.owner_held_policy, p.entry_limit_source, p.policy_hash, p.max_fee_evidence_age_ms AS fee_ms,
    (SELECT prosrc FROM pg_proc WHERE oid='public.strata_check_owner_held_policy()'::regprocedure) AS guard,
    (SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid='public.v13_live_money_policy'::regclass
      AND conname='v13_live_money_policy_entry_mode_check') AS rule
    FROM public.v13_production_account a JOIN public.v13_live_money_policy p ON p.id=a.policy_id
    WHERE a.id=$1 AND a.kill_switch AND NOT a.execution_enabled AND p.state='APPROVED'`,[account])).rows[0];
  const old=await original();assert.equal(old.entry_limit_source,retired);
  const expected=old.fee_ms===15000?5000:old.fee_ms;
  const other=randomUUID(),otherAccount="strata-account-"+randomUUID().replaceAll("-","").slice(0,24);
  if(windowCase){
    const connection=randomUUID();
    await db.query("INSERT INTO auth.users(id,email,email_confirmed_at) VALUES($1,'unrelated@example.invalid',now())",[other]);
    await db.query("INSERT INTO public.financial_accounts(id,user_id,provider) VALUES($1,$2,'kalshi')",[connection,other]);
    await db.query(`INSERT INTO public.v13_production_account
      (id,owner_user_id,kalshi_connection_id,subaccount,exchange_index,key_fingerprint,cash_micros,reserved_micros,initial_cash_micros,revision)
      VALUES($1,$2,$3,1,2,repeat('4',64),45000000,0,45000000,0)`,[otherAccount,other,connection]);
  }
  const otherSnapshot=async()=> (await db.query("SELECT to_jsonb(a) AS account FROM public.v13_production_account a WHERE id=$1",[otherAccount])).rows;
  const otherBefore=await otherSnapshot();
  const admin=await db.connect();
  try{
    if(windowCase){
      assert.equal(otherBefore.length,1);
      // Seed only the disposable database. The expired READY retains its real
      // history and the migration must reject it even though the worker is idle.
      const unsafe=async(prepare:()=>Promise<void>)=>{
        await admin.query("BEGIN");
        try{
          await prepare();
          await assert.rejects(admin.query(sql("install")),/drained_baseline_required/);
        }finally{await admin.query("ROLLBACK");}
        assert.equal((await admin.query("SELECT to_regclass('private.strata_class_review_v2') IS NULL AS absent")).rows[0].absent,true);
      };
      await unsafe(async()=>{
        await admin.query("UPDATE public.v13_production_account SET execution_enabled=true,kill_switch=false WHERE id=$1",[otherAccount]);
      });
      await unsafe(async()=>{
        const requestId=randomUUID();
        await admin.query("UPDATE public.v13_production_account SET owner_control_epoch=1 WHERE id=$1",[otherAccount]);
        await admin.query(`INSERT INTO private.strata_owner_arm_attempt
          (request_id,owner_user_id,execution_account_id,control_epoch,scope_digest,release_commit_sha,state,stage,reason,created_at,expires_at)
          VALUES($1,$2,$3,1,repeat('6',64),$4,'PREPARING','starting','test_fixture',now()-interval '5 minutes',now()-interval '1 minute')`,
          [requestId,other,otherAccount,sha]);
        await admin.query(`UPDATE private.strata_owner_arm_attempt SET state='READY',final_policy_hash=repeat('8',64),
          final_fee_digest=repeat('7',64),final_key_fingerprint=repeat('4',64),final_stake_cents=1500 WHERE request_id=$1`,[requestId]);
      });
      console.log("FEE_WINDOW_FOREIGN_ENABLED_AND_EXPIRED_READY_DENIED");
    }
    await admin.query("UPDATE public.v13_production_account SET reserved_micros=1 WHERE id=$1",[account]);
    try{await assert.rejects(admin.query(sql("install")),/drained_baseline_required/);}
    finally{
      await admin.query("ROLLBACK");
      await admin.query("UPDATE public.v13_production_account SET reserved_micros=0 WHERE id=$1",[account]);
    }
    await admin.query(sql("install"));
    await admin.query(sql("preconsent-down"));
    assert.deepEqual(await original(),old);
    assert.equal((await admin.query("SELECT to_regrole('strata_champion_policy_writer') IS NULL AS absent")).rows[0].absent,true);
    await admin.query(sql("install"));
  }finally{admin.release(true);}
  const inventory=await worker.connect();
  try{
    const checks=await inventory.query(sql("worker-preflight")) as unknown as {rows:object[]}[];
    assert.deepEqual(checks.flatMap(x=>x.rows),[{worker_cannot_issue:true,receipt_read_only:true,policy_gate_pinned:true}]);
    console.log("FEE_WINDOW_WORKER_INVENTORY_3");
  }finally{inventory.release(true);}
  await assert.rejects(worker.query("SELECT private.strata_champion_policy_gate_v2(NULL,NULL,NULL,NULL,NULL)"),{code:"42501"});
  assert.equal((await worker.query(`SELECT 1 FROM private.strata_class_review_v2`)).rowCount,0);
  const keys=await generateKeyPair("RS256"),foreign=await generateKeyPair("RS256");
  const jwks=createLocalJWKSet({keys:[{...await exportJWK(keys.publicKey),alg:"RS256",use:"sig"}]});
  const jwt=(subject=owner,aal="aal2",signer=keys.privateKey,exp="4m")=>new SignJWT({role:"authenticated",aal})
    .setProtectedHeader({alg:"RS256"}).setSubject(subject).setAudience("authenticated").setIssuer(scope.binding.authIssuer)
    .setIssuedAt().setExpirationTime(exp).sign(signer);
  const high=await jwt(),low=await jwt(owner,"aal1");
  async function launch(){
    const issuer=new Pool({connectionString:dsn.href,max:2});
    try{
      const probe=await issuer.connect();
      try{
        await probe.query("BEGIN READ ONLY");
        assert.ok(await checkPriceIssuer(probe),"class_issuer_inventory");
        assert.ok(await checkIssuerRoles(probe,true),"class_issuer_isolation");
        const input={action:"preview",issued:new Date(Date.now()-121000).toISOString(),nonce:randomUUID(),sha,
          rules:controlledRunRules,documentation:policyDigest};
        const r=await probe.query("SELECT private.strata_champion_policy_gate_v2($1,$2,$3,$4,$5) AS v",
          [scope.custodyId,scope.binding,owner,account,input]);
        assert.equal(r.rows[0].v,null);
      }finally{await probe.query("ROLLBACK");probe.release();}
      await assert.rejects(issuer.query("SELECT * FROM private.strata_class_review_v2"),{code:"42501"});
      assert.ok((await preflight(issuer,scope)).ok,"class_private_preflight");
      const server=reviewApp(issuer,scope,jwks,key).listen(0,"127.0.0.1");
      await once(server,"listening");
      const port=(server.address() as AddressInfo).port,origin="http://127.0.0.1:"+port;
      const post=(name:string,body:object,token=high,expectedOrigin=origin)=>new Promise<any>((resolve,reject)=>{
        const rq=request({host:"127.0.0.1",port,method:"POST",path:path+name,headers:{
          authorization:"Bearer "+token,"content-type":"application/json",origin:expectedOrigin}},
          res=>{let text="";res.setEncoding("utf8");res.on("data",d=>text+=d);res.on("end",()=>{
            const v=text.startsWith("{")?JSON.parse(text):{};
            resolve({...v,code:res.statusCode});
          });});rq.on("error",reject);rq.end(JSON.stringify(body));
      });
      const preview=async()=>{
        const r=await post("preview",{accountId:account});
        assert.equal(r.code,200,"class_preview_refused");assert.equal(r.reviewRecorded,false);
        assert.equal(r.releaseSha,sha);assert.equal(r.feeMode,durable?"durable":"reviewed");
        assert.equal(r.releaseAuthorized,false);assert.equal(r.tradingAuthorized,false);
        return r;
      };
      return {origin,post,preview,close:async()=>{server.close();await once(server,"close");await issuer.end();}};
    }catch(e){await issuer.end();throw e;}
  }
  const payload=(v:any)=>({accountId:account,previewDigest:v.previewDigest,confirmation:v.confirmation??v.revocation,
    ...(v.modelConsent?{modelConsent:v.modelConsent}:{}),...(v.feeConsent?{feeConsent:v.feeConsent}:{})});
  let app=await launch();
  try{
    if(windowCase==="10000"||windowCase==="wrong-hash"){
      assert.equal((await app.post("preview",{accountId:account})).code,403);
      assert.deepEqual(await original(),{...old,guard:(await original()).guard,rule:(await original()).rule});
      assert.equal((await worker.query("SELECT 1 FROM private.strata_class_review_v2")).rowCount,0);
      console.log("FEE_WINDOW_UNSUPPORTED_REJECTED");
      return null;
    }
    const begin=await app.preview();assert.equal(begin.action,"approve");
    assert.equal(begin.previousFeeMs,old.fee_ms);assert.equal(begin.feeMs,expected);
    assert.equal(begin.feeConsent,old.fee_ms===15000?consent:null);
    assert.equal((await app.post("confirm",{...payload(begin),feeConsent:"ACCEPT"})).code,403);
    assert.equal((await app.post("confirm",{...payload(begin),feeMs:15000})).code,403);
    if(durable){
      assert.equal(begin.modelConsent,"BIND_SAME_HISTORICAL_FEE_SOURCE_TO_CHAMPION_POLICY_V1");
      const {modelConsent:_,...missing}=payload(begin);
      assert.equal((await app.post("confirm",missing)).code,403);
      assert.equal((await app.post("confirm",{...missing,modelConsent:"ACCEPT"})).code,403);
    }
    if(old.fee_ms===15000){
      const {feeConsent:_,...generic}=payload(begin);
      assert.equal((await app.post("confirm",generic)).code,403);
    }
    if(windowCase==="revoked"||windowCase==="changed"){
      assert.ok(durable);
      const flag=windowCase==="revoked"?"entry_revoked":"known_publication_change";
      assert.equal((await db.query("UPDATE private.strata_durable_owner_fee_state SET "+flag+"=true")).rowCount,1);
      assert.equal((await app.post("confirm",payload(begin))).code,403);
      assert.equal((await app.post("preview",{accountId:account})).code,403);
      assert.equal((await db.query("SELECT 1 FROM private.strata_durable_owner_fee_model")).rowCount,1);
      assert.equal((await original()).policy_hash,old.policy_hash);
      assert.equal((await worker.query("SELECT 1 FROM private.strata_class_review_v2")).rowCount,0);
      console.log("FEE_WINDOW_INVALIDATED",windowCase);
      return null;
    }
    if(windowCase==="no-consent"){
      const unchanged=await original();
      for(const k of ["policy_id","policy_hash","owner_held_policy","entry_limit_source","fee_ms"])assert.deepEqual(unchanged[k],old[k]);
      assert.equal((await worker.query("SELECT 1 FROM private.strata_class_review_v2")).rowCount,0);
      console.log("FEE_WINDOW_DECLINED_UNCHANGED");
      return null;
    }
    assert.equal(begin.policyHash,old.policy_hash);
    if(referenceOnly){console.log("CLASS_LEGACY_PREVIEW_NO_DECISION");return null;}
    const args={accountId:account};
    for(const tok of [low,await jwt(owner,"aal2",foreign.privateKey),await jwt(owner,"aal2",keys.privateKey,"-60s")])
      assert.equal((await app.post("preview",args,tok)).code,401);
    const wrong=await jwt(other);
    if(windowCase)assert.equal((await app.post("preview",{accountId:otherAccount},wrong)).code,403);
    assert.equal((await app.post("preview",args,wrong)).code,403);
    assert.equal((await app.post("preview",{accountId:"other-account"})).code,403);
    assert.equal((await app.post("preview",args,high,"https://example.invalid")).code,403);
    assert.equal((await app.post("confirm",payload(begin),wrong)).code,403);
    assert.equal((await app.post("confirm",{...payload(begin),owner})).code,403);
    assert.equal((await app.post("confirm",{...payload(begin),confirmation:"APPROVE"})).code,403);
    await app.close();app=await launch();
    assert.equal((await app.post("confirm",payload(begin))).code,403);
    const stale=await app.preview();
    await db.query("UPDATE private.kalshi_connection_credentials SET verified_at=clock_timestamp() WHERE owner_user_id=$1 AND role='verification'",[owner]);
    assert.equal((await app.post("confirm",payload(stale))).code,403);
    const stopped=await app.preview();
    const locker=await db.connect();
    let blocked;
    try{
      await locker.query("BEGIN");
      const locked=await locker.query("UPDATE public.v13_production_account SET owner_control_epoch=owner_control_epoch+1 WHERE id=$1 RETURNING pg_backend_pid() AS pid",[account]);
      blocked=app.post("confirm",payload(stopped));
      let waits=false;
      for(let n=0;n<100&&!waits;n++){
        waits=(await db.query("SELECT 1 FROM pg_stat_activity WHERE usename='strata_direct_review_service' AND $1=ANY(pg_blocking_pids(pid))",[locked.rows[0].pid])).rowCount===1;
        if(!waits)await new Promise(r=>setTimeout(r,8));
      }
      assert.ok(waits,"class_consent_did_not_wait_for_stop");
      await locker.query("COMMIT");
    }finally{locker.release(true);}
    assert.equal((await blocked).code,403);
    console.log("FEE_WINDOW_STOP_SERIALIZED");
    const changed=await app.preview();
    process.env.STRATA_DIRECT_CHAMPION_IOC_V2_SHA="0".repeat(40);
    try{assert.equal((await app.post("confirm",payload(changed))).code,403);}
    finally{process.env.STRATA_DIRECT_CHAMPION_IOC_V2_SHA=sha;}
    const rollback=await app.preview();
    await db.query("ALTER TABLE public.v13_production_account ADD CONSTRAINT fail_late_class_rehearsal CHECK (policy_id NOT LIKE 'class-v2-%')");
    try{assert.equal((await app.post("confirm",payload(rollback))).code,403);}
    finally{await db.query("ALTER TABLE public.v13_production_account DROP CONSTRAINT fail_late_class_rehearsal");}
    assert.equal((await worker.query("SELECT 1 FROM private.strata_class_review_v2")).rowCount,0);
    assert.equal((await original()).policy_hash,old.policy_hash);
    if(durable)assert.deepEqual((await db.query(`SELECT approved_policy_hash,entry_revoked FROM private.strata_durable_owner_fee_model
      JOIN private.strata_durable_owner_fee_state USING(model_id)`)).rows,[{approved_policy_hash:old.policy_hash,entry_revoked:false}]);
    if(process.env.STRATA_TEST_CHROME)await browserDecision(app.origin,scope.binding.authIssuer,low,high,account,sha,durable,old.fee_ms);
    else{
      const v=await app.preview(),second=await app.preview(),invoke=()=>app.post("confirm",payload(v));
      assert.notEqual(v.previewDigest,second.previewDigest);
      const results=await Promise.all([invoke(),app.post("confirm",payload(second))]);
      assert.deepEqual(results.map(x=>x.code).sort(),[200,403],"class_one_confirm");
      assert.equal((await invoke()).code,403);
      assert.equal((await app.post("confirm",payload(second))).code,403);
    }
    await app.close();app=await launch();
    const current=await app.preview();assert.equal(current.action,"revoke");
    assert.equal(current.confirmation,undefined);
    assert.equal((await app.post("confirm",payload(changed))).code,403);
    const check=await db.connect();
    try{await assert.rejects(check.query(sql("preconsent-down")),/preserve_policy_history/);}
    finally{await check.query("ROLLBACK");check.release();}
    const receipts=await db.query(`SELECT c.policy_id,c.policy_hash,c.evidence->>'version' AS version,
      old.max_fee_evidence_age_ms AS predecessor_ms,p.max_fee_evidence_age_ms AS successor_ms,
      c.evidence->'previousFeeMs' AS previous_ms,c.evidence->'feeMs' AS approved_ms,c.evidence->>'feeConsent' AS window_opt_in,
      p.fee_policy_version=old.fee_policy_version AND CASE WHEN old.fee_policy_version='owner_attested_historical_terms_v1' THEN
       p.fee_source_url='strata-durable-owner-fee://'||(c.evidence->>'successorModel')
       AND old.fee_source_url='strata-durable-owner-fee://'||(c.evidence->>'previousModel')
       AND p.fee_source_url<>old.fee_source_url ELSE p.fee_source_url=old.fee_source_url END
        AND p.fee_formula_version=old.fee_formula_version AND p.max_quote_age_ms=old.max_quote_age_ms AS unchanged,
      c.decision=encode(sha256(convert_to(c.evidence::text,'UTF8')),'hex') AS matches
      FROM private.strata_class_review_v2 c
      JOIN public.v13_live_money_policy p ON p.id=c.policy_id AND p.policy_hash=c.policy_hash AND p.state='APPROVED'
      JOIN public.v13_live_money_policy old ON old.id=c.predecessor AND old.state='REVOKED'
        AND old.policy_hash=c.previous_hash AND old.entry_limit_source='SIGNAL_REFERENCE_OFFER'
        AND p.version=old.version+1 AND p.supersedes_policy_id=old.id
      JOIN public.v13_production_account a ON a.policy_id=p.id AND a.kill_switch AND NOT a.execution_enabled
        AND a.owner_held_policy->>'policyHash'=p.policy_hash AND a.owner_held_policy->>'name'='HOLD_TO_SETTLEMENT_V1'
      WHERE c.account_id=$1 AND c.owner_id=$2 AND c.release_sha=$3 AND c.evidence->>'source'=$4`,
      [account,owner,sha,legacy.binding.issuerSourceDigest]);
    assert.equal(receipts.rowCount,1);const row=receipts.rows[0];
    assert.deepEqual([row.predecessor_ms,row.previous_ms,row.successor_ms,row.approved_ms,row.window_opt_in,row.unchanged],
      [old.fee_ms,old.fee_ms,expected,expected,old.fee_ms===15000?consent:null,true]);
    assert.deepEqual(await otherSnapshot(),otherBefore);
    assert.equal(current.feeMs,expected);assert.equal(current.feeConsent,null);
    if(durable){
      assert.equal((await db.query(`SELECT 1 FROM private.strata_class_review_v2 c
        JOIN private.strata_durable_owner_fee_model a ON a.model_id::text=c.evidence->>'previousModel'
        JOIN private.strata_durable_owner_fee_model b ON b.model_id::text=c.evidence->>'successorModel'
        JOIN private.strata_durable_owner_fee_state s ON s.model_id=a.model_id AND s.entry_revoked
        JOIN private.strata_durable_owner_fee_state t ON t.model_id=b.model_id AND NOT t.entry_revoked
        WHERE a.owner_user_id=b.owner_user_id AND b.owner_user_id=c.owner_id
          AND a.execution_account_id=b.execution_account_id AND b.execution_account_id=c.account_id
          AND a.release_commit_sha=b.release_commit_sha AND a.approved_policy_hash=c.previous_hash
          AND b.approved_policy_hash=c.policy_hash AND NOT b.genuine_source_verified
          AND a.historical_baseline_id=b.historical_baseline_id AND a.official_source_digest=b.official_source_digest
          AND c.evidence->>'modelConsent'=$1`,[begin.modelConsent])).rowCount,1);
      assert.equal((await db.query("SELECT 1 FROM private.strata_durable_fee_release_authorization")).rowCount,0);
    }
    console.log("FEE_WINDOW_RECEIPT",old.fee_ms,expected);
    assert.equal(row.version,CLASS_IOC_V2);assert.equal(row.matches,true);assert.equal(row.policy_hash,current.policyHash);
    await assert.rejects(db.query("DELETE FROM private.strata_class_review_v2 WHERE account_id=$1",[account]),/immutable_class_receipt/);
    await assert.rejects(db.query("UPDATE public.v13_production_account SET policy_id=$1 WHERE id=$2",
      [old.policy_id,account]),/owner_held_policy_immutable/);
    await assert.rejects(db.query("UPDATE public.v13_production_account SET owner_held_policy=NULL WHERE id=$1",[account]),/owner_held_policy_immutable/);
    assert.equal((await worker.query("SELECT 1 FROM private.strata_current_class_v2")).rowCount,1);
    console.log("CLASS_HOLD_INSTALL_DOWN_REINSTALL_RESTART_REVOKED_PREDECESSOR_VERIFIED");
    const withdraw=async()=>{
      // During recross, the account is no longer in installer maintenance.
      // Revoking pricing must leave the approved policy and live controls intact.
      // Keep the original, stricter maintenance assertions for every install.
      const readRevocationState=async()=>{
        const snapshot=await db.query(`SELECT a.kill_switch,a.execution_enabled,a.policy_id,
          a.owner_held_policy,a.cash_micros,a.reserved_micros,p.policy_hash,p.entry_limit_source,
          p.max_fee_evidence_age_ms AS fee_ms FROM public.v13_production_account a
          JOIN public.v13_live_money_policy p ON p.id=a.policy_id
          WHERE a.id=$1 AND p.id=$2 AND p.state='APPROVED'`,[account,row.policy_id]);
        assert.equal(snapshot.rowCount,1);
        return snapshot.rows[0];
      };
      const before=await readRevocationState();
      assert.equal(before.entry_limit_source,CLASS_IOC_V2);
      if(windowCase){assert.equal(before.kill_switch,true);assert.equal(before.execution_enabled,false);}
      const restarted=await launch(),s={ownerId:owner,accountId:account,releaseSha:sha};
      try{
        if(windowCase)assert.equal(await readDirectRun(worker,s),null);
        else assert.ok(await readDirectRun(worker,s));
        const v=await restarted.preview();assert.equal(v.action,"revoke");
        assert.equal((await restarted.post("revoke",payload(v),wrong)).code,403);
        // Simulate the account lock already held at dispatch. A revocation
        // cannot leapfrog it or arrive without a fresh worker-side reread.
        const locked=await worker.connect();
        let response:Promise<any>|undefined;
        try{
          await locked.query("BEGIN");
          const pid=(await locked.query("SELECT pg_backend_pid() AS id FROM public.v13_production_account WHERE id=$1 FOR UPDATE",[account])).rows[0].id;
          response=restarted.post("revoke",payload(v));
          let waiting=false;
          for(let i=0;i<120&&!waiting;i++){
            waiting=(await db.query("SELECT 1 FROM pg_stat_activity WHERE usename='strata_direct_review_service' AND $1=ANY(pg_blocking_pids(pid))",[pid])).rowCount===1;
            if(!waiting)await new Promise(r=>setTimeout(r,10));
          }
          assert.ok(waiting,"class_revoke_not_serialized");
          if(windowCase)assert.equal((await locked.query("SELECT 1 FROM private.strata_current_class_v2")).rowCount,1);
          else assert.ok(await readDirectRun(locked,s));
        }finally{await locked.query("ROLLBACK");locked.release();}
        const confirmed=await response;
        assert.equal(confirmed.code,200);assert.equal(confirmed.tradingAuthorized,false);
        assert.equal((await restarted.post("revoke",payload(v))).code,403);
        assert.equal(await readDirectRun(worker,s),null);
        assert.equal((await restarted.preview()).action,"revoked");
        assert.equal((await worker.query("SELECT 1 FROM private.strata_class_revocation_v2")).rowCount,1);
        assert.equal((await worker.query("SELECT 1 FROM private.strata_current_class_v2")).rowCount,0);
        assert.deepEqual(await otherSnapshot(),otherBefore);
        const after=await readRevocationState();
        assert.deepEqual(after,before);
        assert.equal(after.fee_ms,expected);assert.equal(after.policy_hash,row.policy_hash);
        assert.equal(after.owner_held_policy.name,"HOLD_TO_SETTLEMENT_V1");
        console.log("CLASS_REVOCATION_DENIES_WORKER_VERIFIED");
      }finally{await restarted.close();}
    };
    return {id:row.policy_id as string,hash:row.policy_hash as string,withdraw};
  }finally{await app.close();}
}
