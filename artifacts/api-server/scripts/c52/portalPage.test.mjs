// Exercise the real browser entry, including the shared stake panel. Only the
// encrypted channel and Supabase are doubled. No provider, socket or account.
import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {readFileSync} from "node:fs";
import vm from "node:vm";
import {build} from "esbuild";
import {portalEntry,portalPage} from "./portalPage.ts";
import {heldOwnerClient,heldOwnerMarkup} from "../../src/direct-review/heldOwnerPanel.ts";

const source=readFileSync(new URL("./portalClient.ts",import.meta.url),"utf8");
const html=portalPage(heldOwnerMarkup);
const compiled=await build({
  stdin:{contents:portalEntry(source,heldOwnerClient),loader:"ts",resolveDir:import.meta.dirname},
  write:false,bundle:true,platform:"browser",format:"iife",
  plugins:[{name:"test-channel",setup(b){
    b.onResolve({filter:/^\.\/portalTransport$/},()=>({path:"channel",namespace:"stub"}));
    b.onLoad({filter:/.*/,namespace:"stub"},()=>({contents:"export const ownerChannel=globalThis.testChannel;"}));
  }}]
});
const script=compiled.outputFiles[0].text;
const origin="https://wqsmfbzfbiilhtzpqbrb.supabase.co/auth/v1";
const revision="a".repeat(40),digest="b".repeat(64);
const presetId="strata-cash-all-in-no-loss-v1";
const confirmation="APPROVE_CHAMPION_CEILING_V2_WITH_HOLD";
const modelConsent="BIND_SAME_HISTORICAL_FEE_SOURCE_TO_CHAMPION_POLICY_V1";
const stakeConsent="APPROVE_HELD_CHAMPION_CASH_ALL_IN_V1";
const directConsent="I_APPROVE_DIRECT_FOR_THIS_ARM_UNTIL_STOP_V2";
const inactive={ok:true,releaseAuthorized:false,tradingAuthorized:false};
const held={...inactive,executionAuthority:"NONE",recorded:false};
const identity={ownerUserId:randomUUID(),executionAccountId:"strata-account-"+"1".repeat(24)};
const factor=randomUUID(),challenge=randomUUID(),requestId=randomUUID();
const plain=value=>JSON.parse(JSON.stringify(value));

async function portal(fault={}){
  const elements={},listeners={},timers=new Set(),calls=[],auth=[];
  let now=Date.now(),amount,closed=false;
  for(const match of html.matchAll(/<[^>]+\bid="(\w+)"[^>]*>/g)){
    const id=match[1];
    assert.equal(elements[id],undefined);
    elements[id]={hidden:/\bhidden\b/.test(match[0]),disabled:/\bdisabled\b/.test(match[0]),
      value:"",textContent:"",checked:false,focus(){},toggleAttribute(){},
      replaceChildren(...options){this.value=options[0]?.value??"";},
      addEventListener(evt,fn){this["capture"+evt]=fn;}};
  }
  const c=elements;
  const row={...identity,configuredStakeCents:1500,riskCapitalCents:4500,stakeRevision:5};
  const request=async(path,token,raw)=>{
    assert.equal(token,"verified");
    const body=plain(raw);
    calls.push(path);
    const ok=data=>({status:200,data});
    if(path==="held-stake/current"){
      if(fault.readFailure)throw Error("transport unavailable");
      assert.deepEqual(body,{});
      return ok({...held,...row,...(calls.at(-2)==="held-stake/confirm"?fault.readback:{})});
    }
    if(path==="held-stake/preview"){
      amount=body.configuredStakeCents;
      assert.deepEqual(body,{configuredStakeCents:amount,revision:row.stakeRevision,
        policyConfirmation:"I_APPROVE_MY_OWN_STAKE_RISK_POLICY_REVISION",
        presetSelection:{presetId,presetRevision:1,capitalBudgetCents:amount}});
      return ok({...held,...identity,confirmation,modelConsent,stakeConsent,amount,
        previous:row.configuredStakeCents,revision:row.stakeRevision,previewDigest:digest,expires:now+60000,
        presetId,presetRevision:1,capitalCents:amount,allInCents:amount,allocationPercent:100,includesFees:true,
        maxOpenPositions:1,lossHistoryCutoff:false,scoutCents:52,confirmCents:53,hold:"HOLD_TO_SETTLEMENT_V1",
        marketFeeCheckRequired:true,historicalSourceAuthenticityVerified:false,publicationKnownCurrent:false,
        feeSource:"c326a69f596a11e8f8be2620402d39a8d4823920c21cc97c93a114d862699601",
        feeFormula:"standard-quadratic-0.07-v1",feeMode:"OWNER_ATTESTED_HISTORICAL_BASELINE",
        publicationMonitor:"unchanged",...fault.terms});
    }
    if(path==="held-stake/confirm"){
      assert.deepEqual(body,{previewDigest:digest,confirmation,modelConsent,stakeConsent});
      if(fault.refuse)return {status:403,data:{...held,ok:false,reason:"held_owner_action_refused"}};
      Object.assign(row,{configuredStakeCents:amount,riskCapitalCents:amount,stakeRevision:row.stakeRevision+1});
      if(fault.lost)throw Error("lost");
      return ok({...held,recorded:true,view:{...row,riskPresetId:presetId,riskPresetRevision:1,
        executionAccountExists:true,policyApproved:true,policyVersion:3,
        approvedMaxEntryAllInCents:amount,approvedMaxEntryStakeCents:amount}});
    }
    const accountId=row.executionAccountId;
    if(path==="preview"){
      assert.deepEqual(body,{accountId});
      if(fault.noRun)return {status:403,data:{...inactive,ok:false,reviewRecorded:false}};
      return ok({...inactive,accountId,owner:row.ownerUserId,subaccount:1,exchangeIndex:2,previousGeneration:4,
        reason:"owner_decision_required",reviewRecorded:false,previewUntilMs:now+40000,evidenceValidUntilMs:now+90000,
        previewDigest:digest,documentationPolicyDigest:digest,diagnosticDigest:digest,
        documentation:{directBalanceMicros:100,tradeFee:"ceil_to_one_microdollar",futureRebateCredited:false},
        controlledRun:{releaseSha:revision,requestId,epoch:"5",rules:digest,stakeCents:row.configuredStakeCents,...fault.run},
        result:"NUMBERED_SUBACCOUNT_AND_BOTH_SIGNERS_MATCH",confirmation:directConsent,canApprove:true});
    }
    assert.equal(path,"confirm");
    assert.deepEqual(body,{accountId,confirmation:directConsent,previewDigest:digest,
      diagnosticDigest:digest,documentationPolicyDigest:digest});
    return ok({...inactive,accountId,requestId,generation:5,reviewRecorded:true,reviewDigest:digest,
      reason:"owner_approval_recorded",provenance:"OWNER_APPROVED",...fault.result});
  };
  const context={
    testChannel:async()=>({auth:fault.origin??origin,key:"sb_publishable_"+"x".repeat(21),request,revision}),
    document:{getElementById:id=>elements[id]??null},Option:class{constructor(_,value){this.value=value;}},
    Date:{now:()=>now},AbortSignal,location:{replace(){closed=true;},reload(){closed=true;}},
    addEventListener:(event,fn)=>(listeners[event]??=[]).push(fn),
    setInterval:fn=>{timers.add(fn);return fn;},clearInterval:fn=>timers.delete(fn),
    fetch:async(url,opts)=>{
      assert.equal(opts.method,"POST");assert.equal(opts.credentials,"omit");assert.equal(opts.redirect,"error");
      assert.ok(url.startsWith(origin+"/"));
      const path=url.slice(origin.length);auth.push(path);
      const body=JSON.parse(opts.body);
      const success=value=>({ok:true,status:200,json:async()=>value});
      if(path==="/token?grant_type=password"){
        assert.deepEqual(body,{email:"owner@example.invalid",password:"synthetic"});
        assert.equal(opts.headers.Authorization,undefined);
        return success({access_token:"first",user:{id:identity.ownerUserId,
          factors:[{factor_type:"totp",id:factor,status:"verified"}]}});
      }
      if(path==="/logout?scope=local")return {ok:true,status:204};
      assert.equal(opts.headers.Authorization,"Bearer first");
      if(path==="/factors/"+factor+"/challenge")return success({id:challenge});
      assert.equal(path,"/factors/"+factor+"/verify");
      assert.deepEqual(body,{challenge_id:challenge,code:"123456"});
      return success({access_token:fault.sameToken?"first":"verified",user:{id:identity.ownerUserId}});
    }
  };
  context.window=context;
  vm.runInNewContext(script,context);
  await new Promise(resolve=>setImmediate(resolve));
  const submit=id=>c[id].onsubmit({preventDefault(){}});
  const click=id=>{c[id].captureclick?.();return c[id].onclick();};
  const toggleRun=open=>{c.runPanel.open=open;c.runPanel.ontoggle();};
  let read;
  c.heldLoad.click=()=>{read=click("heldLoad");};
  const signin=async()=>{
    c.email.value="owner@example.invalid";c.password.value="synthetic";await submit("login");
    assert.equal(c.password.value,"");assert.equal(c.mfa.hidden,false);assert.equal(c.lookup.hidden,true);
    await click("heldLoad");assert.deepEqual(calls,[]);
    c.code.value="123456";await submit("mfa");await read;assert.equal(c.code.value,"");
  };
  const edit=value=>{c.heldAmount.value=value;c.heldAmount.oninput();};
  const check=id=>{c[id].checked=true;c[id].onchange();};
  const offer=async(value="20")=>{if(c.heldEditor.hidden)await click("heldLoad");edit(value);await click("heldPreview");};
  return {calls,c,row,auth,click,signin,edit,check,offer,toggleRun,closed:()=>closed,
    hide:()=>listeners.pagehide.forEach(fn=>fn()),expire:()=>{now+=121000;for(const fn of timers)fn();}};
}

test("only the first-party external script loads, missing or duplicate panel insertion fails",()=>{
  assert.equal(html.match(/<script/g)?.length,1);
  assert.match(html,/<script defer src="\/c52\/client.js"><\/script>/);
  assert.doesNotMatch(script,/\beval\(|new Function\(|sessionStorage|localStorage|document\.cookie|console\.|postMessage|innerHTML/);
  assert.throws(()=>portalEntry("",heldOwnerClient));
  assert.throws(()=>portalEntry(source+source,heldOwnerClient));
  assert.throws(()=>portalEntry(source,""));
  assert.throws(()=>portalPage(""));
});
test("fresh login and MFA are required, the session is never imported or reused",async()=>{
  const wrong=await portal({origin:"https://example.invalid/auth/v1"});
  assert.equal(wrong.c.login.hidden,true);assert.deepEqual(wrong.auth,[]);
  const bad=await portal({sameToken:true});await bad.signin();
  assert.equal(bad.c.lookup.hidden,true);await bad.click("heldLoad");assert.deepEqual(bad.calls,[]);
  const p=await portal();await p.signin();
  assert.equal(p.c.lookup.hidden,false);assert.deepEqual(p.calls,["held-stake/current"]);
  assert.equal(p.c.heldEditor.hidden,false);assert.match(p.c.heldSaved.textContent,/\$15\.00/);
  assert.equal(p.c.heldReview.hidden,true);assert.equal(p.c.heldSave.disabled,true);
  await p.click("logout");assert.equal(p.closed(),true);assert.equal(p.c.lookup.hidden,true);
  assert.equal(p.auth.at(-1),"/logout?scope=local");
});
test("each new amount requires review, explicit confirmation and an independent saved revision readback",async()=>{
  const p=await portal();await p.signin();
  for(const value of ["20","25.00","30.05"]){
    const prev=p.row.stakeRevision;
    await p.offer(value);assert.equal(p.c.heldReview.hidden,false);
    assert.match(p.c.heldTerms.textContent,/100%/);assert.match(p.c.heldTerms.textContent,/Hold through settlement/);
    await p.click("heldSave");assert.equal(p.row.stakeRevision,prev);
    p.check("heldAck");await Promise.all([p.click("heldSave"),p.click("heldSave")]);
    assert.equal(p.row.stakeRevision,prev+1);assert.equal(p.row.configuredStakeCents,Number(value)*100);
    assert.deepEqual(p.calls.slice(-4),["held-stake/current","held-stake/preview","held-stake/confirm","held-stake/current"]);
    assert.match(p.c.heldStatus.textContent,/Saved .* at 100%/);
  }
  assert.equal(p.calls.length,10);
  assert.equal(p.c.heldEditor.hidden,false);
  assert.equal(p.c.heldAmount.value,"");
  assert.equal(p.c.heldAck.checked,false);
  assert.equal(p.c.heldSave.disabled,true);
});
test("edits, page exit, altered terms, expired offers and ambiguous saves fail closed",async()=>{
  for(const fault of [{terms:{allocationPercent:80}},{edit:true},{expired:true},{hide:true}]){
    const p=await portal(fault);await p.signin();await p.offer();p.check("heldAck");
    if(fault.edit)p.edit("23");
    if(fault.expired)p.expire();
    if(fault.hide)p.hide();
    await p.click("heldSave");assert.equal(p.calls.length,2);
  }
  for(const fault of [{lost:true},{readback:{stakeRevision:5}},{readback:{configuredStakeCents:1500}}]){
    const p=await portal(fault);await p.signin();await p.offer();p.check("heldAck");await p.click("heldSave");
    assert.match(p.c.heldStatus.textContent,/unknown/);
    await p.click("heldLoad");await p.click("heldSave");await p.click("preview");
    assert.equal(p.calls.filter(s=>s==="held-stake/confirm").length,1);
    assert.equal(p.c.heldEditor.hidden,true);assert.ok(!p.calls.includes("preview"));
  }
  const refused=await portal({refuse:true});await refused.signin();await refused.offer();
  refused.check("heldAck");await refused.click("heldSave");
  assert.deepEqual(refused.calls,["held-stake/current","held-stake/preview","held-stake/confirm","held-stake/current"]);
  assert.equal(refused.c.heldEditor.hidden,false);assert.equal(refused.c.heldAmount.value,"20");
  assert.equal(refused.c.heldAck.checked,false);assert.equal(refused.c.heldSave.disabled,true);
  assert.match(refused.c.heldStatus.textContent,/still \$15\.00/);
  assert.equal(refused.c.heldPreview.disabled,false);assert.equal(refused.c.runPanel.hidden,true);
  await refused.click("heldSave");assert.equal(refused.calls.length,4);
  const changed=await portal({refuse:true,readback:{stakeRevision:6}});
  await changed.signin();await changed.offer();changed.check("heldAck");await changed.click("heldSave");
  assert.equal(changed.c.heldEditor.hidden,true);assert.doesNotMatch(changed.c.heldStatus.textContent,/still \$15/);
});
test("a stopped owner sees only the stake editor and a missing run leaves the saved settings intact",async()=>{
  const p=await portal({noRun:true});await p.signin();
  assert.match(html,/<details class="card" id="runPanel" hidden>\s*<summary>Only after ARM/);
  assert.equal(p.c.runPanel.hidden,false);assert.ok(!p.c.runPanel.open);
  await p.click("preview");assert.deepEqual(p.calls,["held-stake/current"]);
  p.toggleRun(true);await p.click("preview");
  assert.equal(p.c.heldEditor.hidden,false);assert.match(p.c.heldSaved.textContent,/\$15\.00/);
  assert.match(p.c.runStatus.textContent,/could not verify a READY run/);
  assert.equal(p.c.review.hidden,true);assert.equal(p.c.approve.disabled,true);
  p.edit("20");assert.equal(p.c.runPanel.hidden,true);assert.equal(p.c.runPanel.open,false);
  await p.click("preview");await p.click("heldPreview");p.check("heldAck");await p.click("preview");
  assert.deepEqual(p.calls,["held-stake/current","preview","held-stake/preview"]);
  assert.equal(p.c.heldAmount.value,"20");assert.equal(p.c.heldReview.hidden,false);
  assert.equal(p.c.heldSave.disabled,false);assert.equal(p.row.configuredStakeCents,1500);
});
test("an unsuccessful stake preview keeps the draft but never retains a previous offer or acknowledgment",async()=>{
  const fault={};const p=await portal(fault);await p.signin();await p.offer("25");p.check("heldAck");
  fault.terms={allocationPercent:80};await p.click("heldPreview");
  assert.equal(p.c.heldEditor.hidden,false);assert.equal(p.c.heldAmount.value,"25");
  assert.equal(p.c.heldReview.hidden,true);assert.equal(p.c.heldAck.checked,false);
  assert.match(p.c.heldStatus.textContent,/still a draft/);assert.match(p.c.heldSaved.textContent,/\$15\.00/);
  assert.equal(p.c.heldSave.disabled,true);await p.click("heldSave");
  assert.deepEqual(p.calls,["held-stake/current","held-stake/preview","held-stake/preview"]);
  delete fault.terms;await p.click("heldPreview");
  assert.equal(p.c.heldReview.hidden,false);assert.equal(p.c.heldSave.disabled,true);
});
test("a stake edit or closing the run panel invalidates the run review",async()=>{
  for(const change of [p=>p.edit("20"),p=>p.toggleRun(false)]){
    const p=await portal();await p.signin();p.toggleRun(true);await p.click("preview");p.check("ack");
    assert.equal(p.c.approve.disabled,false);change(p);await p.click("approve");
    assert.equal(p.c.review.hidden,true);assert.equal(p.c.approve.disabled,true);
    assert.deepEqual(p.calls,["held-stake/current","preview"]);
  }
});
test("Direct approval is a separate, user-confirmed action bound to the saved amount, ARM and exact release",async()=>{
  const p=await portal();await p.signin();await p.offer();p.check("heldAck");await p.click("heldSave");
  p.toggleRun(true);await p.click("preview");assert.equal(p.c.review.hidden,false);
  assert.match(p.c.evidence.textContent,/\$20\.00/);assert.ok(p.c.evidence.textContent.includes(revision));
  await p.click("approve");assert.equal(p.calls.at(-1),"preview");
  p.check("ack");await Promise.all([p.click("approve"),p.click("approve")]);
  assert.equal(p.calls.filter(s=>s==="confirm").length,1);assert.match(p.c.runStatus.textContent,/approved/);
  for(const fault of [{run:{releaseSha:"1".repeat(40)}},{run:{stakeCents:2000}},{expired:true}]){
    const x=await portal(fault);await x.signin();await x.click("heldLoad");x.toggleRun(true);await x.click("preview");
    x.check("ack");if(fault.expired)x.expire();await x.click("approve");
    assert.equal(x.calls.at(-1),"preview");
  }
  const x=await portal({result:{requestId:randomUUID()}});await x.signin();
  await x.click("heldLoad");x.toggleRun(true);await x.click("preview");x.check("ack");await x.click("approve");await x.click("preview");
  x.toggleRun(false);x.toggleRun(true);
  assert.equal(x.calls.at(-1),"confirm");assert.match(x.c.runStatus.textContent,/unknown/);
});

test("a failed initial read is not described as a failed change and cannot reach preview or save",async()=>{
  const p=await portal({readFailure:true});await p.signin();
  assert.match(p.c.heldStatus.textContent,/could not read your saved stake/);
  assert.equal(p.c.heldEditor.hidden,true);assert.equal(p.c.heldSave.disabled,true);
  assert.deepEqual(p.calls,["held-stake/current"]);
});
