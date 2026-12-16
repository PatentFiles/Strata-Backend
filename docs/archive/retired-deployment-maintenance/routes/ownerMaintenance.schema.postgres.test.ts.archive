import {maintenanceSchema} from "./maintenanceSchema.fixture";
import {randomUUID} from "node:crypto";
import {once} from "node:events";
import type {AddressInfo} from "node:net";
import express from "express";
import {generateKeyPair,exportJWK,createLocalJWKSet,SignJWT} from "jose";
import {createStrataAccess,verifySupabaseAccessToken} from "../lib/strata/supabaseAuth";
import {createOwnerMaintenanceRouter} from "./ownerMaintenance";
// Disposable-only compatibility check. No owner records, credentials or approval issuance.
import {createMaintenanceService} from '../lib/strata/ownerMaintenance';
import assert from 'node:assert/strict';
import test from 'node:test';
import {loadScope,MaintenanceRefusal} from '../lib/strata/ownerMaintenanceScope';

test('incumbent PG17 schema, real runtime grants, three account drain and unchanged Champion up/down',async t=>{
 const {setup,worker,owners,sql}=await maintenanceSchema(t);
 const windowId=randomUUID(),bridge='1'.repeat(40),target='2'.repeat(40);
 const phase=(next:string)=>setup.query("SELECT private.strata_maintenance_phase_v1($1,$2,$3,$4)",[windowId,next,bridge,target]);
 await phase("PIN");
 // Run the real query against the real column types and ACLs. An empty setup
 // must refuse on cardinality, never on a missing grant or an unknown relation.
 const check=async()=>{
  await assert.rejects(loadScope(worker,randomUUID(),{action:'PIN',build:bridge,target}),
    err=>err instanceof MaintenanceRefusal&&err.message==='maintenance_stopped_flat_scope_required');
  const inventory=await worker.query(sql("owner-maintenance-worker")) as unknown as {rows:unknown[]}[];
  assert.deepEqual(inventory.flatMap(x=>x.rows),[{restricted:true,limited:true,decision_guards:true,control_guards:5}]);
  const client=await worker.connect();
  try{
   await client.query("BEGIN");
   for(const table of ["public.v13_production_account","private.kalshi_account_worker_lease",
    "private.strata_owner_arm_attempt","private.strata_runtime_auth_user_v1","private.kalshi_connection_credentials",
    "public.v13_live_money_policy","public.strata_configured_stake","public.v13_production_intent"]){
    await client.query("SELECT 1 FROM "+table+" WHERE false FOR SHARE");
   }
   assert.deepEqual((await client.query(`SELECT current_user=session_user AND pg_has_role(session_user,'strata_api_runtime','USAGE') AS inherited,
       has_any_column_privilege(session_user,'private.strata_owner_maintenance_v1','INSERT') AS append,
       has_any_column_privilege(session_user,'private.strata_owner_maintenance_v1','UPDATE') AS edit,
       has_function_privilege(session_user,'private.strata_direct_run_gate_v2(uuid,jsonb,uuid,text,text)','EXECUTE') AS issue,
       has_function_privilege(session_user,'private.strata_maintenance_phase_v1(uuid,text,text,text)','EXECUTE') AS window`)).rows,
      [{inherited:true,append:true,edit:false,issue:false,window:false}]);
  }finally{await client.query("ROLLBACK");client.release();}
 };
 await check();
 const user=(owner:string)=>({owner,expires:Date.now()+120000,session:randomUUID(),connected:()=>true});
 let release=false;
 const service=createMaintenanceService({db:worker,scheduled:async()=>false,window:()=>({action:release?"RELEASE":"PIN",build:release?target:bridge,target}),
   reader:{read:async(_c,at)=>({ok:true as const,observedAtMs:at,cashMicros:"45000000",historicalCoverageComplete:true,
    orders:[],fills:[],positions:[],settlements:[]})}});

 // Optional integrated Wallets acceptance. This uses the same native database
 // and service as the installer check. It never stores tokens outside a fresh
 // synthetic in-memory browser context. The caller supplies a loopback-only
 // process fence as well as browser interception.
 const panel=process.env.STRATA_OFFLINE_MAINTENANCE_PANEL;
 let browserDecide:((owner:string,pin:boolean)=>Promise<void>)|undefined;
 if(panel){
  assert.ok(process.env.STRATA_TEST_CHROME);
  const pair=await generateKeyPair("ES256");
  const keys=createLocalJWKSet({keys:[await exportJWK(pair.publicKey)]});
  const supabaseUrl="https://invalid.example";
  const auth=createStrataAccess({verifyToken:token=>verifySupabaseAccessToken(token,{keys,supabaseUrl}),roleOf:async()=>"STANDARD"});
  const app=express();app.use(express.json());
  app.use("/api/strata/me/maintenance",createOwnerMaintenanceRouter(auth.requireUser,service));
  const server=app.listen(0,"127.0.0.1");await once(server,"listening");
  t.after(()=>{server.close();});
  const origin="http://127.0.0.1:"+(server.address() as AddressInfo).port;
  const {chromium}=require('playwright');
  const browser=await chromium.launch({executablePath:process.env.STRATA_TEST_CHROME,headless:true,
   args:['--disable-background-networking','--disable-sync','--disable-component-update','--no-first-run',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1','--proxy-server=http://127.0.0.1:1','--proxy-bypass-list=127.0.0.1']});
  t.after(async()=>{await browser.close();});
  let requests=0,forbidden=0,confirms=0,outcomes=0,pageErrors=0;
  const pageFor=async(owner:string,mfa=true,review=false)=>{
   const token=await new SignJWT({aal:mfa?"aal2":"aal1",session_id:randomUUID(),role:"authenticated"})
    .setProtectedHeader({alg:"ES256"}).setIssuer(supabaseUrl+"/auth/v1").setAudience("authenticated")
    .setSubject(owner).setIssuedAt().setExpirationTime("5m").sign(pair.privateKey);
   const ctx=await browser.newContext({serviceWorkers:"block"});
   await ctx.addInitScript((v:unknown)=>{(globalThis as any).__fixture=v;},{owner,mfa,review,token});
   await ctx.route("**/*",async(route:any)=>{
    const req=route.request(),u=new URL(req.url());
    if(u.origin===origin&&!u.search){
     if(req.method()==="GET"&&u.pathname==="/")return route.fulfill({contentType:"text/html",
      body:'<!DOCTYPE html><html><body><div id="root"></div><script src="/panel.js"></script></body></html>'});
     if(req.method()==="GET"&&u.pathname==="/panel.js")return route.fulfill({contentType:"text/javascript",path:panel});
     if(req.method()==="POST"&&/^\/api\/strata\/me\/maintenance\/(preview|confirm|outcome)$/.test(u.pathname)){
      requests++;
      if(u.pathname.endsWith("/confirm")){
       confirms++;
       if(confirms===1){
        // Commit once, lose the successful response, then resolve by readback.
        const result=await route.fetch({maxRedirects:0});
        assert.equal(result.status(),200);
        return route.abort();
       }
      }
      if(u.pathname.endsWith("/outcome"))outcomes++;
      return route.continue();
     }
    }
    forbidden++;return route.abort();
   });
   const page=await ctx.newPage();
   page.on("pageerror",()=>{pageErrors++;});
   page.setDefaultTimeout(9500);
   await page.goto(origin+"/");
   return {page,ctx};
  };
  for(const [mfa,review] of [[false,false],[true,true]] as const){
    const {page,ctx}=await pageFor(owners[0]!,mfa,review);
    await page.waitForLoadState("networkidle");
    assert.equal(await page.getByText("Account maintenance",{exact:true}).count(),0);await ctx.close();
  }
  assert.equal(requests,0);
  browserDecide=async(owner,pin)=>{
   const {page,ctx}=await pageFor(owner);
   const btn=(name:string)=>page.getByRole("button",{name,exact:true});
   const open=()=>page.getByText("Account maintenance",{exact:true}).click();
   const before=confirms;
   await open();
   await btn(pin?"Review maintenance pin":"Review pin removal").click();
   const decision=pin?"Pin my stopped account for maintenance":"Remove my pin and keep execution disabled";
   await btn(decision).waitFor();assert.equal(confirms,before);
   assert.equal(await page.getByText("Account fixture-"+owners.findIndex(x=>x===owner),{exact:true}).count(),1);
   if(before===0){
    await btn("Cancel preview").click();assert.equal(confirms,0);
    await btn("Review maintenance pin").click();
   }
   await btn(decision).click();
   if(before===0){
    await page.getByText(/Decision unverified/).waitFor();
    await page.reload();await open();
    await btn("Check saved maintenance outcome").click();
   }
   await page.getByText(pin?/Maintenance pin recorded\./:/Maintenance pin removed\./).waitFor();
   assert.equal(confirms,before+1);assert.equal(forbidden,0);assert.equal(pageErrors,0);
   assert.equal(await page.evaluate(()=>Object.keys(localStorage).some(k=>k.startsWith("strata.maintenance."))),false);
   await ctx.close();
   if(!pin&&owner===owners[2]){
    assert.deepEqual([requests,confirms,outcomes,forbidden],[14,6,1,0]);
    t.diagnostic("Wallets Chromium "+browser.version()+" owners=3 previews=7 confirmations=6 lost-response-readbacks=1 forbidden=0");
   }
  };
 }

 for(const owner of owners){
  try{await assert.rejects(setup.query(sql("champion-v2-install")),/drained_baseline_required/);}
  finally{await setup.query("ROLLBACK");}
  if(browserDecide){await browserDecide(owner,!release);continue;}
  const actor=user(owner),p=await service.preview(actor,"PIN");
  assert.equal((await service.confirm(actor,p.challenge,p.confirmation)).tradingAuthorized,false);
 }
 await setup.query(sql("champion-v2-install"));
 await check();
 await setup.query(sql("champion-v2-preconsent-down"));
 await check();
 await phase("RELEASE");release=true;
 for(const owner of owners){
  if(browserDecide){await browserDecide(owner,!release);continue;}
  const actor=user(owner),p=await service.preview(actor,"RELEASE");
  assert.equal((await service.confirm(actor,p.challenge,p.confirmation)).tradingAuthorized,false);
 }
 await phase("CLOSED");
 const states=await setup.query("SELECT COUNT(*)::int n FROM public.v13_production_account a JOIN public.v13_live_money_policy p ON p.id=a.policy_id WHERE a.kill_switch AND NOT a.execution_enabled AND p.max_fee_evidence_age_ms=15000 AND a.owner_held_policy->>'name'='HOLD_TO_SETTLEMENT_V1'");
 assert.equal(states.rows[0].n,3);
 assert.equal((await worker.query("SELECT count(*)::int n FROM private.strata_owner_maintenance_v1")).rows[0].n,6);
});
