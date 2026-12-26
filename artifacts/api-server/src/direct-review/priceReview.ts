import {randomUUID} from "node:crypto";
import type {Pool,PoolClient} from "pg";
import {controlledRunRules,isAccount,isDigest,matchesDiagnostic,policyDigest,retainedDiagnostic} from "../lib/strata/directRoundingReviewEvidence";
import {decodePolicy,computeV13LiveMoneyPolicyHash} from "../lib/v13MoneyPolicyCodec";
import type {IssuerScope} from "./config";
import {checkIssuerRoles} from "./preflight";

const ceiling="DIRECT_CHAMPION_IOC_V2:SCOUT=520000:CONFIRM=530000:NATIVE_ZERO=1";
const approve="APPROVE_CHAMPION_CEILING_V2_WITH_HOLD";
const feeConsent="ACCEPT_CHAMPION_MAX_FEE_EVIDENCE_15000_TO_5000_MS_V1";
const modelConsent="BIND_SAME_HISTORICAL_FEE_SOURCE_TO_CHAMPION_POLICY_V1";
const successorConsent="APPROVE_SAME_CHAMPION_TERMS_FOR_NEW_RELEASE_V1";
const revoke="REVOKE_CHAMPION_CEILING_V2_KEEP_HOLD";
const denied={ok:false,reason:"owner_policy_unavailable",reviewRecorded:false,releaseAuthorized:false,tradingAuthorized:false};
// Only disclose terms from the authenticated, hash-checked policy. The original
// signal-to-class migration remains fixed. This never authorizes a stake change.
export function reviewedChampionTerms(p:{maxEntryStakeCents:number;maxEntryAllInCents:number;capitalLimitCents:number},legacy:boolean){
  const {maxEntryStakeCents:entryCents,maxEntryAllInCents:allIn,capitalLimitCents:capitalCents}=p;
  const original=entryCents===1500&&capitalCents===4500&&allIn===1500;
  const cash=Number.isSafeInteger(entryCents)&&entryCents>=500&&entryCents<=2500000&&
    entryCents===capitalCents&&entryCents===allIn;
  if(!original&&(legacy||!cash))throw Error("scope");
  return {scoutCents:52,confirmCents:53,entryCents,capitalCents};
}
type Policy=ReturnType<typeof decodePolicy>;
type Session={subject:string;expiresMs:number;sessionBinding?:string};
type Preview={owner:string;account:string;p:Policy;nonce:string;issued:string;until:number;action:"approve"|"revoke";
  successor?:{sessionBinding:string;release:string}};

export function priceEnabled(scope:IssuerScope) {
  const sha=scope.binding.issuerRevision;
  return scope.runMode && /^[a-f0-9]{40}$/.test(sha)
    && process.env.STRATA_DIRECT_CHAMPION_IOC_V2_SHA===sha && process.env.STRATA_DIRECT_OWNER_RUN_SHA===sha
    && process.env.RAILWAY_GIT_COMMIT_SHA===sha && scope.binding.mode==="OWNER_ONLY"
    && scope.binding.diagnostic===retainedDiagnostic && scope.binding.documentationPolicyDigest===policyDigest;
}

// One narrowly defined predecessor can be tightened with its own AAL2 acknowledgement.
// Keep every already-tighter positive limit. Unrecognized predecessors fail closed.
function feeTerms(p:Policy,predecessor:boolean) {
  const previousFeeMs=p.maxFeeEvidenceAgeMs;
  if(predecessor&&previousFeeMs===15000)return {previousFeeMs,feeMs:5000,feeConsent};
  if(!Number.isSafeInteger(previousFeeMs)||previousFeeMs<1||previousFeeMs>5000)throw Error("fee_window");
  return {previousFeeMs,feeMs:previousFeeMs,feeConsent:null};
}

function validate(p:Policy,account:string,owner:string,fee:string,legacy:boolean){
  if(!("executionAccountId" in p)||p.executionAccountId!==account||p.state!=="APPROVED"||p.policyHash!==computeV13LiveMoneyPolicyHash(p)||
    p.entryLimitSource!==(legacy?"SIGNAL_REFERENCE_OFFER":ceiling)||
    p.championSelectedBy!==owner||p.createdBy!==owner||p.approvedBy!==owner||p.entryTimeInForce!=="IOC"||
    p.entryPolicyVersion!=="v13-first-qualifying-cross-v2"||p.strategyParameterSetId!=="v13-champion-2-c52-confirm53"||
    p.strategyParameterHash!=="314e7b49f5cd9782175dbb88fb7a05bbf80bb4c5e1458d0d48a15348b35f6161"||
    !p.requireFullDepth||p.maxOpenPositions!==1||!(p.maxQuoteAgeMs>0&&p.maxQuoteAgeMs<=5000)||
    p.feeFormulaVersion!=="standard-quadratic-0.07-v1"||!isDigest(fee))throw Error("scope");
  const id="[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}";
  if(p.feePolicyVersion==="owner_attested_historical_terms_v1"&&fee==="c326a69f596a11e8f8be2620402d39a8d4823920c21cc97c93a114d862699601"&&
     new RegExp("^strata-durable-owner-fee://"+id+"$").test(p.feeSourceUrl??""))return "durable";
  if(p.feePolicyVersion==="strata_api_fee_source_signed_review_v2"&&
     new RegExp("^strata-api-reviewed://kxbtc15m/"+id+"$","i").test(p.feeSourceUrl??""))return "reviewed";
  throw Error("fee");
}

// Only invoked after the private app has verified bearer signature, issuer,
// audience, authenticated role, AAL2 and expiry. No client policy fields.
export function priceReview(db:Pool,scope:IssuerScope) {
  const pending=new Map<string,Preview>();
  return async (path:string,session:Session,body:unknown)=>{
    const write=path!=="policy/preview",withdraw=path==="policy/revoke";
    const req=body as Record<string,unknown>;
    if(!["policy/preview","policy/confirm","policy/revoke"].includes(path)||!priceEnabled(scope)||!req||typeof req!=="object"||Array.isArray(req)||!isAccount(req.accountId)
       ||(!write&&Object.keys(req).length!==1)||session.expiresMs<=Date.now())return denied;
    const account=req.accountId,owner=session.subject,sha=scope.binding.issuerRevision;
    for(const [k,v] of pending)if(v.until<=Date.now())pending.delete(k);
    const digest=req.previewDigest;
    const cached=write&&isDigest(digest)?pending.get(digest):undefined;
    if(write){
      if(!cached||cached.owner!==owner||cached.account!==account||cached.action!==(withdraw?"revoke":"approve")
        ||req.confirmation!==(withdraw?revoke:approve))return denied;
      const expected=!withdraw&&cached.p.maxFeeEvidenceAgeMs===15000?feeConsent:null;
      const bind=!withdraw&&cached.p.feePolicyVersion==="owner_attested_historical_terms_v1";
      if(Object.keys(req).length!==3+Number(!!expected)+Number(bind)+Number(!!cached.successor)||
         (cached.successor?withdraw||cached.successor.release!==sha||cached.successor.sessionBinding!==session.sessionBinding||
           req.successorConsent!==successorConsent:"successorConsent" in req)||
         (bind?req.modelConsent!==modelConsent:"modelConsent" in req)||
         (expected?req.feeConsent!==expected:"feeConsent" in req))return denied;
      pending.delete(digest as string);
    }
    let c:PoolClient|undefined,commit=false,discard=false;
    try{
      c=await db.connect();
      await c.query("BEGIN ISOLATION LEVEL READ COMMITTED "+(write?"READ WRITE":"READ ONLY"));
      await c.query("SET LOCAL lock_timeout='2s'");
      await c.query("SET LOCAL statement_timeout='5s'");
      if(!await checkIssuerRoles(c,true))return denied;
      const current=(await c.query("SELECT private.strata_direct_run_gate_v2($1,$2,NULL,NULL,NULL) AS v",
        [scope.custodyId,scope.binding])).rows[0]?.v;
      const e=current?.evidence;
      if(!e||e.kind!=="DIRECT_ACCOUNT_OWNER_PREVIEW_V1"||e.owner!==owner||e.accountId!==account||
         e.custodyId!==scope.custodyId||e.subaccount!==1||e.exchangeIndex!==2||!Number.isSafeInteger(e.evidenceValidUntilMs)||
         !matchesDiagnostic(retainedDiagnostic,e,current.ms))return denied;
      const now=(await c.query("SELECT date_trunc('milliseconds',clock_timestamp()) AS t")).rows[0].t as Date;
      const issued=cached?.issued??now.toISOString(),nonce=cached?.nonce??randomUUID();
      const until=Math.min(cached?.until??now.getTime()+120000,e.evidenceValidUntilMs,session.expiresMs);
      if(!(until>Math.max(Date.now(),now.getTime())))return denied;
      const next=cached&&!withdraw?{...cached.p,id:"class-v2-"+sha+"-"+digest,version:cached.p.version+1,
        maxFeeEvidenceAgeMs:feeTerms(cached.p,!cached.successor).feeMs,
        feeSourceUrl:cached.p.feePolicyVersion==="owner_attested_historical_terms_v1"
          ?"strata-durable-owner-fee://"+nonce:cached.p.feeSourceUrl,
        supersedesPolicyId:cached.p.id,entryLimitSource:ceiling as typeof ceiling,approvedAt:now}:null;
      const nextHash=next?computeV13LiveMoneyPolicyHash(next):null;
      const input={action:cached?.action??"preview",issued,nonce,rules:controlledRunRules,documentation:policyDigest,sha,
         ...(write?{digest,confirmation:req.confirmation,nextHash,confirmedAt:now.toISOString(),
           ...(cached?.successor?{successorConsent}:{}),
           ...(req.modelConsent!==undefined?{modelConsent:req.modelConsent}:{}),
           ...(req.feeConsent!==undefined?{feeConsent:req.feeConsent}:{})}:{})};
      const value=(await c.query("SELECT private.strata_champion_policy_gate_v2($1,$2,$3,$4,$5) AS v",
        [scope.custodyId,scope.binding,owner,account,input])).rows[0]?.v;
      if(!value||!isDigest(value.digest)||Date.now()>=until||!priceEnabled(scope))return denied;
      if(!cached) {
        const p=decodePolicy(value.policy);
        // Derive the transition from the server-read policy. The client cannot
        // choose a source release, edit the policy, or downgrade to first approval.
        const successor=value.action==="approve"&&p.entryLimitSource===ceiling;
        const legacy=value.action==="approve"&&!successor;
        const feeMode=validate(p,account,owner,value.fee,legacy);
        const terms=reviewedChampionTerms(p,legacy);
        const window=feeTerms(p,legacy);
        let successorScope:Preview["successor"];
        if(successor){
          if(!isDigest(session.sessionBinding)||value.successorConsent!==successorConsent||
             typeof value.previousRelease!=="string"||!/^[a-f0-9]{40}$/.test(value.previousRelease)||
             value.previousRelease===sha||!/^class-v2-[a-f0-9]{40}-[a-f0-9]{64}$/.test(p.id)||
             p.id.slice(9,49)!==value.previousRelease||!Number.isSafeInteger(p.version)||p.version<2||
             !p.supersedesPolicyId||p.supersedesPolicyId===p.id||p.strategyVersion!=="V1.3")return denied;
          successorScope={sessionBinding:session.sessionBinding,release:sha};
        }else if("previousRelease" in value||"successorConsent" in value)return denied;
        if(value.modelConsent!==(feeMode==="durable"&&value.action==="approve"?modelConsent:null)||
           value.previousFeeMs!==window.previousFeeMs||value.feeMs!==window.feeMs||
           value.feeConsent!==window.feeConsent)return denied;
        if(!["approve","revoke","revoked"].includes(value.action)||pending.size>=128)return denied;
        if(value.action!=="revoked")pending.set(value.digest,{owner,account,p,nonce,issued,until,action:value.action,
          ...(successorScope?{successor:successorScope}:{})});
        return {...denied,ok:true,reason:"owner_policy_preview",accountId:account,action:value.action,
          previewUntilMs:until,previewDigest:value.digest,feeMode,policyHash:p.policyHash,releaseSha:sha,
          entryVersion:ceiling,terms,modelConsent:value.modelConsent,quoteMs:p.maxQuoteAgeMs,...window,parameterHash:p.strategyParameterHash,
          ...(successor?{previousRelease:value.previousRelease,successorConsent}:{}),
          ...(value.action==="approve"?{confirmation:approve}:value.action==="revoke"?{revocation:revoke}:{})};
      }
      if(value.digest!==digest||value.id!==(next?.id??cached.p.id)||
        (withdraw?value.revoked!==true:value.policy?.policy_hash!==nextHash||
            computeV13LiveMoneyPolicyHash(decodePolicy(value.policy))!==nextHash)||
        !await checkIssuerRoles(c,true)||Date.now()>=until||Date.now()>=session.expiresMs||!priceEnabled(scope))return denied;
      commit=true;await c.query("COMMIT");
      return {...denied,ok:true,reviewRecorded:true,accountId:account,reviewDigest:digest,
        reason:withdraw?"owner_policy_revoked":"owner_policy_recorded",policyHash:nextHash??cached.p.policyHash};
    }catch{
      discard=true;
      return commit?{...denied,reviewRecorded:null,reason:"review_commit_unknown_read_back_before_retry"}:denied;
    }finally{
      if(c){if(!commit)try{await c.query("ROLLBACK");}catch{discard=true;}c.release(discard);}
    }
  };
}
