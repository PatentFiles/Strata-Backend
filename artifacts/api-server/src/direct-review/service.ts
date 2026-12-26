declare const __STRATA_OFFLINE_OWNER_CHAIN__:boolean;
type ReceiptInspection=ReturnType<typeof import('./flexReceiptInspection').flexReceiptInspection>;
import express, {type ErrorRequestHandler} from "express";
import type {Pool,PoolClient} from "pg";
import {decodeJwt,type JWTVerifyGetKey} from "jose";
import {verifySupabaseAccessToken} from "../lib/strata/supabaseAuth";
import {
  isAccount,isDigest,isUser,sha256,matchesDiagnostic,policyDigest,retainedDiagnostic,roundingPolicy,controlledRunRules,
} from "../lib/strata/directRoundingReviewEvidence";
import {type IssuerScope} from "./config";
import {OWNER_APPROVE_DIRECT,OWNER_REVOKE_DIRECT,ownerDecision,OWNER_APPROVE_RUN,OWNER_REVOKE_RUN,runDecision} from "./decision";
import {mountOwnerApp} from "./ownerApp";
import {priceEnabled,priceReview} from "./priceReview";
import {checkIssuerRoles} from "./preflight";

const noAuthority = {releaseAuthorized:false,tradingAuthorized:false} as const;
const refused = (reason:string) => ({ok:false as const,reason,reviewRecorded:false,...noAuthority});
const fields = (v:unknown, names:string[]): v is Record<string,unknown> =>
  !!v && typeof v==="object" && !Array.isArray(v) && Object.keys(v).length===names.length &&
  names.every(k=>Object.hasOwn(v,k));
type Session = {subject:string; expiresMs:number; sessionBinding?:string};
type Action = "preflight"|"preview"|"confirm"|"revoke";

async function gate(c:PoolClient, scope:IssuerScope, actor:string|null, account:string|null, decision:string|null) {
  const name=scope.runMode?"strata_direct_run_gate_v2":"strata_direct_review_gate_v1";
  const r=await c.query(`SELECT private.${name}(
    $1::uuid,$2::jsonb,$3::uuid,$4::text,$5::text) AS outcome`,
  [scope.custodyId,JSON.stringify(scope.binding),actor,account,decision]);
  return r.rows.length===1?r.rows[0].outcome:null;
}

// Only the pinned PostgreSQL gate supplies this object. A cash binding is
// reconstructed on both preview and confirmation from the active receipt,
// approved policy, stake revision and exact ARM attempt. A client amount is
// never accepted. Preserve the original response contract for fixed runs.
export function reviewedRunStake(run:Record<string,unknown>):boolean {
  const cents=run.stakeCents;
  const cash=["entryCents","capitalCents","presetId","presetRevision","stakeRevision"];
  if(!cash.some(k=>Object.hasOwn(run,k)))return cents===1500;
  return typeof cents==="number"&&Number.isSafeInteger(cents)&&cents>=500&&cents<=2_500_000&&
    run.entryCents===cents&&run.capitalCents===cents&&
    run.presetId==="strata-cash-all-in-no-loss-v1"&&run.presetRevision===1&&
    typeof run.stakeRevision==="number"&&Number.isSafeInteger(run.stakeRevision)&&run.stakeRevision>=1&&
    typeof run.policyId==="string"&&/^class-v2-[a-f0-9]{40}-[a-f0-9]{64}$/.test(run.policyId)&&
    isDigest(run.policyHash)&&isDigest(run.feeDigest);
}

async function review(db:Pool,scope:IssuerScope,action:Action,session:Session|null,body:unknown) {
  const deny=()=>refused("direct_review_scope_unavailable");
  const revoke=action==="revoke",confirm=action==="confirm"||revoke;
  const run=scope.runMode;
  const approveLabel=run?OWNER_APPROVE_RUN:OWNER_APPROVE_DIRECT;
  const revokeLabel=run?OWNER_REVOKE_RUN:OWNER_REVOKE_DIRECT;
  const keys=confirm?["accountId","confirmation","previewDigest","diagnosticDigest","documentationPolicyDigest",
    ...(run||revoke?[]:["expiresAtMs"])]:["accountId"];
  if (scope.binding.mode!=="OWNER_ONLY" || scope.binding.diagnostic!==retainedDiagnostic || scope.binding.documentationPolicyDigest!==policyDigest) return deny();
  const request=fields(body,keys)?body:null;
  const account=request && isAccount(request.accountId)?request.accountId:null;
  if (action!=="preflight" && (!session || !account || session.expiresMs<=Date.now())) return deny();
  if (confirm && (!request || request.confirmation!==(revoke?revokeLabel:approveLabel) ||
      request.documentationPolicyDigest!==policyDigest || request.diagnosticDigest!==retainedDiagnostic.receiptDigest ||
      !isDigest(request.previewDigest) || (!run&&!revoke&&!Number.isSafeInteger(request.expiresAtMs)))) return deny();

  let client:PoolClient|undefined;
  let committed=false, destroy=false, committing=false;
  try {
    const c=client=await db.connect();
    await c.query("BEGIN ISOLATION LEVEL READ COMMITTED "+(confirm?"READ WRITE":"READ ONLY"));
    await c.query("SET LOCAL lock_timeout='2s'");
    await c.query("SET LOCAL statement_timeout='5s'");
    if (!await checkIssuerRoles(c,run)) return refused("direct_review_role_preflight_refused");
    const current=await gate(c,scope,session?.subject??null,account,null);
    const e=current?.evidence;
    if (!e || e.kind!==(run&&session?"DIRECT_OWNER_RUN_PREVIEW_V2":"DIRECT_ACCOUNT_OWNER_PREVIEW_V1") || !isUser(e.owner) ||
        e.custodyId!==scope.custodyId || !isUser(e.provider) || !isUser(e.connection) ||
        !Number.isSafeInteger(e.previewUntilMs) || current.ms>=e.previewUntilMs ||
        e.subaccount!==1 || e.exchangeIndex!==2 || !Number.isSafeInteger(e.previousGeneration) ||
        !Number.isSafeInteger(e.evidenceValidUntilMs) || current.ms>=e.evidenceValidUntilMs ||
        (session && (e.accountId!==account || e.owner!==session.subject)) ||
        !matchesDiagnostic(retainedDiagnostic,e,current.ms)) return deny();
    if (action==="preflight") return {ok:true as const,reason:"issuer_preflight_only",reviewRecorded:false,...noAuthority};
    // PostgreSQL hashes the same jsonb representation on both reads. The digest
    // binds the owner, technical service binding, both current signers,
    // time window and generation without exposing the signers.
    const previewDigest=current.previewDigest;
    if (!isDigest(previewDigest)) return deny();
    if (run && (!e.run || !isUser(e.run.requestId) || e.run.rules!==controlledRunRules ||
      e.run.kind!=="DIRECT_OWNER_RUN_V2" || !reviewedRunStake(e.run) ||
      e.run.releaseSha!==scope.binding.issuerRevision || !/^[1-9][0-9]*$/.test(e.run.epoch) ||
      (e.canApprove===true)===(e.canRevoke===true))) return deny();
    if (!confirm) return {
      ok:true as const,reason:"owner_decision_required",reviewRecorded:false,...noAuthority,
      accountId:account,owner:e.owner,subaccount:1,exchangeIndex:2,previousGeneration:e.previousGeneration,
      previousState:e.previousState,previewDigest,diagnosticDigest:retainedDiagnostic.receiptDigest,
      observedAtMs:retainedDiagnostic.observedAtMs,diagnosticSha:retainedDiagnostic.diagnosticSha,
      result:"NUMBERED_SUBACCOUNT_AND_BOTH_SIGNERS_MATCH",documentation:roundingPolicy,
      documentationPolicyDigest:policyDigest,evidenceValidUntilMs:e.evidenceValidUntilMs,
      previewUntilMs:e.previewUntilMs,
      ...(run?{controlledRun:{requestId:e.run.requestId,epoch:e.run.epoch,releaseSha:e.run.releaseSha,
        rules:e.run.rules,stakeCents:e.run.stakeCents},canApprove:e.canApprove}:{}),
      ...(!run||e.canApprove?{confirmation:approveLabel}:{}),
      ...((run?e.canRevoke:e.previousState==="APPROVED")?{revocation:revokeLabel}:{}),
    };
    if (!request || !session || request.previewDigest!==previewDigest) return deny();
    const generation=e.previousGeneration+1,expires=run||revoke?current.ms:request.expiresAtMs;
    if(typeof expires!=="number"||(revoke&&e.previousState!=="APPROVED")||
       (run&&(revoke?e.canRevoke:e.canApprove)!==true))return deny();
    const decision=run?runDecision(e,previewDigest,generation,current.ms,revoke):
      ownerDecision(e,previewDigest,generation,current.ms,expires,e.evidenceValidUntilMs,revoke);
    if (!decision) return deny();
    // The database locks the account first and independently reconstructs
    // the scope under that lock. Do not commit an expired session or a
    // mismatched readback even if the write function returned successfully.
    const result=await gate(c,scope,session.subject,account,decision.record);
    if (!result || result.reviewDigest!==decision.digest || result.accountId!==account ||
      result.generation!==generation || result.provenance!==decision.provenance || (run?result.requestId!==e.run.requestId:result.expiresAtMs!==expires) ||
      !await checkIssuerRoles(c,run) || Date.now()>=Math.min(session.expiresMs,e.previewUntilMs,run||revoke?Infinity:expires)) return deny();
    committing=true;
    await c.query("COMMIT");
    committed=true;
    return {ok:true as const,reason:revoke?"owner_approval_revoked":"owner_approval_recorded",
      provenance:decision.provenance,reviewRecorded:true,...noAuthority,
      accountId:account,generation,reviewDigest:decision.digest,
      ...(run?{requestId:e.run.requestId}: {expiresAtMs:result.expiresAtMs})};
  } catch {
    destroy=true;
    // An uncertain COMMIT must never cause an automatic replay or a false denial.
    return committing ? {ok:false as const,reason:"review_commit_unknown_read_back_before_retry",
      reviewRecorded:null,...noAuthority} : refused("direct_review_unavailable");
  } finally {
    if (client) {
      if (!committed && !committing) {try {await client.query("ROLLBACK");} catch {destroy=true;}}
      client.release(destroy);
    }
  }
}

export const preflight=(db:Pool,scope:IssuerScope)=>review(db,scope,"preflight",null,null);

// Only the verified private host supplies these handlers. There is no setting,
// account input or browser parameter that enables installation.
type HeldEndpoints=Readonly<Record<"current"|"preview"|"confirm",Readonly<{
  path:string;handlers:readonly import("express").RequestHandler[];
}>>>;
export function reviewApp(db:Pool,scope:IssuerScope,keys:JWTVerifyGetKey,publishableKey?:string, inspection?:ReceiptInspection, held?:HeldEndpoints) {
  // The production build never imports, provisions or mounts a fixture issuer.
  if(inspection && (typeof __STRATA_OFFLINE_OWNER_CHAIN__==='undefined'||__STRATA_OFFLINE_OWNER_CHAIN__!==true||
    process.env.NODE_ENV!=='test'||process.env.STRATA_OFFLINE_ORDERS_DISABLED!=='true'||
    scope.binding.authIssuer!=='https://synthetic.invalid/auth/v1')) throw Error('inspection_requires_disposable');
  if(held&&(!publishableKey||inspection||scope.binding.mode!=="OWNER_ONLY"||!scope.runMode))
    throw Error("private_owner_host_required");
  const app=express();
  app.disable("x-powered-by");
  app.use((_req,res,next)=>{res.setHeader("Cache-Control","private, no-store");next();});
  const price=publishableKey&&priceEnabled(scope)?priceReview(db,scope):null;
  if(publishableKey)mountOwnerApp(app,scope.binding.authIssuer,publishableKey,!!price,!!held);
  app.use(express.json({limit:"4kb",strict:true,inflate:false}));
  if(held)for(const name of ["current","preview","confirm"] as const){
    const handler=held[name];
    if(handler.path!=="/rounding/direct/owner/held-stake/"+name||handler.handlers.length!==3||
       !handler.handlers.every(fn=>typeof fn==="function"))throw Error("invalid_held_registry");
    app.post(handler.path,...handler.handlers);
  }
  const origin=scope.binding.authIssuer.replace(/\/auth\/v1$/,"");
  for (const action of ["preview","confirm","revoke",...(inspection?["inspection/preview","inspection/confirm"]:[]),...(price?["policy/preview","policy/confirm","policy/revoke"]:[])]) {
    app.post("/rounding/direct/owner/"+action,async(req,res)=>{
      if (!req.is("application/json") || Object.keys(req.query).length)
        return void res.status(400).json(refused("invalid_direct_review_request"));
      const token=/^Bearer ([^\s,]+)$/i.exec(req.header("authorization")??"")?.[1];
      let session:Session;
      try {
        if (!token) throw Error();
        const who=await verifySupabaseAccessToken(token,{supabaseUrl:origin,keys});
        const claims=decodeJwt(token); // same verified token, never trust a browser identity field
        if (who.issuer!==scope.binding.authIssuer || claims.role!=="authenticated" || !claims.exp ||
            !Number.isSafeInteger(claims.exp*1000)) throw Error();
        session={subject:who.subject.toLowerCase(),expiresMs:claims.exp*1000};
        // Match the verified Supabase session binding, retained only in memory.
        if((action.startsWith("policy/")||action.startsWith("inspection/"))&&isUser(claims.session_id))
          session.sessionBinding=sha256(JSON.stringify([who.subject,who.issuer,claims.session_id]));
      } catch { return void res.status(401).json(refused("verified_aal2_required")); }
      const result=inspection&&action.startsWith("inspection/")?await inspection(action,session,req.body):
        price&&action.startsWith("policy/")?await price(action,session,req.body):
        await review(db,scope,action as Action,session,req.body);
      res.status(result.ok?200:result.reviewRecorded===null?503:403).json(result);
    });
  }
  const invalid:ErrorRequestHandler=(_error,_req,res,_next)=>{
    res.status(400).json(refused("invalid_direct_review_request"));
  };
  app.use(invalid);
  return app;
}
