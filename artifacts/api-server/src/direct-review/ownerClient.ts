import {heldOwnerClient} from "./heldOwnerPanel";
// This code runs solely in the private owner page. A new, in-memory session
// goes directly to Supabase Auth. No storage, URL tokens or shared session.
export const ownerPageScript=(held=false)=>String.raw`"use strict";
(()=>{
  const el=id=>document.getElementById(id);
  const {auth,key}=document.documentElement.dataset;
  const base="/rounding/direct/owner/";
  let access="",view=null,busy=false,uncertain=false,timer=0;
  const status=text=>{el("status").textContent=text;};
  const feeConsent="ACCEPT_CHAMPION_MAX_FEE_EVIDENCE_15000_TO_5000_MS_V1";
  const successorConsent="APPROVE_SAME_CHAMPION_TERMS_FOR_NEW_RELEASE_V1";
  const feeAccepted=()=>!view?.feeConsent||el("feeAck")?.checked===true;
  const clear=()=>{
    if(el("feeWindow")){el("feeWindow").hidden=true;el("feeAck").checked=false;}
    el("title").textContent="Owner decision";el("revoke").textContent="Revoke my approval";
    el("attest").textContent=" I have checked this account, its Direct membership and the rounding rules.";
    clearInterval(timer);view=null;el("review").hidden=true;el("evidence").textContent="";
    el("ack").checked=false;el("approve").disabled=el("revoke").disabled=true;
  };
  const authCall=async(path,body,token="")=>{
    const r=await fetch(auth+path,{method:"POST",redirect:"error",credentials:"omit",cache:"no-store",
      headers:{"Content-Type":"application/json",apikey:key,...(token?{Authorization:"Bearer "+token}:{})},
      body:JSON.stringify(body),signal:AbortSignal.timeout(15000)});
    if(!r.ok)throw Error();return r.status===204?null:r.json();
  };
  const request=async(path,body)=>{
    const r=await fetch(base+path,{method:"POST",mode:"same-origin",credentials:"omit",redirect:"error",cache:"no-store",
      headers:{"Content-Type":"application/json",Authorization:"Bearer "+access},
      body:JSON.stringify(body),signal:AbortSignal.timeout(15000)});
    const data=await r.json();
    if(!r.ok||data.ok!==true||data.releaseAuthorized!==false||data.tradingAuthorized!==false){
      if(r.status===403&&(data.reviewRecorded===false||
        (path==="held-stake/confirm"&&data.ok===false&&data.recorded===false&&data.reason==="held_owner_action_refused")))uncertain=false;
      throw Error();
    }
    return data;
  };
  function action(id,fn){
    el(id).onclick=async()=>{
      if(busy||(uncertain&&id!=="logout"))return;
      busy=true;el(id).disabled=true;
      try{await fn();}catch{
        clear();
        status(uncertain?"Outcome unknown. Stop and check the registry and audit before retrying.":
          "Request refused or expired. Check your sign-in and request a fresh preview.");
      }finally{busy=false;if(id!=="approve"&&id!=="revoke")el(id).disabled=false;}
    };
  }
  action("signin",async()=>{
    const password=el("password").value;el("password").value="";
    const res=await authCall("/token?grant_type=password",{email:el("email").value.trim(),password});
    const factors=res.user.factors.filter(f=>f.factor_type==="totp"&&f.status==="verified"&&/^[a-f0-9-]{36}$/.test(f.id));
    if(!factors.length||!res.access_token)throw Error();
    access=res.access_token;
    el("factor").replaceChildren(...factors.map((f,i)=>new Option(f.friendly_name||("Authenticator "+(i+1)),f.id)));
    el("login").hidden=true;el("mfa").hidden=false;el("logout").hidden=false;status("Verify your authenticator.");
  });
  action("verify",async()=>{
    const path="/factors/"+el("factor").value;
    const code=el("code").value;el("code").value="";
    if(!/^\d{6}$/.test(code))throw Error();
    const challenge=await authCall(path+"/challenge",{},access);
    const proof=await authCall(path+"/verify",{challenge_id:challenge.id,code},access);
    if(!proof.access_token||proof.access_token===access)throw Error();
    access=proof.access_token;el("mfa").hidden=true;el("lookup").hidden=false;
    status("Signed in. Previewing evidence records no decision.");
  });
  function tick(){
    if(!view)return;
    // Display rounding must not discard a still-valid server preview. Decisions
    // and the issuer continue to enforce the original millisecond deadline.
    const remainingMs=view.previewUntilMs-Date.now();
    if(remainingMs<=0){clear();status("Preview expired. Request a new preview and review it again.");return;}
    const seconds=Math.ceil(remainingMs/1000);
    el("clock").textContent="This preview expires in "+seconds+" seconds.";
    el("approve").disabled=el("revoke").disabled=!el("ack").checked||!feeAccepted()||busy;
  }
  el("account").oninput=clear;el("minutes").onchange=()=>{el("ack").checked=false;tick();};
  el("ack").onchange=tick;
  if(el("feeAck"))el("feeAck").onchange=tick;
  if(el("policy"))action("policy",async()=>{
    clear();const accountId=el("account").value.trim();
    const v=await request("policy/preview",{accountId});
    const successor="previousRelease" in v||"successorConsent" in v;
    const {entryCents,capitalCents}=v.terms;
    const original=entryCents===1500&&capitalCents===4500;
    const cash=(successor||v.action==="revoke"||v.action==="revoked")&&
      Number.isSafeInteger(entryCents)&&entryCents>=500&&entryCents<=2500000&&capitalCents===entryCents;
    if(v.reviewRecorded!==false||v.accountId!==accountId||el("account").value.trim()!==accountId||
       v.reason!=="owner_policy_preview"||!Number.isSafeInteger(v.previewUntilMs)||
       v.previewUntilMs>Date.now()+121000||v.previewUntilMs<=Date.now()||
       !/^[a-f0-9]{40}$/.test(v.releaseSha)||!/^[a-f0-9]{64}$/.test(v.policyHash)||
       v.entryVersion!=="DIRECT_CHAMPION_IOC_V2:SCOUT=520000:CONFIRM=530000:NATIVE_ZERO=1"||
       v.terms.scoutCents!==52||v.terms.confirmCents!==53||(!original&&!cash)||
       !["durable","reviewed"].includes(v.feeMode)||!["approve","revoke","revoked"].includes(v.action)||
       (v.action==="approve")!==!!v.confirmation||(v.action==="revoke")!==!!v.revocation)throw Error();
    if(successor&&(v.action!=="approve"||v.confirmation!=="APPROVE_CHAMPION_CEILING_V2_WITH_HOLD"||
       v.successorConsent!==successorConsent||typeof v.previousRelease!=="string"||
       typeof v.releaseSha!=="string"||!/^[a-f0-9]{40}$/.test(v.previousRelease)||v.previousRelease===v.releaseSha||
       !/^[a-f0-9]{64}$/.test(v.previewDigest)||v.previousFeeMs!==v.feeMs||v.feeConsent!==null||
       !Number.isSafeInteger(v.quoteMs)||v.quoteMs<1||v.quoteMs>5000||
       v.parameterHash!=="314e7b49f5cd9782175dbb88fb7a05bbf80bb4c5e1458d0d48a15348b35f6161"))throw Error();
    if(v.modelConsent!==(v.feeMode==="durable"&&v.action==="approve"?
      "BIND_SAME_HISTORICAL_FEE_SOURCE_TO_CHAMPION_POLICY_V1":null))throw Error();
    if(!Number.isSafeInteger(v.feeMs)||v.feeMs<1||v.feeMs>5000||
       (v.previousFeeMs===15000
         ? v.action!=="approve"||v.feeMs!==5000||v.feeConsent!==feeConsent
         : v.previousFeeMs!==v.feeMs||v.feeConsent!==null))throw Error();
    if(v.action==="revoked"){status("Champion pricing was revoked. HOLD remains in place.");return;}
    view=v;el("review").hidden=false;el("duration").hidden=true;
    el("approve").hidden=!v.confirmation;el("revoke").hidden=!v.revocation;
    el("feeWindow").hidden=!v.feeConsent;
    el("title").textContent=successor?"Champion pricing for a new release":"Champion pricing · V2";
    el("approve").textContent=successor?"Approve Champion pricing for this release":"Approve Champion pricing";
    el("revoke").textContent="Revoke Champion pricing";
    el("attest").textContent=successor?
      " I approve replacing my previous pricing approval for the new release shown above. I retain the same limits and HOLD"+
        (v.modelConsent?" and bind the same historical fee document to the new policy.":"."):
      v.revocation?" I withdraw Champion pricing and retain HOLD.":v.modelConsent?
      " I approve these price limits, retain HOLD and bind the same historical fee document to the new policy.":
      " I approve this change to my price limits and retain HOLD.";
    el("evidence").textContent=[
      "Account "+accountId,
      ...(successor?["Previous release "+v.previousRelease,"New release "+v.releaseSha]:["Release "+v.releaseSha]),
      "Current policy "+v.policyHash,
      "Champion parameters "+v.parameterHash,"Fee mode "+v.feeMode,
      successor?"Your previous pricing approval will be replaced. Champion thresholds, fee terms, cash limits and HOLD stay unchanged. The observed offer still qualifies the signal.":
      v.revocation?"Revocation blocks future entries. Existing exposure must still settle.":
        "This replaces the signal price limit on this release. The observed offer still qualifies the signal.",
      "One immediate-or-cancel order may pay up to 52¢ for SCOUT or 53¢ for CONFIRM. A 50¢ SCOUT may pay 52¢.",
      "Size at the maximum price including fees. A cheaper ask may fill fewer contracts than before. Require full depth.",
      original?"$15 all-in per entry · $45 capital · Hold to settlement":
        "$"+(entryCents/100).toFixed(2)+" all-in per entry · $"+(capitalCents/100).toFixed(2)+" capital · Hold to settlement",
      "BRTI up to 3 seconds · Quote up to "+v.quoteMs+" ms · Fee evidence up to "+v.feeMs+" ms",
      ...(v.feeConsent?["Current fee evidence limit 15,000 ms. Proposed limit 5,000 ms.",
        "Older evidence will block entry. Your fee formula, fee source and cash limits stay the same."]:[]),
      ...(v.modelConsent?["This replaces the old fee model for entry. The historical document may be out of date. Current rates and release authorization require separate checks."]:[]),
      "One later attempt requires a new crossing and signed terminal zero fill. No retry after an uncertain outcome.",
      "This policy persists across runs on this release until revoked or invalidated. Direct approval remains separate for each run."
    ].join("\n");
    status(successor?"Check both releases before deciding. This preview records nothing.":
      "Read the pricing change before deciding. This preview records nothing.");
    tick();timer=setInterval(tick,250);
  });
  action("preview",async()=>{
    clear();const accountId=el("account").value.trim();
    const v=await request("preview",{accountId});
    if(v.reviewRecorded!==false||v.accountId!==accountId||el("account").value.trim()!==accountId||
       v.reason!=="owner_decision_required"||!Number.isSafeInteger(v.previewUntilMs)||
       !Number.isSafeInteger(v.evidenceValidUntilMs)||v.previewUntilMs>Date.now()+121000)throw Error();
    const run=v.controlledRun;
    if(run&&(!Number.isSafeInteger(run.stakeCents)||run.stakeCents<500||run.stakeCents>2500000||
        !/^[a-f0-9]{40}$/.test(run.releaseSha)||!/^[a-f0-9]{64}$/.test(run.rules)||
        !/^[a-f0-9-]{36}$/.test(run.requestId)||!/^[1-9][0-9]*$/.test(run.epoch)||
        v.canApprove!==Boolean(v.confirmation)||v.canApprove===Boolean(v.revocation)))throw Error();
    view=v;el("review").hidden=false;el("revoke").hidden=!v.revocation;
    el("duration").hidden=!!run;
    el("approve").hidden=!!run&&!v.canApprove;
    el("approve").textContent=run?"Approve Direct rounding for this run":"Approve Direct rounding";
    el("evidence").textContent=[
      "Account "+v.accountId,"Subaccount "+v.subaccount+" · Exchange "+v.exchangeIndex,
      "Previous decision "+v.previousState+" · Generation "+v.previousGeneration,
      "Signed diagnostic "+new Date(v.observedAtMs).toISOString(),
      "Receipt "+v.diagnosticDigest,"Rule digest "+v.documentationPolicyDigest,
      "Balance precision "+v.documentation.directBalanceMicros+" microdollars. Fees round up to one microdollar. No future rebate credited.",
      ...(run?["ARM request "+run.requestId+" · epoch "+run.epoch,
        "Backend "+run.releaseSha,"Routing rules "+run.rules,"Approved stake $"+(run.stakeCents/100).toFixed(2),
        "This approval covers this run until STOP, disarm, revocation or a scope change.",
        "Signed evidence refreshes automatically. START remains a separate decision.",
        ...(v.canApprove&&v.previousState==="APPROVED"?["This replaces your previous approval."]:[])]:
        ["Approval cannot extend past "+new Date(v.evidenceValidUntilMs).toISOString()])
    ].join("\n");
    status("Review the evidence and choose a decision.");timer=setInterval(tick,250);tick();
  });
  async function decide(revoke){
    const v=view;
    if(!v||v.accountId!==el("account").value.trim()||!el("ack").checked||!feeAccepted()||Date.now()>=v.previewUntilMs||
      (revoke?!v.revocation:!v.confirmation))throw Error();
    if(v.reason==="owner_policy_preview"){
      clear();uncertain=true;
      const result=await request(revoke?"policy/revoke":"policy/confirm",{
        accountId:v.accountId,previewDigest:v.previewDigest,confirmation:revoke?v.revocation:v.confirmation,
        ...(v.successorConsent?{successorConsent:v.successorConsent}:{}),
        ...(v.modelConsent?{modelConsent:v.modelConsent}:{}),
        ...(v.feeConsent?{feeConsent:v.feeConsent}:{})});
      if(result.reviewRecorded!==true||result.accountId!==v.accountId||result.reviewDigest!==v.previewDigest||
        result.reason!==(revoke?"owner_policy_revoked":"owner_policy_recorded"))throw Error();
      uncertain=false;
      status((revoke?"Champion pricing revoked.":"Champion pricing approved.")+" HOLD retained. No release, run or trading authorized.");
      return;
    }
    const minutes=Number(el("minutes").value);
    const expiresAtMs=Math.min(v.evidenceValidUntilMs,Date.now()+minutes*60000);
    const body={accountId:v.accountId,previewDigest:v.previewDigest,diagnosticDigest:v.diagnosticDigest,
      documentationPolicyDigest:v.documentationPolicyDigest,confirmation:revoke?v.revocation:v.confirmation,
      ...(revoke||v.controlledRun?{}:{expiresAtMs})};
    clear();uncertain=true;
    const result=await request(revoke?"revoke":"confirm",body);
    if(result.reviewRecorded!==true||result.accountId!==v.accountId||
      (v.controlledRun&&result.requestId!==v.controlledRun.requestId)||
      result.provenance!==(revoke?"OWNER_REVOKED":"OWNER_APPROVED"))throw Error();
    uncertain=false;status((revoke?"Approval revoked.":v.controlledRun?"Owner approval recorded for this run.":"Owner approval recorded until "+new Date(result.expiresAtMs).toISOString()+".")+
      " Generation "+result.generation+". No trading or release authorized.");
  }
  action("approve",()=>decide(false));action("revoke",()=>decide(true));
  action("logout",async()=>{
    const token=access;access="";clear();
    try{await authCall("/logout?scope=local",{},token);}finally{location.replace(base);}
  });
  addEventListener("pagehide",()=>{access="";clear();});
  ${held?heldOwnerClient:""}
})();
`;
export const ownerClient=ownerPageScript();
