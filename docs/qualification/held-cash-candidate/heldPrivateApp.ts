// Called by the private managed host after its independent identity check.
// No server listen, enrollment, worker connection or fallback to the public API.
import {BUILD_PROVENANCE} from '../../../artifacts/api-server/src/lib/buildProvenance.ts';
import {checkIssuerRoles} from '../../../artifacts/api-server/src/direct-review/preflight.ts';
import {stagedService} from '../../../artifacts/api-server/src/direct-review/stagedService.ts';
import type {Pool,PoolClient} from 'pg';
import type {TLSSocket} from 'node:tls';
import {isDeepStrictEqual} from 'node:util';
import {isAccount,isDigest,isUser,matchesDiagnostic,policyDigest,retainedDiagnostic} from '../../../artifacts/api-server/src/lib/strata/directRoundingReviewEvidence.ts';
import {heldCashQueueHost} from './heldCashQueueHost.ts';
import {heldCashHost,pin,type CashPin} from './heldCashHost.ts';
import type {IssuerScope} from '../../../artifacts/api-server/src/direct-review/config.ts';
import {reviewApp} from '../../../artifacts/api-server/src/direct-review/service.ts';
import * as auth from '../../../artifacts/api-server/src/lib/strata/supabaseAuth.ts';
import {connectHeldOwnerActions,verifyInstallation,type Host} from './heldOwnerGate.ts';

// The run gate's null decision is a READ COMMITTED custody proof. A held
// resolver uses SERIALIZABLE. Neither preflight issues or records a decision.
async function verifyCustody(c:PoolClient,scope:IssuerScope,p?:CashPin){
 const r=await c.query(`SELECT private.strata_direct_run_gate_v2(
  $1::uuid,$2::jsonb,NULL::uuid,NULL::text,NULL::text) AS result`,
  [scope.custodyId,JSON.stringify(scope.binding)]);
 const current=r.rows[0]?.result,e=current?.evidence,now=Date.now();
 if(r.rows.length!==1||e?.kind!=='DIRECT_ACCOUNT_OWNER_PREVIEW_V1'||!isDigest(current.previewDigest)||
    !Number.isSafeInteger(current.ms)||e.custodyId!==scope.custodyId||
    !isDeepStrictEqual(e.serviceBinding,scope.binding)||!isUser(e.owner)||!isAccount(e.accountId)||
    !isDigest(e.executionFingerprint)||!isDigest(e.verificationFingerprint)||
    (p&&(e.owner!==p.owner||e.accountId!==p.account||e.executionFingerprint!==p.executionFingerprint))||e.subaccount!==1||e.exchangeIndex!==2||
    !isUser(e.provider)||!isUser(e.connection)||!Number.isSafeInteger(e.previousGeneration)||
    !Number.isSafeInteger(e.previewUntilMs)||Math.max(now,current.ms)>=e.previewUntilMs||
    !Number.isSafeInteger(e.evidenceValidUntilMs)||(p&&p.validUntil>e.evidenceValidUntilMs)||
    Math.max(now,current.ms)>=(p?.validUntil??e.evidenceValidUntilMs)||!matchesDiagnostic(retainedDiagnostic,e,current.ms))
   throw Error('private_held_custody_unverified');
 return {owner:e.owner as string,account:e.accountId as string};
}

// The independent enrollment authority must approve this exact immutable
// owner, release, certificate pair and validity window on every preflight.
export async function createHeldReviewApp(db:Pool,p:CashPin,publishableKey:string,
 approved:(c:PoolClient,enrollment:CashPin)=>Promise<boolean>,open:(deadline:number)=>Promise<TLSSocket>){
 pin(p);
 if(typeof approved!=='function'||typeof open!=='function')throw Error('private_held_host_unavailable');
 return mount(db,p.scope,publishableKey,()=>heldCashHost(p,async c=>await approved(c,p)===true,open),p);
}

// This entry receives only the restricted issuer pool. Resolve identity from
// the commissioned, read-only run gate in this same deployment. No certificate,
// exchange credential, owner id or service endpoint comes from the browser.
export function createQueuedReviewApp(db:Pool,scope:IssuerScope,publishableKey:string){
 if(process.env.STRATA_DIRECT_HELD_CASH_ENABLED!=='true'||!Object.isFrozen(scope)||!Object.isFrozen(scope.binding)||
    !isUser(scope.custodyId)||process.env.STRATA_DIRECT_CHAMPION_IOC_V2_SHA!==scope.binding.issuerRevision||
    process.env.STRATA_DIRECT_OWNER_RUN_SHA!==scope.binding.issuerRevision)
    throw Error('private_held_queue_unavailable');
 return mount(db,scope,publishableKey,()=>heldCashQueueHost(db,scope));
}
async function mount(db:Pool,scope:IssuerScope,publishableKey:string,make:()=>Host,p?:CashPin){
 const b=scope.binding;
 if(BUILD_PROVENANCE?.dirty!==false||BUILD_PROVENANCE.provenance!=='git-at-build'||BUILD_PROVENANCE.executionAuthority!=='NONE'||
    !/^[a-f0-9]{40}$/.test(BUILD_PROVENANCE.tree??'')||b.issuerRevision!==BUILD_PROVENANCE.revision||
    b.issuerSourceDigest!==BUILD_PROVENANCE.sourceSha256||process.env.RAILWAY_GIT_BRANCH!=='main'||
    b.issuerRevision!==process.env.RAILWAY_GIT_COMMIT_SHA||b.issuerRevision!==process.env.STRATA_DIRECT_HELD_CASH_SHA||
    b.authIssuer!==stagedService.authIssuer||b.projectId!==stagedService.projectId||
    b.environmentId!==stagedService.environmentId||b.serviceId!==stagedService.serviceId||
    b.projectId!==process.env.RAILWAY_PROJECT_ID||b.environmentId!==process.env.RAILWAY_ENVIRONMENT_ID||
    b.serviceId!==process.env.RAILWAY_SERVICE_ID||process.env.NODE_ENV!=='production'||
    process.env.STRATA_DIRECT_OWNER_REVIEW_ENABLED!=='true'||!scope.runMode||scope.binding.mode!=='OWNER_ONLY'||!publishableKey||
    process.env.STRATA_DIRECT_REVIEW_CUSTODY_ID!==scope.custodyId||process.env.NODE_TLS_REJECT_UNAUTHORIZED==='0'||
    ['DATABASE_URL','V13_DISPOSABLE_DATABASE_URL','SUPABASE_SERVICE_ROLE_KEY','PGPASSWORD','KALSHI_PRIVATE_KEY','KALSHI_API_KEY_ID']
     .some(k=>process.env[k]!==undefined)||
    ['LIVE_EXECUTION_ENABLED','V13_PRODUCTION_EXECUTION_ENABLED','FORWARD_TEST_PRODUCTION_WORKER_ENABLED']
     .some(k=>process.env[k]!==undefined&&process.env[k]!=='false')||
    !Object.isFrozen(b.diagnostic)||!isDeepStrictEqual(b.diagnostic,retainedDiagnostic)||b.documentationPolicyDigest!==policyDigest)
   throw Error('private_held_host_unavailable');
 const host=make();
 // Never advertise a stake editor on the old installation. All requests repeat
 // the installation checks on their own caller and transaction, including save.
 const guarded:Host=Object.freeze({
  approved:async(c:Parameters<Host["approved"]>[0],s:Parameters<Host["approved"]>[1])=>
   b.issuerRevision===process.env.STRATA_DIRECT_HELD_CASH_SHA&&await checkIssuerRoles(c,true,true)&&await host.approved(c,s),
  ...(host.waitForQueue?{waitForQueue:host.waitForQueue.bind(host)}:{}),
  refresh:host.refresh.bind(host),refreshPreview:host.refreshPreview.bind(host),
 });
 const conn=await db.connect();
 let clean=false;
 try{
  await conn.query('BEGIN ISOLATION LEVEL READ COMMITTED READ ONLY');
  await verifyInstallation(conn,scope,guarded);
  const bound=await verifyCustody(conn,scope,p);
  await conn.query('ROLLBACK');
  await conn.query('BEGIN ISOLATION LEVEL SERIALIZABLE READ ONLY');
  await verifyInstallation(conn,scope,guarded);
  const resolved=await conn.query(`SELECT private.strata_held_stake_gate_v1(
    $1::uuid,$2::jsonb,$3::uuid,NULL::text,'{"action":"resolve"}'::jsonb) AS result`,
    [scope.custodyId,JSON.stringify(b),bound.owner]);
  const row=resolved.rows[0]?.result;
  if(resolved.rows.length!==1||row?.owner!==bound.owner||row.account!==bound.account||
    !Number.isSafeInteger(row.revision)||row.revision<1)throw Error('private_held_account_unverified');
  await conn.query('ROLLBACK');
  if(p)pin(p);
  clean=true;
 }finally{conn.release(!clean)}
 const origin=new URL(scope.binding.authIssuer).origin;
 const keys=auth.remoteJwks(origin);
 const endpoints=connectHeldOwnerActions(db,scope,keys,auth,guarded);
 // The ordinary run authorizer checks object identity against its own
 // bundled diagnostic. Reuse that reference after exact structural equality.
 const local=Object.freeze({...scope,binding:Object.freeze({...b,diagnostic:retainedDiagnostic})});
 return reviewApp(db,local,keys,publishableKey,undefined,endpoints);
}
