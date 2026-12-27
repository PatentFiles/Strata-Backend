import {ownerChannel} from "./portalTransport";

// Browser entry only. The owner session is created here and belongs to this tab.
const el=(id:string)=>document.getElementById(id) as HTMLInputElement;
const uid=(s:unknown):s is string=>typeof s==="string"&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(s);
const digest=(s:unknown)=>typeof s==="string"&&/^[a-f0-9]{64}$/.test(s);
const usd=(cents:number)=>"$"+(cents/100).toFixed(2);
const presetId="strata-cash-all-in-no-loss-v1";
const directConsent="I_APPROVE_DIRECT_FOR_THIS_ARM_UNTIL_STOP_V2";
const message=(id:string,text:string,error=false)=>{
  el(id).textContent=text;
  el(id).toggleAttribute("data-error",error);
};
function check(valid:unknown):asserts valid { if(!valid)throw Error("review_unavailable"); }

async function start(){
  let closed=false,access="",first="",owner="",busy=false,uncertain=false;
  let current:{account:string;amount:number;revision:number}|null=null;
  let run:{accountId:string;requestId:string;expires:number;generation:number;
           previewDigest:string;diagnosticDigest:string;documentationPolicyDigest:string}|null=null;
  let timer=0;
  const runPanel=document.getElementById("runPanel") as HTMLDetailsElement;
  function canReviewRun(){
    return !closed&&!busy&&!uncertain&&!!access&&!!current&&!runPanel.hidden&&runPanel.open&&
      !el("heldAmount").value&&el("heldReview").hidden&&!el("preview").disabled;
  }
  function clear(){
    window.clearInterval(timer);
    run=null;
    el("review").hidden=el("decision").hidden=el("approve").disabled=true;
    el("ack").checked=false;
    for(const id of ["clock","evidence","identifiers","runStatus"])el(id).textContent="";
  }
  function close(){
    closed=true;
    access=first=owner="";
    current=null;
    clear();
    for(const id of ["email","password","code","account","heldAmount"])el(id).value="";
    for(const id of ["login","mfa","lookup","logout"])el(id).hidden=true;
    for(const id of ["heldSaved","heldTerms","heldConsent","heldStatus"])el(id).textContent="";
    el("heldAck").checked=false;
    el("factor").replaceChildren();
    message("status","Session closed.");
  }
  window.addEventListener("pagehide",close);
  window.addEventListener("pageshow",e=>{if(e.persisted)location.reload();});
  const channel=await ownerChannel();
  check(!closed && channel.auth==="https://wqsmfbzfbiilhtzpqbrb.supabase.co/auth/v1" &&
    /^sb_publishable_[A-Za-z0-9_-]{16,160}$/.test(channel.key) && /^[a-f0-9]{40}$/.test(channel.revision));
  const authCall=async(path:string,body:object,token="")=>{
    const r=await fetch(channel.auth+path,{method:"POST",redirect:"error",credentials:"omit",cache:"no-store",
      referrerPolicy:"no-referrer",headers:{"Content-Type":"application/json",apikey:channel.key,
        ...(token?{Authorization:"Bearer "+token}:{})},body:JSON.stringify(body),signal:AbortSignal.timeout(15000)});
    check(r.ok);
    const data=r.status===204?null:await r.json();
    check(!closed);
    return data;
  };
  function form(id:string,button:string,fn:()=>Promise<void>,onError:string){
    el(id).onsubmit=async(event)=>{
      event.preventDefault();
      if(closed||busy||el(id).hidden)return;
      busy=el(button).disabled=true;
      message("status",id==="login"?"Signing in…":"Verifying your code…");
      try{await fn();message("status","");}
      catch{if(!closed)message("status",onError,true);}
      finally{busy=el(button).disabled=false;}
      if(id==="mfa"&&!closed&&access&&!el("lookup").hidden){
        // Read the current policy once. Never preview or confirm on login.
        el("heldLoad").click();
      }
    };
  }
  form("login","signin",async()=>{
    const password=el("password").value;el("password").value="";
    check(password && el("email").value.trim());
    const res=await authCall("/token?grant_type=password",{email:el("email").value.trim(),password});
    const factors=res.user?.factors?.filter((f:any)=>f.factor_type==="totp"&&f.status==="verified"&&uid(f.id));
    check(uid(res.user?.id)&&factors?.length&&typeof res.access_token==="string"&&res.access_token);
    el("factor").replaceChildren(...factors.map((f:any,i:number)=>new Option(f.friendly_name||"Authenticator "+(i+1),f.id)));
    first=res.access_token;owner=res.user.id;
    el("login").hidden=true;el("mfa").hidden=el("logout").hidden=false;el("code").focus();
  },"Check your sign-in details and make sure you have an enrolled authenticator.");
  form("mfa","verify",async()=>{
    const id=el("factor").value,code=el("code").value.trim();el("code").value="";
    check(first&&uid(id)&&/^[0-9]{6}$/.test(code));
    const path="/factors/"+id;
    const challenge=await authCall(path+"/challenge",{},first);
    check(uid(challenge.id));
    const proof=await authCall(path+"/verify",{challenge_id:challenge.id,code},first);
    check(typeof proof.access_token==="string"&&proof.access_token&&proof.access_token!==first&&
      (!proof.user||proof.user.id===owner));
    access=proof.access_token;first="";
    el("mfa").hidden=true;el("lookup").hidden=false;el("heldLoad").focus();
  },"Verification failed. Enter a fresh code or sign out and try again.");
  el("logout").onclick=async()=>{
    if(closed||busy)return;
    const token=access||first;
    close();
    try{if(token)await authCall("/logout?scope=local",{},token);}
    catch{/* A local sign-out never preserves a bearer. */}
    finally{location.replace("/c52/");}
  };

  // Only a verified, unambiguous denial permits another attempt. A failed
  // readback never converts an unknown write into a refusal.
  async function send(path:string,body:unknown){
    check(!closed && access && !el("lookup").hidden);
    const {status,data}=await channel.request(path,access,body);
    check(!closed && access && data?.releaseAuthorized===false && data?.tradingAuthorized===false);
    if(status===403&&data.ok===false&&(
      (path==="held-stake/confirm"&&data.recorded===false&&data.reason==="held_owner_action_refused")||
      (path==="confirm"&&data.reviewRecorded===false)))uncertain=false;
    check(status===200&&data.ok===true);
    return data;
  }
  async function readCurrent(){
    const row=await send("held-stake/current",{});
    check(row.executionAuthority==="NONE"&&row.recorded===false&&row.ownerUserId===owner&&
      /^strata-account-[a-f0-9]{24}$/.test(row.executionAccountId)&&
      (!el("account").value||el("account").value===row.executionAccountId)&&
      Number.isSafeInteger(row.stakeRevision)&&row.stakeRevision>0&&row.stakeRevision<2147483647&&
      Number.isSafeInteger(row.configuredStakeCents)&&row.configuredStakeCents>=500&&
      Number.isSafeInteger(row.riskCapitalCents)&&row.riskCapitalCents>=row.configuredStakeCents&&row.riskCapitalCents<=2500000);
    return row;
  }
  function remember(row:any){
    current={account:row.executionAccountId,amount:row.configuredStakeCents,revision:row.stakeRevision};
    el("preview").disabled=false;
  }
  async function request(path:string,body:unknown){
    if(path==="held-stake/current"){
      current=null;el("preview").disabled=true;
      const row=await readCurrent();
      if(!uncertain)remember(row);
      return row;
    }
    check(current&&current.account===el("account").value);
    if(path==="held-stake/preview")return send(path,body);
    check(path==="held-stake/confirm"&&uncertain);
    const before=current;
    current=null;el("preview").disabled=true;
    const result=await send(path,body);
    const v=result.view;
    check(result.executionAuthority==="NONE"&&result.recorded===true&&v?.ownerUserId===owner&&
      v.executionAccountId===before.account&&v.stakeRevision===before.revision+1&&
      v.executionAccountExists===true&&v.policyApproved===true&&v.riskPresetId===presetId&&v.riskPresetRevision===1);
    // Confirm persistence with a second read. The existing panel also checks
    // the original offer, policy limits, revision and acknowledgment.
    const after=await readCurrent();
    check(after.stakeRevision===v.stakeRevision&&after.executionAccountId===v.executionAccountId&&
      after.configuredStakeCents===v.configuredStakeCents&&after.riskCapitalCents===v.configuredStakeCents&&
      v.approvedMaxEntryStakeCents===v.configuredStakeCents&&v.approvedMaxEntryAllInCents===v.configuredStakeCents);
    remember(after);
    return result;
  }
  function tick(){
    if(!run)return;
    const left=run.expires-Date.now();
    if(left<=0){clear();message("runStatus","Preview expired. Review the armed run again.");return;}
    el("clock").textContent="Preview expires in "+Math.ceil(left/1000)+" seconds.";
    el("approve").disabled=busy||uncertain||!el("ack").checked;
  }
  el("ack").onchange=tick;
  runPanel.ontoggle=()=>{if(!runPanel.open&&!uncertain)clear();};
  el("preview").onclick=async()=>{
    if(!current||!canReviewRun())return;
    busy=el("heldAmount").disabled=true;clear();
    message("runStatus","Checking the ARM request…");
    try{
      const {account:accountId,amount}=current;
      check(el("account").value===accountId);
      const v=await send("preview",{accountId}),r=v.controlledRun,d=v.documentation;
      if(!runPanel.open||runPanel.hidden||el("heldAmount").value)return;
      check(v.reviewRecorded===false&&v.reason==="owner_decision_required"&&v.accountId===accountId&&
        v.owner===owner&&v.subaccount===1&&v.exchangeIndex===2&&v.result==="NUMBERED_SUBACCOUNT_AND_BOTH_SIGNERS_MATCH"&&
        Number.isSafeInteger(v.previousGeneration)&&v.previousGeneration>=0&&
        Number.isSafeInteger(v.previewUntilMs)&&v.previewUntilMs>Date.now()&&v.previewUntilMs<=Date.now()+121000&&
        Number.isSafeInteger(v.evidenceValidUntilMs)&&v.evidenceValidUntilMs>=v.previewUntilMs&&
        digest(v.diagnosticDigest)&&digest(v.documentationPolicyDigest)&&digest(v.previewDigest)&&
        d?.directBalanceMicros===100&&d.tradeFee==="ceil_to_one_microdollar"&&d.futureRebateCredited===false&&
        r?.releaseSha===channel.revision&&r.stakeCents===amount&&uid(r.requestId)&&digest(r.rules)&&
        /^[1-9]\d*$/.test(r.epoch));
      if(v.canApprove===false&&v.revocation==="I_REVOKE_DIRECT_FOR_THIS_RUN_V2"&&!v.confirmation){
        message("runStatus","Direct rounding is already approved for this run. Check the remaining gates in Strata.");
        return;
      }
      check(v.canApprove===true&&v.confirmation===directConsent&&!v.revocation);
      run={accountId,requestId:r.requestId,expires:v.previewUntilMs,generation:v.previousGeneration+1,
        previewDigest:v.previewDigest,diagnosticDigest:v.diagnosticDigest,documentationPolicyDigest:v.documentationPolicyDigest};
      el("evidence").textContent=[
        "C52/53 · "+usd(amount)+" including fees","Account "+accountId+" · Subaccount 1 · Exchange 2",
        "Build "+r.releaseSha,"ARM request "+r.requestId+" · Epoch "+r.epoch,
        "Direct balance precision is 100 microdollars. Fees round up to the next microdollar. No future rebates are credited.",
        "Approval covers this run until STOP, disarm, revocation or a change of scope. START remains a separate action."
      ].join("\n");
      el("identifiers").textContent=["Routing rules "+r.rules,"Diagnostic "+v.diagnosticDigest,
        "Rounding policy "+v.documentationPolicyDigest,"Prior generation "+v.previousGeneration].join("\n");
      el("review").hidden=el("decision").hidden=false;
      message("runStatus","Check the run before you approve.");
      timer=window.setInterval(tick,250);
    }catch{clear();message("runStatus","Strata could not verify a READY run. Your stake is unchanged. This step only applies after ARM succeeds on the dashboard.",true);}
    finally{busy=el("heldAmount").disabled=false;tick();}
  };
  el("approve").onclick=async()=>{
    if(!canReviewRun()||!run||!el("ack").checked||el("approve").disabled)return;
    const r=run;
    if(r.expires<=Date.now()||el("account").value!==r.accountId){clear();return;}
    busy=el("heldAmount").disabled=true;clear();uncertain=true;
    message("runStatus","Verifying the run approval…");
    try{
      const out=await send("confirm",{accountId:r.accountId,confirmation:directConsent,previewDigest:r.previewDigest,
        diagnosticDigest:r.diagnosticDigest,documentationPolicyDigest:r.documentationPolicyDigest});
      check(out.accountId===r.accountId&&out.requestId===r.requestId&&out.generation===r.generation&&
        out.reviewRecorded===true&&out.reason==="owner_approval_recorded"&&out.provenance==="OWNER_APPROVED"&&digest(out.reviewDigest));
      uncertain=false;
      message("runStatus","Direct rounding approved for this run. Check readiness in Strata before START.");
    }catch{
      message("runStatus",uncertain?"Approval outcome unknown. Check the account audit before trying again.":
        "Approval declined. Review a fresh ARM request.",true);
    }finally{busy=false;el("heldAmount").disabled=uncertain;}
  };
  /* STRATA_HELD_PANEL */
  check(el("heldLoad").onclick&&el("heldSave").onclick);
  el("login").hidden=false;message("status","");
}
void start().catch(()=>message("status","The secure connection check failed before sign-in. No account was accessed. Keep trading stopped.",true));
