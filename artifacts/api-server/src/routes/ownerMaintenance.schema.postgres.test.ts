import {once} from "node:events";
import type {AddressInfo} from "node:net";
import express from "express";
import {generateKeyPair,exportJWK,createLocalJWKSet,SignJWT} from "jose";
import {createStrataAccess,verifySupabaseAccessToken} from "../lib/strata/supabaseAuth";
import {createOwnerMaintenanceRouter} from "./ownerMaintenance";
// Disposable-only compatibility check. No owner records, credentials or approval issuance.
import {readFileSync} from 'node:fs';
import {API_SOURCE_FORMULA_VERSION,API_SOURCE_POLICY_VERSION} from '../lib/strata/apiFeeSourceStage';
import {dedicatedSignerFingerprint} from '../lib/strata/commissioning';
import {createMaintenanceService} from '../lib/strata/ownerMaintenance';
import {generateKeyPairSync,createHash,randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import {Pool} from 'pg';
import {installFullRecoverySchema} from '../lib/strata/ownerUnknownRecoverySchema.fixture';
import {installCombinedPlatformShape} from '../lib/strata/restrictedCombinedRuntime.fixture';
import {loadScope,MaintenanceRefusal} from '../lib/strata/ownerMaintenanceScope';

test('incumbent PG17 schema, real runtime grants, three account drain and unchanged Champion up/down',async t=>{
 const url=process.env.DATABASE_URL!;
 assert.equal(process.env.STRATA_OFFLINE_ORDERS_DISABLED,'true');
 assert.equal(process.env.STRATA_RESTRICTED_RUNTIME_AUTH,'true');
 assert.match(url,/^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/);
 assert.equal(url,process.env.V13_DISPOSABLE_DATABASE_URL);
 const setup=new Pool({connectionString:url,max:1});
 t.after(async()=>{await setup.end();});
 const sql=(name:string)=>readFileSync("../../docs/qualification/"+name+".sql","utf8");
  const admin=await setup.connect();try{await installFullRecoverySchema(admin);}finally{admin.release();}
  await setup.query("CREATE TABLE vault.decrypted_secrets(id uuid PRIMARY KEY REFERENCES vault.secrets(id),decrypted_secret text NOT NULL)");
  await installCombinedPlatformShape(setup);
  {
   // Disposable Supabase-managed objects only. The runtime grants and RLS
   // come unchanged from the real production migration immediately after.
   await setup.query('ALTER TABLE auth.users ADD COLUMN banned_until timestamptz');
   for(const file of ['lib/db/owner-self-release/001_explicit_owner_authority.sql','lib/db/owner-self-release/002_owner_standing_fee_v1.sql',
    'docs/durable-fee/schema.sql','lib/db/owner-self-release/005_durable_fee_release_authorization.sql',
    'lib/db/owner-self-release/006_capital_credit_repair.sql','lib/db/owner-self-release/007_platform_uploaded_fee_schedule.sql',
    'lib/db/owner-self-release/008_terminal_lease_fee_renewal.sql','docs/member-read-budget/schema.sql'])
    await setup.query(readFileSync('../../'+file,'utf8'));
   await setup.query(`CREATE ROLE strata_paper_runtime NOLOGIN NOSUPERUSER NOBYPASSRLS;
    CREATE FUNCTION public.register_kalshi_credential(uuid,uuid,text,text,text) RETURNS uuid LANGUAGE plpgsql AS
    $$ BEGIN RAISE EXCEPTION 'registration_outside_successor_fixture'; END $$;
    CREATE FUNCTION vault.create_secret(text,text,text) RETURNS uuid LANGUAGE plpgsql AS
    $$ BEGIN RAISE EXCEPTION 'credential_creation_outside_successor_fixture'; END $$;`);
   await setup.query(readFileSync('../../supabase/migrations/20261125183143_audit_runtime_least_privilege.sql','utf8'));
  }
  for(const migration of ['20261125205247_owner_arm_preparation','20261126004500_economic_settlement_receipt','20261126113609_economic_exit_obligation_discharge'])
   await setup.query(readFileSync('../../supabase/migrations/'+migration+'.sql','utf8'));

 for(const name of ['009_owner_bot_selection','010_owner_bot_api_rls'])
    await setup.query(readFileSync('../../lib/db/owner-self-release/'+name+'.sql','utf8'));
 await setup.query(readFileSync('../../lib/db/drizzle/0052_owner_hold_to_settlement.sql','utf8'));
 await setup.query(sql("direct-rounding-authority"));
 await setup.query(sql("direct-rounding-review-audit"));
 await setup.query(`CREATE ROLE strata_direct_review_service NOLOGIN NOINHERIT;
   CREATE ROLE strata_direct_review_writer NOLOGIN NOINHERIT;
   CREATE ROLE maintenance_fixture LOGIN INHERIT NOSUPERUSER NOBYPASSRLS NOCREATEROLE;
   GRANT strata_api_runtime TO maintenance_fixture;`);
 await setup.query(sql("direct-rounding-custody"));
 // Use the same disposable issuer role skeleton as directNativeCombined.fixture.
 // No login credentials, actual binding or funding decisions are created.
 const install=sql("direct-review-install");
 await setup.query("GRANT USAGE ON SCHEMA private TO strata_direct_review_writer,strata_direct_review_service; DO $worker$ DECLARE relation text; BEGIN "+
   install.slice(install.indexOf("IF NOT has_schema_privilege('strata_direct_review_writer'"),install.indexOf("COMMENT ON FUNCTION"))+" END $worker$;");
 await setup.query(sql("direct-review-controlled-run"));
 await setup.query(sql("owner-maintenance"));
 const worker=new Pool({connectionString:url.replace('v13_test@','maintenance_fixture@')});
 t.after(async()=>{await worker.end();});
 const {privateKey}=generateKeyPairSync("rsa",{modulusLength:2048,privateKeyEncoding:{type:"pkcs8",format:"pem"},publicKeyEncoding:{type:"spki",format:"pem"}});
 const owners=[randomUUID(),randomUUID(),randomUUID()];
 for(const [i,owner] of owners.entries()){
  const account="fixture-"+i,financial=randomUUID(),provider=randomUUID(),secret=randomUUID(),hash='a'.repeat(64);
  const keyId="disposable-"+i,fingerprint=dedicatedSignerFingerprint(keyId,privateKey);
  await setup.query("INSERT INTO auth.users(id,email,email_confirmed_at) VALUES ($1,$2,now())",[owner,"fixture"+i+"@example.invalid"]);
  await setup.query("INSERT INTO public.financial_accounts(id,user_id,provider) VALUES ($1,$2,'kalshi')",[financial,owner]);
  await setup.query("INSERT INTO vault.secrets(id) VALUES ($1)",[secret]);
  await setup.query("INSERT INTO private.provider_connections(id,financial_account_id,vault_secret_id) VALUES ($1,$2,$3)",[provider,financial,secret]);
  const vault=randomUUID();
  for(const role of ["restricted_execution","provisioning","account_setup_execution","verification"]){
   const dedicated=role==="restricted_execution",slot=dedicated?vault:randomUUID();
   await setup.query("INSERT INTO vault.secrets(id) VALUES ($1)",[slot]);
   if(dedicated)await setup.query("INSERT INTO vault.decrypted_secrets(id,decrypted_secret) VALUES ($1,$2)",
     [slot,JSON.stringify({api_key_id:keyId,private_key:privateKey})]);
   await setup.query(`INSERT INTO private.kalshi_connection_credentials(id,owner_user_id,financial_account_id,
     provider_connection_id,role,vault_secret_id,key_fingerprint,verified_at,verification_reason)
     VALUES(gen_random_uuid(),$1,$2,$3,$4,$5,$6,now(),'credential_verified')`,
     [owner,financial,provider,role,slot,dedicated?fingerprint:createHash("sha256").update(owner+role).digest("hex")]);
  }
  await setup.query(`INSERT INTO public.v13_production_account(id,owner_user_id,kalshi_connection_id,subaccount,
    exchange_index,key_fingerprint,cash_micros,reserved_micros,initial_cash_micros,revision,blocked_reason)
    VALUES($1,$2,$3,1,2,$4,45000000,0,45000000,0,NULL)`,[account,owner,financial,fingerprint]);
  await setup.query(`INSERT INTO public.v13_live_money_policy(id,version,state,execution_account_id,created_by,
   champion_selection_review_id,champion_selection_evidence_hash,champion_selected_by,champion_selected_at,
   capital_limit_cents,max_entry_stake_cents,max_entry_all_in_cents,max_daily_loss_cents,max_total_loss_cents,
   max_quote_age_ms,max_fee_evidence_age_ms,fee_policy_version,fee_source_url,fee_formula_version,
   approved_by,approved_at,policy_hash)
   VALUES($1,1,'APPROVED',$1,$2,'offline-review',$3,$2,now(),4500,1500,1500,500,500,
    5000,15000,$4,$5,$6,$2,now(),$3)`,[account,owner,hash,API_SOURCE_POLICY_VERSION,
    "strata-api-reviewed://kxbtc15m/"+randomUUID(),API_SOURCE_FORMULA_VERSION]);
  await setup.query(`UPDATE public.v13_production_account SET policy_id=$1,commissioning_digest=$2,
   minimum_exit_micros=400000,fee_artifact_digest=$2,reconciled_at=clock_timestamp(),commissioned=true,
   cash_precision_verified=true,kill_switch=true,execution_enabled=false WHERE id=$1`,[account,hash]);
  await setup.query("UPDATE public.v13_production_account SET owner_held_policy=$2 WHERE id=$1",
    [account,{name:'HOLD_TO_SETTLEMENT_V1',ownerId:owner,accountId:account,policyId:account,policyHash:hash}]);
  await setup.query("UPDATE public.v13_production_account SET kill_switch=false,execution_enabled=true WHERE id=$1",[account]);
  await setup.query("INSERT INTO public.strata_configured_stake(id,execution_account_id,configured_stake_cents,revision,updated_at) VALUES ($1,$1,1500,1,now())",[account]);
  await setup.query(`INSERT INTO private.kalshi_account_worker_lease(execution_account_id,owner_user_id,financial_account_id,
    provider_connection_id,vault_secret_id,holder_id,fencing_token,state,credential_fingerprint,arm_requested,account_kill,heartbeat_at,released_at)
    VALUES($1,$2,$3,$4,$5,'offline-worker',7,'released',$6,false,false,now(),now())`,[account,owner,financial,provider,vault,fingerprint]);
 }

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
