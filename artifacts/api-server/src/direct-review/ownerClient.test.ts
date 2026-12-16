import test from "node:test";
import assert from "node:assert/strict";
import {once} from "node:events";
import {randomUUID} from "node:crypto";
import type {AddressInfo} from "node:net";
import {createLocalJWKSet,exportJWK,generateKeyPair,SignJWT} from "jose";
import {readFileSync} from "node:fs";
import {owner,admin,service,runtime,setup,bind,account,scope,execution} from "./ownerDatabase.fixture";
import {reviewApp} from "./service";
import {retainedDiagnostic} from "../lib/strata/directRoundingReviewEvidence";

// Playwright is an external test dependency. Always a new temporary profile,
// intercepted Auth traffic, no tracing, storage import, screenshot or HAR.
test("private owner page with a simulated Supabase MFA provider and real SQL gate",async t=>{
  assert.equal(process.env.STRATA_OWNER_CLIENT_TEST,"true");
  assert.equal(process.env.STRATA_OFFLINE_ORDERS_DISABLED,"true");
  assert.equal(retainedDiagnostic.deploymentId,"10000000-0000-4000-8000-000000000001");
  t.after(async()=>{await Promise.all([admin.end(),service.end(),runtime.end()]);});
  await setup(true);await bind();
  const runMode=process.env.STRATA_TEST_CONTROLLED_RUN==="true";
  if(runMode){
    await admin.query(`ALTER TABLE public.v13_production_account ADD COLUMN execution_enabled boolean DEFAULT true,
      ADD COLUMN kill_switch boolean DEFAULT false,ADD COLUMN blocked_reason text,ADD COLUMN policy_id uuid DEFAULT gen_random_uuid(),
      ADD COLUMN fee_artifact_digest text DEFAULT repeat('f',64)`);
    await admin.query(readFileSync("../../supabase/migrations/20261125205247_owner_arm_preparation.sql","utf8").replaceAll("\r\n","\n"));
    await admin.query(readFileSync("../../docs/qualification/direct-review-controlled-run.sql","utf8").replaceAll("\r\n","\n"));
    await admin.query("UPDATE public.v13_production_account SET owner_control_epoch=1");
    await admin.query(`INSERT INTO private.strata_owner_arm_attempt(request_id,owner_user_id,execution_account_id,
      control_epoch,scope_digest,release_commit_sha,state,stage,reason,expires_at)
      VALUES(gen_random_uuid(),$1,$2,1,repeat('d',64),$3,'PREPARING','account','preparing',now()+interval '15 minutes')`,
      [owner,account,scope.binding.issuerRevision]);
    await admin.query(`UPDATE private.strata_owner_arm_attempt SET state='READY',stage='ready',final_policy_hash=repeat('a',64),
      final_fee_digest=repeat('f',64),final_stake_cents=1500,final_key_fingerprint=$1`,[execution]);
  }
  const kp=await generateKeyPair("RS256");
  const keys=createLocalJWKSet({keys:[{...await exportJWK(kp.publicKey),use:"sig",alg:"RS256"}]});
  const sign=(aal:string)=>new SignJWT({role:"authenticated",aal}).setProtectedHeader({alg:"RS256"})
    .setSubject(owner).setAudience("authenticated").setIssuer(scope.binding.authIssuer)
    .setIssuedAt().setExpirationTime("4m").sign(kp.privateKey);
  const low=await sign("aal1"),high=await sign("aal2"),factor=randomUUID(),challenge=randomUUID();
  const app=reviewApp(service,{...scope,runMode},keys,"sb_publishable_disposabletestonly0001");
  const server=app.listen(0,"127.0.0.1");await once(server,"listening");
  const origin="http://127.0.0.1:"+(server.address() as AddressInfo).port;
  const base=origin+"/rounding/direct/owner/";
  t.after(async()=>{server.close();await once(server,"close");});
  const {chromium}=require("playwright");
  const browser=await chromium.launch({headless:true,executablePath:process.env.STRATA_TEST_CHROME,
    args:["--disable-background-networking","--disable-sync","--no-first-run"]});
  t.after(async()=>browser.close());
  const context=await browser.newContext({serviceWorkers:"block"});
  const page=await context.newPage();page.setDefaultTimeout(5000);
  let foreign=0,unverified=0,approvals=0,previews=0,withdrawals=0,login=0,mfa=0,signedOut=0,errors=0;
  page.on("pageerror",()=>errors++);
  page.on("console",(msg:any)=>{if([low,high].some(token=>msg.text().includes(token)))errors++;});
  await context.route("**/*",async(route:any)=>{
    const req=route.request(),url=req.url(),headers=req.headers();
    if(url.startsWith(base)){
      if(req.method()==="POST"){
        if(headers.authorization!=="Bearer "+high||headers.origin!==origin)unverified++;
        if(url===base+"confirm")approvals++;
        if(url===base+"preview")previews++;
        if(url===base+"revoke")withdrawals++;
      }
      return route.continue();
    }
    const auth=scope.binding.authIssuer;
    if(!url.startsWith(auth+"/")){foreign++;return route.abort();}
    const reply=(obj:object,status=200)=>route.fulfill({status,json:obj,headers:{
      "access-control-allow-origin":origin,"access-control-allow-methods":"POST",
      "access-control-allow-headers":"apikey,authorization,content-type"}});
    if(req.method()==="OPTIONS")return reply({});
    if(req.method()!=="POST"||headers.apikey!=="sb_publishable_disposabletestonly0001")return reply({},403);
    if(url===auth+"/token?grant_type=password"){
      login++;return reply({access_token:low,user:{factors:[{id:factor,status:"verified",factor_type:"totp"}]}});
    }
    if(headers.authorization==="Bearer "+low&&url===auth+"/factors/"+factor+"/challenge")return reply({id:challenge});
    if(headers.authorization==="Bearer "+low&&url===auth+"/factors/"+factor+"/verify"){
      const body=req.postDataJSON();
      if(body.challenge_id!==challenge||body.code!=="123456")return reply({},403);
      mfa++;return reply({access_token:high});
    }
    if(url===auth+"/logout?scope=local"&&headers.authorization==="Bearer "+high){signedOut++;return reply({});}
    unverified++;return reply({},403);
  });
  const counts=async()=>Number((await admin.query("SELECT count(*) FROM private.strata_direct_rounding_review_audit")).rows[0].count);
  await t.test("private origin only, failed MFA cannot preview, new AAL2 session stays in memory",async()=>{
    assert.equal((await fetch(base+"preview",{method:"POST",headers:{origin:"https://untrusted.invalid"}})).status,403);
    const response=await page.goto(base);
    assert.match(response.headers()["content-security-policy"],/frame-ancestors 'none'/);
    await page.fill("#email","owner@example.invalid");await page.fill("#password","disposable-test-only");
    await page.click("#signin");await page.fill("#code","000000");await page.click("#verify");
    await page.getByText(/Request refused/).waitFor();
    assert.equal(await page.isVisible("#lookup"),false);assert.equal(previews,0);
    await page.fill("#code","123456");await page.click("#verify");await page.waitForSelector("#lookup");
    assert.equal(login,1);assert.equal(mfa,1);
    assert.equal(await page.evaluate("localStorage.length+sessionStorage.length"),0);
    assert.equal(await page.inputValue("#password"),"");assert.equal(await page.inputValue("#code"),"");
  });
  await t.test("preview is read-only and expiry clears the checkbox without issuing",async()=>{
    // The issuer deliberately binds previews to real two-minute DB bins.
    // Avoid entering the last few milliseconds for the long browser sequence.
    const remainder=Number((await admin.query("SELECT floor(extract(epoch FROM (date_bin(interval '2 minutes',clock_timestamp(),'2000-01-01 00:00:00+00'::timestamptz)+interval '2 minutes'-clock_timestamp()))*1000)::bigint AS remaining")).rows[0].remaining);
    if(remainder<5000)await new Promise(resolve=>setTimeout(resolve,remainder+25));
    await page.fill("#account",account);
    const firstPreview=page.waitForResponse((r:any)=>r.url()===base+"preview"&&r.request().method()==="POST");
    await page.click("#preview");const firstResponse=await firstPreview;
    const firstBody=await firstResponse.json();assert.equal(firstResponse.status(),200);assert.equal(firstBody.ok,true);
    const previewDeadline=firstBody.previewUntilMs;
    await page.waitForSelector("#review");
    assert.equal(await page.isEnabled("#approve"),false);assert.equal(await counts(),0);
    // Exercise the final valid half-second using only this isolated browser's
    // clock. The original SQL deadline and confirmation checks remain untouched.
    // Use the original preview response; no timestamp or SQL proof is rewritten.
    await page.evaluate((deadline:number)=>{
      (globalThis as any).oldNow=Date.now;
      Date.now=()=>deadline-500;
    },previewDeadline);
    await page.waitForTimeout(300);
    assert.equal(await page.isVisible("#review"),true,"valid preview must not disappear before its exact deadline");
    assert.match(await page.textContent("#clock"),/expires in 1 seconds/);
    assert.equal(approvals,0);assert.equal(await counts(),0);
    await page.evaluate("Date.now=globalThis.oldNow;delete globalThis.oldNow");

    await page.check("#ack");
    // Advance only the isolated browser clock. The server still uses the DB clock.
    await page.evaluate((deadline:number)=>{(globalThis as any).oldNow=Date.now;Date.now=()=>deadline;},previewDeadline);
    await page.getByText(/Preview expired/).waitFor();assert.equal(await page.isVisible("#review"),false);
    assert.equal(approvals,0);assert.equal(await counts(),0);
    await page.evaluate("Date.now=globalThis.oldNow;delete globalThis.oldNow");
  });
  await t.test("fresh preview, explicit owner decision, separate withdrawal and local sign-out",async()=>{
    const fresh=async()=>{
      // Wait for a genuinely new server window when near a bucket edge; do
      // not extend a preview, rewrite clocks or retry an approval request.
      const left=Number((await admin.query("SELECT floor(extract(epoch FROM (date_bin(interval '2 minutes',clock_timestamp(),'2000-01-01 00:00:00+00'::timestamptz)+interval '2 minutes'-clock_timestamp()))*1000)::bigint AS remaining")).rows[0].remaining);
      if(left<5000)await new Promise(resolve=>setTimeout(resolve,left+25));
      const response=page.waitForResponse((r:any)=>r.url()===base+"preview"&&r.request().method()==="POST");
      await page.click("#preview");const r=await response,v=await r.json();
      assert.equal(r.status(),200,JSON.stringify({reason:v.reason,recorded:v.reviewRecorded}));
      assert.equal(v.ok,true);await page.waitForSelector("#review");
      assert.equal(await page.isChecked("#ack"),false);await page.check("#ack");
    };
    await fresh();
    assert.equal(await page.isVisible("#minutes"),!runMode);
    if(runMode){
      assert.match(await page.textContent("#evidence"),/epoch 1[\s\S]*until STOP/);
      assert.equal(await page.textContent("#approve"),"Approve Direct rounding for this run");
    }
    await page.click("#approve");await page.getByText(/Owner approval recorded/).waitFor();
    assert.equal(approvals,1);assert.equal(await counts(),1);
    await fresh();
    assert.equal(await page.isVisible("#approve"),!runMode);
    await page.click("#revoke");await page.getByText(/Approval revoked/).waitFor();
    assert.equal(withdrawals,1);assert.equal(await counts(),2);
    await page.click("#logout");await page.waitForSelector("#login");
    assert.equal(signedOut,1);assert.equal(unverified+foreign+errors,0);
  });
});
