// Private owner page only. Render inside #lookup after MFA and include the
// client inside the existing ownerClient closure, using its authenticated
// request function and its shared busy and unknown-outcome guards.
export const heldOwnerMarkup=String.raw`
<section id="heldStake" aria-labelledby="heldTitle">
  <h2 id="heldTitle">C52/53 stake</h2>
  <p>Keep trading stopped while changing your stake.</p>
  <button type="button" id="heldLoad">Read saved stake</button>
  <p id="heldSaved" role="status" style="overflow-wrap:anywhere"></p>
  <div id="heldEditor" hidden>
    <label>New stake in USD, including fees
      <input id="heldAmount" inputmode="decimal" autocomplete="off" maxlength="8"
        placeholder="0.00" aria-describedby="heldLimit">
    </label>
    <p id="heldLimit">$5 to $25,000. Each trade can spend up to 100% of your selected stake, including fees.</p>
    <button type="button" id="heldPreview" disabled>Review change</button>
  </div>
  <div id="heldReview" hidden>
    <p id="heldTerms" style="white-space:pre-line;overflow-wrap:anywhere"></p>
    <p id="heldTime" role="timer"></p>
    <label><input type="checkbox" id="heldAck"><span id="heldConsent"></span></label>
    <div><button type="button" id="heldSave" disabled>Confirm and save</button></div>
  </div>
  <p id="heldStatus" role="status" aria-live="polite"></p>
</section>`;

export const heldOwnerClient=String.raw`
  if(el("heldStake")){
    const amount=el("heldAmount"), ack=el("heldAck"), account=el("account"), runPanel=el("runPanel");
    const preset="strata-cash-all-in-no-loss-v1";
    const feeSource="c326a69f596a11e8f8be2620402d39a8d4823920c21cc97c93a114d862699601";
    const done="The save outcome is unknown. Read your saved stake and check the account audit before any retry. Sign out before another change.";
    const usd=n=>"$"+(n/100).toFixed(2);
    const inRange=n=>Number.isSafeInteger(n)&&n>=500&&n<=2500000;
    const inactive=r=>r?.ok===true&&r.executionAuthority==="NONE"&&r.releaseAuthorized===false&&r.tradingAuthorized===false;
    const tell=message=>{el("heldStatus").textContent=message;};
    let saved=null,offer=null,watch=0,serial=0,unresolved=false;
    function cents(){
      const m=/^(0|[1-9][0-9]{0,4})(?:\.([0-9]{1,2}))?$/.exec(amount.value);
      if(!m)return null;
      const n=100*Number(m[1])+Number((m[2]||"").padEnd(2,"0"));
      return inRange(n)?n:null;
    }
    function invalidate(){
      ++serial;offer=null;clearInterval(watch);ack.checked=false;
      el("heldReview").hidden=true;
      el("heldTerms").textContent=el("heldConsent").textContent=el("heldTime").textContent="";
      el("heldSave").disabled=true;
    }
    function forget(){
      invalidate();saved=null;amount.value="";el("heldSaved").textContent="";
      el("heldEditor").hidden=true;el("heldPreview").disabled=true;
      tell(unresolved?done:"");
    }
    function update(){
      if(offer&&offer.expires<=Date.now()){
        invalidate();tell("The preview expired. Review the change again.");
      }
      const valid=!!saved&&saved.executionAccountId===account.value.trim()&&cents()!==null;
      const locked=busy||uncertain||!access||el("lookup").hidden;
      el("heldLoad").disabled=busy||!access||uncertain&&!unresolved;
      el("heldPreview").disabled=locked||!valid;
      el("heldSave").disabled=locked||!valid||!offer||!ack.checked||offer.amount!==cents();
      if(runPanel){
        runPanel.hidden=locked||el("preview").disabled||!!amount.value||!!offer;
        if(runPanel.hidden)runPanel.open=false;
      }
      if(offer)el("heldTime").textContent="Review expires in "+Math.ceil((offer.expires-Date.now())/1000)+" seconds.";
    }
    function show(row){
      el("heldSaved").textContent="Account "+row.executionAccountId+" · Saved stake "+usd(row.configuredStakeCents)+
        " · Capital limit "+usd(row.riskCapitalCents)+" · Revision "+row.stakeRevision;
    }
    function run(id,task){
      el(id).onclick=async()=>{
        if(!access||el("lookup").hidden||busy||el(id).disabled||
          (uncertain&&!(id==="heldLoad"&&unresolved)))return;
        busy=true;clear();account.disabled=amount.disabled=true;update();
        try{await task();}
        catch{
          if(id==="heldPreview"&&saved&&access&&!uncertain&&!el("lookup").hidden&&saved.executionAccountId===account.value.trim()){
            invalidate();
            tell("Strata could not verify the policy or signed cash. Your amount is still a draft. Nothing was saved.");
            return;
          }
          if(id==="heldSave"&&runPanel&&saved&&!uncertain&&!unresolved&&access&&!el("lookup").hidden){
            // Only a verified no-write response reaches this branch. Read
            // the saved revision independently without replaying the save.
            const prior=saved;
            invalidate();const checkStep=serial;
            try{
              const row=await request("held-stake/current",{});
              if(access&&serial===checkStep&&inactive(row)&&row.recorded===false&&
                 row.ownerUserId===prior.ownerUserId&&row.executionAccountId===prior.executionAccountId&&
                 row.executionAccountId===account.value.trim()&&row.stakeRevision===prior.stakeRevision&&
                 row.configuredStakeCents===prior.configuredStakeCents&&row.riskCapitalCents===prior.riskCapitalCents){
                saved=Object.freeze({...row});show(row);el("heldEditor").hidden=false;
                tell("The save was declined. Your saved stake is still "+usd(row.configuredStakeCents)+
                  ". Your draft is here for a new review.");
                return;
              }
            }catch{/* A failed read cannot establish the current revision. */}
          }
          forget();tell(unresolved?done:id==="heldLoad"?
            "Strata could not read your saved stake. Nothing was changed. Keep trading stopped.":
            id==="heldPreview"?"The policy and signed cash checks did not produce a valid preview. Nothing was saved.":
            "Strata declined the save. Your previous settings remain in effect.");
        }finally{
          busy=false;account.disabled=amount.disabled=false;update();
        }
      };
    }
    account.addEventListener("input",forget);
    // Only the separate portal can show a run alongside an unchanged stake.
    for(const id of (runPanel?["policy","logout"]:["preview","policy","logout"]))el(id)?.addEventListener("click",()=>{if(!busy)forget();},true);
    addEventListener("pagehide",forget);
    amount.oninput=()=>{if(runPanel)clear();invalidate();update();tell(cents()===null?"Enter $5 to $25,000 in dollars and cents.":"");};
    ack.onchange=update;
    run("heldLoad",async()=>{
      forget();const step=serial,prior=account.value.trim();
      tell("Reading your saved C52/53 stake…");
      const r=await request("held-stake/current",{});
      if(!access||serial!==step||!inactive(r)||r.recorded!==false||
         !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(r.ownerUserId)||
         !/^strata-account-[0-9a-f]{24}$/.test(r.executionAccountId)||
         prior!==account.value.trim()||(prior&&prior!==r.executionAccountId)||
         !inRange(r.configuredStakeCents)||!inRange(r.riskCapitalCents)||r.riskCapitalCents<r.configuredStakeCents||
         !Number.isSafeInteger(r.stakeRevision)||r.stakeRevision<1||r.stakeRevision>2147483647)throw Error();
      account.value=r.executionAccountId;show(r);
      if(unresolved){tell(done);return;}
      saved=Object.freeze({...r});el("heldEditor").hidden=false;
      tell("Enter the new all-in amount. Reading this record changed nothing.");
    });
    run("heldPreview",async()=>{
      invalidate();const step=serial,n=cents(),row=saved;
      if(!row||n===null||row.executionAccountId!==account.value.trim()||row.stakeRevision>=2147483647)throw Error();
      tell("Checking your current policy, balance and fee source…");
      const r=await request("held-stake/preview",{configuredStakeCents:n,revision:row.stakeRevision,
        policyConfirmation:"I_APPROVE_MY_OWN_STAKE_RISK_POLICY_REVISION",
        presetSelection:{presetId:preset,presetRevision:1,capitalBudgetCents:n}});
      if(serial!==step||!access||row!==saved||row.executionAccountId!==account.value.trim()||n!==cents()||
        !inactive(r)||r.recorded!==false||r.ownerUserId!==row.ownerUserId||r.executionAccountId!==row.executionAccountId||
        !Number.isSafeInteger(r.expires)||r.expires<=Date.now()||r.expires>Date.now()+121000||
        !/^[0-9a-f]{64}$/.test(r.previewDigest)||r.previous!==row.configuredStakeCents||r.revision!==row.stakeRevision||
        r.presetId!==preset||r.presetRevision!==1||r.amount!==n||r.capitalCents!==n||r.allInCents!==n||
        r.allocationPercent!==100||r.includesFees!==true||r.maxOpenPositions!==1||r.lossHistoryCutoff!==false||
        r.scoutCents!==52||r.confirmCents!==53||r.hold!=="HOLD_TO_SETTLEMENT_V1"||
        r.marketFeeCheckRequired!==true||r.historicalSourceAuthenticityVerified!==false||r.publicationKnownCurrent!==false||
        r.feeSource!==feeSource||r.feeMode!=="OWNER_ATTESTED_HISTORICAL_BASELINE"||
        r.feeFormula!=="standard-quadratic-0.07-v1"||!["never_checked","unchanged","unavailable"].includes(r.publicationMonitor)||
        r.confirmation!=="APPROVE_CHAMPION_CEILING_V2_WITH_HOLD"||
        r.modelConsent!=="BIND_SAME_HISTORICAL_FEE_SOURCE_TO_CHAMPION_POLICY_V1"||
        r.stakeConsent!=="APPROVE_HELD_CHAMPION_CASH_ALL_IN_V1")throw Error();
      offer=Object.freeze({...r});
      el("heldTerms").textContent=[
        "C52/53 · Account "+row.executionAccountId+" · Revision "+row.stakeRevision,
        "Stake "+usd(r.previous)+" → "+usd(n)+" · Capital limit "+usd(row.riskCapitalCents)+" → "+usd(n),
        "Each trade can use 100% of the selected stake. The "+usd(n)+" maximum includes all fees. You can lose this full amount.",
        "One open position. Hold through settlement. Immediate or cancel, up to 52¢ for SCOUT or 53¢ for CONFIRM. Full depth required.",
        "Historical losses do not block entry. Changing this policy invalidates earlier run approvals. ARM and START remain separate.",
        "Keep the July 7, 2026 owner-attested fee schedule and standard quadratic 0.07 formula. The historical source may be out of date. Current market fees require verification.",
        "Fee document SHA-256 "+r.feeSource
      ].join("\n");
      el("heldConsent").textContent=" I approve replacing my C52/53 policy with "+usd(n)+
        " of capital and a 100% all-in limit of "+usd(n)+" per trade, keeping the stated fee terms, price limits and hold through settlement.";
      el("heldSave").textContent="Confirm and save "+usd(n)+" at 100%";
      ack.checked=false;el("heldReview").hidden=false;tell("Review the change before confirming. Nothing has been saved.");
      watch=setInterval(update,250);
    });
    run("heldSave",async()=>{
      const p=offer,row=saved;
      if(!p||!row||!ack.checked||p.amount!==cents()||p.expires<=Date.now()||
         p.revision!==row.stakeRevision||account.value.trim()!==p.executionAccountId||p.ownerUserId!==row.ownerUserId||
         p.executionAccountId!==row.executionAccountId)throw Error();
      invalidate();const step=serial;
      unresolved=uncertain=true;el("heldEditor").hidden=true;
      tell("Waiting for the preview check to finish, then verifying fresh cash. Your save is in progress…");
      try{
        const result=await request("held-stake/confirm",{previewDigest:p.previewDigest,confirmation:p.confirmation,
          modelConsent:p.modelConsent,stakeConsent:p.stakeConsent});
        const v=result?.view;
        if(!access||serial!==step||!inactive(result)||result.recorded!==true||!v||
          v.ownerUserId!==row.ownerUserId||v.executionAccountId!==row.executionAccountId||
          v.executionAccountExists!==true||v.policyApproved!==true||!Number.isSafeInteger(v.policyVersion)||v.policyVersion<2||
          v.stakeRevision!==p.revision+1||v.riskPresetId!==preset||v.riskPresetRevision!==1||
          v.configuredStakeCents!==p.amount||v.riskCapitalCents!==p.amount||
          v.approvedMaxEntryStakeCents!==p.amount||v.approvedMaxEntryAllInCents!==p.amount)throw Error();
        unresolved=uncertain=false;forget();show(v);
        // The portal has already matched a separate persisted readback.
        // Reuse its verified revision for the next edit, never its consent.
        if(runPanel){
          saved=Object.freeze({...v});
          el("heldEditor").hidden=false;
        }
        tell("Saved "+usd(p.amount)+" at 100%, including fees. No release, ARM, START or orders were authorized."+
          (runPanel?" Return to the Strata dashboard for ARM.":""));
      }catch(error){
        if(!uncertain)unresolved=false;
        throw error;
      }
    });
  }
`;
