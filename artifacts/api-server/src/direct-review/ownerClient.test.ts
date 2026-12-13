import test from "node:test";
import assert from "node:assert/strict";
import {once} from "node:events";
import {randomUUID} from "node:crypto";
import type {AddressInfo} from "node:net";
import {createLocalJWKSet,exportJWK,generateKeyPair,SignJWT} from "jose";
import {owner,admin,service,runtime,setup,bind,account,scope} from "./ownerDatabase.fixture";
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
  const kp=await generateKeyPair("RS256");
  const keys=createLocalJWKSet({keys:[{...await exportJWK(kp.publicKey),use:"sig",alg:"RS256"}]});
  const sign=(aal:string)=>new SignJWT({role:"authenticated",aal}).setProtectedHeader({alg:"RS256"})
    .setSubject(owner).setAudience("authenticated").setIssuer(scope.binding.authIssuer)
    .setIssuedAt().setExpirationTime("4m").sign(kp.privateKey);
  const low=await sign("aal1"),high=await sign("aal2"),factor=randomUUID(),challenge=randomUUID();
  const app=reviewApp(service,scope,keys,"sb_publishable_disposabletestonly0001");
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
    await page.fill("#account",account);await page.click("#preview");await page.waitForSelector("#review");
    assert.equal(await page.isEnabled("#approve"),false);assert.equal(await counts(),0);
    await page.check("#ack");
    // Advance only the isolated browser clock. The server still uses the DB clock.
    await page.evaluate("globalThis.oldNow=Date.now;Date.now=()=>globalThis.oldNow()+121000");
    await page.getByText(/Preview expired/).waitFor();assert.equal(await page.isVisible("#review"),false);
    assert.equal(approvals,0);assert.equal(await counts(),0);
    await page.evaluate("Date.now=globalThis.oldNow;delete globalThis.oldNow");
  });
  await t.test("fresh preview, explicit owner decision, separate withdrawal and local sign-out",async()=>{
    const fresh=async()=>{
      await page.click("#preview");await page.waitForSelector("#review");
      if(Number((await page.textContent("#clock")).match(/\d+/)?.[0])<3){
        await page.getByText(/Preview expired/).waitFor();await page.click("#preview");await page.waitForSelector("#review");
      }
      assert.equal(await page.isChecked("#ack"),false);await page.check("#ack");
    };
    await fresh();await page.click("#approve");await page.getByText(/Owner approval recorded/).waitFor();
    assert.equal(approvals,1);assert.equal(await counts(),1);
    await fresh();await page.click("#revoke");await page.getByText(/Approval revoked/).waitFor();
    assert.equal(withdrawals,1);assert.equal(await counts(),2);
    await page.click("#logout");await page.waitForSelector("#login");
    assert.equal(signedOut,1);assert.equal(unverified+foreign+errors,0);
  });
});
