// No listener or registration. The reviewed private host supplies its own
// Supabase verifier, trusted key set, account resolver and shared issuer.
// Mount only after express.json({limit:"4kb",strict:true,inflate:false}).
import type { RequestHandler } from 'express';
import type { JWTVerifyGetKey } from 'jose';
import type { IssuerScope } from '../../../artifacts/api-server/src/direct-review/config.ts';
import type { Session, heldStakeIssuer } from './heldStakeIssue.ts';

type Auth = Pick<typeof import('../../../artifacts/api-server/src/lib/strata/supabaseAuth.ts'),
  'verifySupabaseAccessToken'|'createStrataAccess'|'authenticatedArmSession'>;
type Issuer = ReturnType<typeof heldStakeIssuer>;
type Resolve = (subject:string, custodyId:string)=>Promise<Row|null>;
type Action = 'current'|'preview'|'confirm';
type Row = Record<string,unknown>;
const closed = Object.freeze({executionAuthority:'NONE',releaseAuthorized:false,tradingAuthorized:false});
const exact = 'strata-cash-all-in-no-loss-v1';
const confirmation = 'APPROVE_CHAMPION_CEILING_V2_WITH_HOLD';
const modelConsent = 'BIND_SAME_HISTORICAL_FEE_SOURCE_TO_CHAMPION_POLICY_V1';
const stakeConsent = 'APPROVE_HELD_CHAMPION_CASH_ALL_IN_V1';
const uuid = (s:unknown):s is string=>typeof s==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(s);
const digest = (s:unknown):s is string=>typeof s==='string'&&/^[0-9a-f]{64}$/.test(s);
const cents = (v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=500&&v<=2500000;
function check(ok:unknown):asserts ok { if(!ok)throw Error('held_owner_action_refused'); }
function fields(value:unknown,names:string):asserts value is Row {
  check(value&&typeof value==='object'&&Object.getPrototypeOf(value)===Object.prototype);
  const keys=names?names.split(','):[];
  check(Reflect.ownKeys(value).length===keys.length&&keys.every(k=>{
    const d=Object.getOwnPropertyDescriptor(value,k);
    return d?.enumerable===true&&Object.hasOwn(d,'value');
  }));
}

// Copy validated scalar fields before any asynchronous identity or account lookup.
// Neither request can nominate a principal, account, release, signer or fee source.
function read(action:Action,b:unknown) {
  if(action==='current'){
    fields(b,'');
    return Object.freeze({});
  }
  if(action==='preview'){
    fields(b,'configuredStakeCents,revision,policyConfirmation,presetSelection');
    const {configuredStakeCents,revision,policyConfirmation,presetSelection:s}=b;
    fields(s,'presetId,presetRevision,capitalBudgetCents');
    check(cents(configuredStakeCents)&&typeof revision==='number'&&Number.isSafeInteger(revision)&&
      revision>0&&revision<2147483647&&policyConfirmation==='I_APPROVE_MY_OWN_STAKE_RISK_POLICY_REVISION'&&
      s.presetId===exact&&s.presetRevision===1&&s.capitalBudgetCents===configuredStakeCents);
    return Object.freeze({configuredStakeCents,revision,policyConfirmation,
      presetSelection:Object.freeze({presetId:s.presetId,presetRevision:s.presetRevision,capitalBudgetCents:s.capitalBudgetCents})});
  }
  fields(b,'previewDigest,confirmation,modelConsent,stakeConsent');
  check(digest(b.previewDigest)&&b.confirmation===confirmation&&b.modelConsent===modelConsent&&b.stakeConsent===stakeConsent);
  return Object.freeze({previewDigest:b.previewDigest,confirmation:b.confirmation,modelConsent:b.modelConsent,stakeConsent:b.stakeConsent});
}

// The private gate's pre-commit preflight must call this in the same verified
// request context. It fails if the session closes during evidence collection.
export function assertHeldOwnerSession(auth:Pick<Auth,'authenticatedArmSession'>,s:Session){
  const now=auth.authenticatedArmSession(s.subject);
  check(s.aal==='aal2'&&digest(s.sessionDigest)&&s.sessionDigest===now.digest&&
    Number.isSafeInteger(s.expiresMs)&&s.expiresMs===now.expires&&s.expiresMs>Date.now());
}

function publicCurrent(row:Row,s:Session){
  const {amount,capital,revision,preset}=row;
  check(row.owner===s.subject&&row.account===s.account&&cents(amount)&&cents(capital)&&
    ((preset===exact&&capital===amount)||
     (preset==='strata-fixed-15-no-loss-cap-v1'&&amount===1500&&capital===4500))&&
    typeof revision==='number'&&Number.isSafeInteger(revision)&&revision>0&&revision<2147483647);
  return Object.freeze({ok:true,...closed,recorded:false,ownerUserId:s.subject,
    executionAccountId:s.account,configuredStakeCents:amount,riskCapitalCents:capital,stakeRevision:revision});
}
function publicPreview(p:Awaited<ReturnType<Issuer['preview']>>,s:Session){
  check(p.releaseAuthorized===false&&p.tradingAuthorized===false&&p.selectedId===exact&&p.savedId===exact&&
    p.confirmation===confirmation&&p.modelConsent===modelConsent&&p.stakeConsent===stakeConsent&&
    digest(p.previewDigest)&&Number.isSafeInteger(p.expires)&&p.expires>Date.now()&&p.expires<=s.expiresMs&&
    cents(p.amount)&&p.amount===p.capitalCents&&p.amount===p.allInCents&&p.allocationPercent===100&&
    p.includesFees===true&&p.hold==='HOLD_TO_SETTLEMENT_V1'&&p.scoutCents===52&&p.confirmCents===53&&
    p.historicalSourceAuthenticityVerified===false&&p.publicationKnownCurrent===false&&p.marketFeeCheckRequired===true);
  return Object.freeze({ok:true,...closed,recorded:false,ownerUserId:s.subject,executionAccountId:s.account,previewDigest:p.previewDigest,expires:p.expires,
    previous:p.previous,amount:p.amount,revision:p.revision,presetId:p.selectedId,presetRevision:p.presetRevision,
    allocationPercent:p.allocationPercent,includesFees:p.includesFees,capitalCents:p.capitalCents,allInCents:p.allInCents,
    hold:p.hold,scoutCents:p.scoutCents,confirmCents:p.confirmCents,lossHistoryCutoff:p.lossHistoryCutoff,
    maxOpenPositions:p.maxOpenPositions,feeSource:p.feeSource,feeMode:p.feeMode,feeFormula:p.feeFormula,
    historicalSourceAuthenticityVerified:false,publicationKnownCurrent:false,publicationMonitor:p.publicationMonitor,
    marketFeeCheckRequired:true,confirmation,modelConsent,stakeConsent});
}
function publicReceipt(r:Awaited<ReturnType<Issuer['confirm']>>,s:Session){
  const v=r.view;
  check(r.recorded===true&&!r.releaseAuthorized&&!r.tradingAuthorized&&v.ownerUserId===s.subject&&
    v.executionAccountId===s.account&&v.executionAccountExists===true&&v.policyApproved===true&&
    digest(v.policyHash)&&v.policyHash===r.policyHash&&cents(r.amount)&&v.configuredStakeCents===r.amount&&
    v.riskCapitalCents===r.amount&&v.approvedMaxEntryStakeCents===r.amount&&v.approvedMaxEntryAllInCents===r.amount&&
    r.presetId===exact&&v.riskPresetId===exact&&v.riskPresetRevision===1&&
    Number.isSafeInteger(r.revision)&&r.revision>=2&&v.stakeRevision===r.revision);
  // Return only the persisted wallet fields. No bearer, session digest, service
  // identity, evidence, account credentials or internal policy object.
  const view=Object.freeze({ownerUserId:v.ownerUserId,executionAccountId:v.executionAccountId,executionAccountExists:v.executionAccountExists,
    configuredStakeCents:v.configuredStakeCents,riskCapitalCents:v.riskCapitalCents,riskPresetId:v.riskPresetId,
    riskPresetRevision:v.riskPresetRevision,stakeRevision:v.stakeRevision,policyApproved:v.policyApproved,
    // Already matched to the committed policy above and visible to this owner in the bot catalog.
    policyHash:v.policyHash,
    policyVersion:v.policyVersion,approvedMaxEntryStakeCents:v.approvedMaxEntryStakeCents,
    approvedMaxEntryAllInCents:v.approvedMaxEntryAllInCents});
  return Object.freeze({ok:true,...closed,recorded:true,view});
}

export function privateHeldOwnerActions(scope:IssuerScope,keys:JWTVerifyGetKey,resolveAccount:Resolve,issuer:Issuer,auth:Auth,
  waitForQueue?:(s:Session)=>Promise<void>){
  const {authIssuer,issuerRevision:sha,issuerSourceDigest:issuerDigest}=scope.binding;
  const custody=scope.custodyId;
  check(scope.runMode===true&&scope.binding.mode==='OWNER_ONLY'&&uuid(custody)&&
    /^https:\/\/[a-z0-9]{20}\.supabase\.co\/auth\/v1$/.test(authIssuer)&&
    /^[a-f0-9]{40}$/.test(sha)&&digest(issuerDigest));
  const origin=new URL(authIssuer).origin;
  const verifyScope=()=>check(scope.binding.authIssuer===authIssuer&&scope.binding.mode==='OWNER_ONLY'&&
    scope.runMode===true&&scope.custodyId===custody&&scope.binding.issuerRevision===sha&&scope.binding.issuerSourceDigest===issuerDigest);
  // Use the existing WeakMap-backed AAL2 request context. The production
  // verifier alone associates a specific bearer with an authenticated session.
  const access=auth.createStrataAccess({
    verifyToken:async token=>{
      const identity=await auth.verifySupabaseAccessToken(token,{supabaseUrl:origin,keys});
      check(identity.issuer===authIssuer&&identity.audience==='authenticated'&&identity.aal==='aal2'&&uuid(identity.subject));
      return identity;
    },
    roleOf:async()=>null,
  });
  function route(action:Action){
    const path='/rounding/direct/owner/held-stake/'+action;
    const bodies=new WeakMap<object,ReturnType<typeof read>>();
    const boundary:RequestHandler=(req,res,next)=>{
      res.set('Cache-Control','private, no-store');
      try{
        const host=req.get('host'),port=req.socket.localPort;
        check(req.method==='POST'&&req.originalUrl===path&&req.is('application/json')&&
          req.socket.remoteAddress==='127.0.0.1'&&req.socket.localAddress==='127.0.0.1'&&
          typeof port==='number'&&Number.isInteger(port)&&port>0&&port<=65535&&host==='127.0.0.1:'+port&&
          req.get('origin')==='http://'+host&&/^Bearer [^\s,]+$/i.test(req.get('authorization')??'')&&
          !Object.keys(req.headersDistinct).some(h=>/^(?:forwarded$|x-forwarded-|x-real-ip$)/i.test(h))&&
          ['host','origin','authorization','content-type'].every(h=>req.headersDistinct[h]?.length===1));
        bodies.set(req,read(action,req.body));
      }catch{res.status(403).json({ok:false,...closed,reason:'held_owner_request_refused'});return}
      next();
    };
    const handle:RequestHandler=async(req,res)=>{
      let confirming=false;
      try{
        verifyScope();
        const subject=res.locals.strata.subject;
        const input=bodies.get(req);bodies.delete(req);
        check(input&&uuid(subject));
        const current=auth.authenticatedArmSession(subject);
        const row=await resolveAccount(subject,custody);
        check(row&&row.owner===subject);
        const {account}=row;
        check(typeof account==='string'&&/^strata-account-[0-9a-f]{24}$/.test(account));
        const s:Session=Object.freeze({subject,aal:'aal2',sessionDigest:current.digest,expiresMs:current.expires,
          account,sha,custody,issuerDigest});
        verifyScope();assertHeldOwnerSession(auth,s);
        if(action!=='current'&&waitForQueue){
          // The offer, session and submitted body remain unchanged. The
          // issuer checks the original expiry after this wait, before signing.
          await waitForQueue(s);
          verifyScope();assertHeldOwnerSession(auth,s);
          check(!req.aborted&&!res.destroyed&&!res.writableEnded&&!res.headersSent);
        }
        confirming=action==='confirm';
        const result=action==='current'?publicCurrent(row,s):action==='preview'?publicPreview(await issuer.preview(s,input),s):publicReceipt(await issuer.confirm(s,input),s);
        verifyScope();assertHeldOwnerSession(auth,s);
        res.status(200).json(result);
      }catch(error){
        if(res.headersSent||res.destroyed||res.writableEnded)return;
        const uncertain=confirming&&!(error instanceof Error&&error.message==='held_stake_refused');
        res.status(uncertain?503:403).json(uncertain?
          {ok:false,...closed,recorded:null,uncertain:true,commitOutcome:'UNKNOWN',reason:'read_back_before_retry'}:
          {ok:false,...closed,recorded:false,reason:'held_owner_action_refused'});
      }
    };
    return Object.freeze({path,handlers:Object.freeze([boundary,access.requireUser,handle])});
  }
  return Object.freeze({current:route('current'),preview:route('preview'),confirm:route('confirm')});
}
