// This code runs solely in the private owner page. A new, in-memory session
// goes directly to Supabase Auth. No storage, URL tokens or shared session.
export const ownerClient=String.raw`"use strict";
(()=>{
  const el=id=>document.getElementById(id);
  const {auth,key}=document.documentElement.dataset;
  const base="/rounding/direct/owner/";
  let access="",view=null,busy=false,uncertain=false,timer=0;
  const status=text=>{el("status").textContent=text;};
  const clear=()=>{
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
      if(r.status===403&&data.reviewRecorded===false)uncertain=false;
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
    const seconds=Math.floor((view.previewUntilMs-Date.now())/1000);
    if(seconds<=0){clear();status("Preview expired. Request a new preview and review it again.");return;}
    el("clock").textContent="This preview expires in "+seconds+" seconds.";
    el("approve").disabled=el("revoke").disabled=!el("ack").checked||busy;
  }
  el("account").oninput=clear;el("minutes").onchange=()=>{el("ack").checked=false;tick();};
  el("ack").onchange=tick;
  action("preview",async()=>{
    clear();const accountId=el("account").value.trim();
    const v=await request("preview",{accountId});
    if(v.reviewRecorded!==false||v.accountId!==accountId||el("account").value.trim()!==accountId||
       v.reason!=="owner_decision_required"||!Number.isSafeInteger(v.previewUntilMs)||
       !Number.isSafeInteger(v.evidenceValidUntilMs)||v.previewUntilMs>Date.now()+121000)throw Error();
    const run=v.controlledRun;
    if(run&&(!/^[a-f0-9]{40}$/.test(run.releaseSha)||!/^[a-f0-9]{64}$/.test(run.rules)||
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
    if(!v||v.accountId!==el("account").value.trim()||!el("ack").checked||Date.now()>=v.previewUntilMs||
      (revoke?!v.revocation:!v.confirmation))throw Error();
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
})();
`;
