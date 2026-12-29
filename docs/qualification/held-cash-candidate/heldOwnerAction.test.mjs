// Synthetic request boundary only. No listener, network, wallet, order or database.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {connectHeldOwnerActions} from './heldOwnerGate.ts';
import {retainedDiagnostic,policyDigest} from '../../../artifacts/api-server/src/lib/strata/directRoundingReviewEvidence.ts';
import {privateHeldOwnerActions,assertHeldOwnerSession} from './heldOwnerAction.ts';
import {heldStakeIssuer} from './heldStakeIssue.ts';

const exact='strata-cash-all-in-no-loss-v1';
const request=()=>({configuredStakeCents:2000,revision:3,policyConfirmation:'I_APPROVE_MY_OWN_STAKE_RISK_POLICY_REVISION',
  presetSelection:{presetId:exact,presetRevision:1,capitalBudgetCents:2000}});
const consent=({confirmation,modelConsent,stakeConsent,previewDigest})=>({confirmation,modelConsent,stakeConsent,previewDigest});
const host='127.0.0.1:8080';
const sample='synthetic-opaque-bearer';
function setup(build,waitForQueue){
  const subject=randomUUID(),account='strata-account-'+'c'.repeat(24);
  const binding={authIssuer:'https://'+'x'.repeat(20)+'.supabase.co/auth/v1',mode:'OWNER_ONLY',
    documentationPolicyDigest:policyDigest,diagnostic:retainedDiagnostic,issuerRevision:'a'.repeat(40),issuerSourceDigest:'b'.repeat(64)};
  const scope={runMode:true,custodyId:randomUUID(),binding};
  const keys=()=>{throw Error('unexpected live key lookup')};
  const live={digest:'d'.repeat(64),expires:Date.now()+60000};
  const identity={subject,issuer:binding.authIssuer,audience:'authenticated',aal:'aal2'};
  const flags={},counts={verify:0,resolve:0,preview:0,confirm:0};
  // A request double for the production Supabase middleware API. This does
  // not verify a real token. The host must use the actual supabaseAuth module.
  const auth={
    async verifySupabaseAccessToken(token,opts){
      counts.verify++;
      assert.equal(opts.keys,keys);assert.equal(opts.supabaseUrl,new URL(binding.authIssuer).origin);
      if(token!==sample||flags.failVerify)throw Error('sensitive issuer error');
      return identity;
    },
    createStrataAccess({verifyToken,roleOf}){
      return {requireUser:async(req,res,next)=>{
        try{
          const who=await verifyToken(req.get('authorization').slice(7));
          assert.equal(await roleOf(who.subject),null);
          res.locals.strata={subject:who.subject};
        }catch{return res.status(401).json({error:'Unauthorized'})}
        next();
      }};
    },
    authenticatedArmSession(owner){
      if(flags.closed||owner!==subject)throw Error('no active session');
      return {...live};
    },
  };
  async function resolve(owner,custody){
    counts.resolve++;assert.equal(owner,subject);assert.equal(custody,scope.custodyId);
    flags.duringLookup?.();return flags.missingAccount?null:{account,owner:subject,amount:1500,capital:4500,revision:3,
      preset:'strata-fixed-15-no-loss-cap-v1',...flags.current};
  }
  let pending;
  const issuer={
    async preview(s,input){
      counts.preview++;assert.ok(Object.isFrozen(s)&&Object.isFrozen(input)&&Object.isFrozen(input.presetSelection));
      assert.deepEqual(input,request());
      assert.deepEqual(s,{subject,account,aal:'aal2',sessionDigest:live.digest,expiresMs:live.expires,
        custody:scope.custodyId,sha:binding.issuerRevision,issuerDigest:binding.issuerSourceDigest});
      pending=s;
      return Object.freeze({previewDigest:'f'.repeat(64),expires:Date.now()+3000,previous:1500,amount:2000,revision:3,
        presetRevision:1,selectedId:exact,savedId:exact,allocationPercent:100,allInCents:2000,capitalCents:2000,
        includesFees:true,hold:'HOLD_TO_SETTLEMENT_V1',scoutCents:52,confirmCents:53,lossHistoryCutoff:false,
        maxOpenPositions:1,marketFeeCheckRequired:true,feeSource:'e'.repeat(64),feeMode:'OWNER_ATTESTED_HISTORICAL_BASELINE',
        feeFormula:'standard-quadratic-0.07-v1',historicalSourceAuthenticityVerified:false,publicationKnownCurrent:false,
        publicationMonitor:'never_checked',confirmation:'APPROVE_CHAMPION_CEILING_V2_WITH_HOLD',
        modelConsent:'BIND_SAME_HISTORICAL_FEE_SOURCE_TO_CHAMPION_POLICY_V1',stakeConsent:'APPROVE_HELD_CHAMPION_CASH_ALL_IN_V1',
        tradingAuthorized:false,releaseAuthorized:false,privateFields:{session:live.digest,bearer:sample},...flags.preview});
    },
    async confirm(s,input){
      counts.confirm++;assert.ok(Object.isFrozen(input));assertHeldOwnerSession(auth,s);
      if(!pending||pending.sessionDigest!==s.sessionDigest||input.previewDigest!=='f'.repeat(64))throw Error('held_stake_refused');
      pending=null;
      if(flags.lost)throw Error('held_commit_unknown_read_back_before_retry');
      if(flags.closeAfter)flags.closed=true;
      return {recorded:true,amount:2000,presetId:exact,revision:4,policyHash:'9'.repeat(64),
        releaseAuthorized:false,tradingAuthorized:false,sessionDigest:live.digest,
        view:{ownerUserId:subject,executionAccountId:account,executionAccountExists:true,configuredStakeCents:2000,
          riskCapitalCents:2000,riskPresetId:exact,riskPresetRevision:1,stakeRevision:4,policyApproved:true,policyVersion:9,
          policyHash:'9'.repeat(64),approvedMaxEntryStakeCents:2000,approvedMaxEntryAllInCents:2000,raw:sample,...flags.view}};
    },
  };
  const routes=build?build({scope,keys,auth,account}):privateHeldOwnerActions(scope,keys,resolve,issuer,auth,waitForQueue);
  async function dispatch(action,body,mutate=()=>{}){
    const {path,handlers}=routes[action];
    const headersDistinct={host:[host],origin:['http://'+host],authorization:['Bearer '+sample],'content-type':['application/json']};
    const req={method:'POST',originalUrl:path,body,headersDistinct,
      socket:{remoteAddress:'127.0.0.1',localAddress:'127.0.0.1',localPort:8080},
      get:k=>headersDistinct[k]?.[0],is:t=>headersDistinct['content-type']?.[0]===t};
    const res={locals:{},set(k,v){this[k]=v},status(code){this.code=code;return this},json(data){this.data=data}};
    mutate(req);
    for(const h of handlers){
      let pass=false;
      await h(req,res,()=>{pass=true});
      if(!pass)break;
    }
    assert.equal(res['Cache-Control'],'private, no-store');
    const json=JSON.stringify(res.data);
    for(const privateValue of [sample,scope.custodyId,live.digest,binding.issuerSourceDigest,'sensitive issuer error'])
      assert.equal(json.includes(privateValue),false);
    return res;
  }
  return {dispatch,routes,auth,subject,account,keys,issuer,resolve,scope,flags,counts,live,identity};
}

test('only the confirmed owner receipt exposes the exact persisted policy fingerprint',async()=>{
  const {dispatch,subject,account}=setup();
  const initial=await dispatch('current',{});
  const p=await dispatch('preview',request());
  assert.equal(initial.code,200);
  assert.equal(p.code,200);
  for(const row of [initial.data,p.data])assert.equal(Object.hasOwn(row,'policyHash'),false);
  const c=await dispatch('confirm',consent(p.data));
  assert.equal(c.code,200);
  assert.equal(c.data.view.ownerUserId,subject);
  assert.equal(c.data.view.executionAccountId,account);
  assert.equal(c.data.view.policyHash,'9'.repeat(64));
  assert.equal(c.data.view.policyVersion,9);
  assert.equal(c.data.view.stakeRevision,4);
  assert.equal(c.data.executionAuthority,'NONE');
  assert.equal(c.data.tradingAuthorized,false);
  assert.equal(c.data.releaseAuthorized,false);
  for(const k of ['raw','sessionDigest','policy','credential','serviceBinding'])assert.equal(Object.hasOwn(c.data.view,k),false);
});

test('missing, malformed or changed persisted fingerprints never produce a matching receipt',async()=>{
  for(const policyHash of [null,'bad','8'.repeat(64)]){
    const {dispatch,flags,counts}=setup();
    const p=await dispatch('preview',request());
    flags.view={policyHash};
    const c=await dispatch('confirm',consent(p.data));
    assert.equal(c.code,503);
    assert.equal(c.data.uncertain,true);
    assert.equal(c.data.recorded,null);
    assert.equal(Object.hasOwn(c.data,'view'),false);
    assert.equal(counts.confirm,1);
  }
});

test('one immutable exact $20 preview and a separate confirmation, session verified twice',async()=>{
  const {routes,dispatch,counts,flags}=setup();
  assert.equal(routes.preview.path,'/rounding/direct/owner/held-stake/preview');
  assert.equal(routes.confirm.path,'/rounding/direct/owner/held-stake/confirm');
  const body=request();
  flags.duringLookup=()=>{body.configuredStakeCents=1500;body.presetSelection.capitalBudgetCents=1500};
  const p=await dispatch('preview',body);
  assert.equal(p.code,200);assert.equal(p.data.allInCents,2000);assert.equal(p.data.recorded,false);
  assert.equal(p.data.marketFeeCheckRequired,true);assert.equal(p.data.historicalSourceAuthenticityVerified,false);
  assert.equal(counts.confirm,0);assert.ok(Object.isFrozen(p.data));
  const c=await dispatch('confirm',consent(p.data));
  assert.equal(c.code,200);assert.equal(c.data.view.configuredStakeCents,2000);assert.equal(c.data.view.stakeRevision,4);
  assert.equal(c.data.view.riskPresetId,exact);assert.ok(Object.isFrozen(c.data.view));
  for(const {data} of [p,c]){
    assert.equal(data.tradingAuthorized,false);assert.equal(data.releaseAuthorized,false);assert.equal(data.executionAuthority,'NONE');
  }
  assert.deepEqual(counts,{verify:2,resolve:2,preview:1,confirm:1});
  assert.equal((await dispatch('confirm',consent(p.data))).code,403);
});
test('reject non-loopback, forwarded, ambiguous, cross-origin and non-JSON requests before authentication',async()=>{
  const {dispatch,counts}=setup();
  for(const change of [r=>r.method='GET',r=>r.originalUrl+='?foo',r=>r.socket.remoteAddress='192.0.2.2',
    r=>r.socket.localAddress='192.0.2.4',r=>r.socket.localPort=81,r=>r.headersDistinct.origin=['https://example.invalid'],
    r=>r.headersDistinct['x-forwarded-host']=[host],r=>r.headersDistinct.forwarded=['for=127.0.0.1'],
    r=>r.headersDistinct.host.push(host),r=>r.headersDistinct.authorization.push('Bearer other'),
    r=>r.headersDistinct.authorization=['Bearer x,y'],r=>r.headersDistinct['content-type']=['text/plain']]){
    assert.equal((await dispatch('preview',request(),change)).code,403);
  }
  assert.equal(counts.verify,0);
});
test('strict wallet and consent fields with no browser scope, amount edits or silent preset changes',async()=>{
  const {dispatch,counts}=setup();
  for(const delta of [{accountId:randomUUID()},{owner:randomUUID()},{sha:'a'.repeat(40)},{configuredStakeCents:2000.5},
    {revision:0},{revision:'3'},{policyConfirmation:'approve'},
    ...[{capitalBudgetCents:4500},{presetRevision:2},{presetId:'strata-cash-all-in-allocation-100pct-v1'},{extra:1}]
      .map(d=>({presetSelection:{...request().presetSelection,...d}}))]){
    assert.equal((await dispatch('preview',{...request(),...delta})).code,403);
  }
  const p=(await dispatch('preview',request())).data;
  for(const delta of [{previewDigest:'no'},{stakeConsent:''},{modelConsent:''},{confirmation:''},{amount:3000},{sessionDigest:'d'.repeat(64)}]){
    assert.equal((await dispatch('confirm',{...consent(p),...delta})).code,403);
  }
  assert.equal(counts.confirm,0);assert.equal(counts.preview,1);
});
test('refuse issuer, audience, AAL, closed or changed sessions and absent server account',async()=>{
  for(const change of [x=>x.identity.issuer='https://other.invalid/auth/v1',x=>x.identity.aal='aal1',
    x=>x.identity.audience='other',x=>x.flags.failVerify=true,x=>x.flags.closed=true,x=>x.live.expires=Date.now()-1,
    x=>x.flags.missingAccount=true,x=>x.flags.duringLookup=()=>x.live.digest='1'.repeat(64),
    x=>x.flags.duringLookup=()=>x.scope.binding.issuerRevision='e'.repeat(40)]){
    const x=setup();change(x);const p=await x.dispatch('preview',request());
    assert.ok([401,403].includes(p.code));assert.equal(x.counts.preview,0);
  }
  const x=setup();const p=await x.dispatch('preview',request());x.live.digest='2'.repeat(64);
  assert.equal((await x.dispatch('confirm',consent(p.data))).code,403);
});
test('uncertain commit, lost session or wrong readback never returns success or retries',async()=>{
  for(const delta of [{lost:true},{closeAfter:true},{view:{ownerUserId:randomUUID()}},{view:{configuredStakeCents:1500}}]){
    const {dispatch,flags,counts}=setup();const p=await dispatch('preview',request());Object.assign(flags,delta);
    const c=await dispatch('confirm',consent(p.data));
    assert.equal(c.code,503);assert.equal(c.data.uncertain,true);assert.equal(c.data.recorded,null);
    assert.equal(c.data.reason,'read_back_before_retry');assert.equal(counts.confirm,1);
  }
});
test('queue wait precedes signing for both actions, never blocks readback and rechecks session and disconnect',async()=>{
 for(const fault of ['ok','expired','replaced','disconnect','queue']){
  let waits=0,req;
  const x=setup(undefined,async s=>{
   assert.equal(s.subject,x.subject);assert.equal(s.account,x.account);
   assert.equal(x.counts.confirm,0);
   if(++waits===2){
    if(fault==='expired')x.live.expires=Date.now()-1;
    if(fault==='replaced')x.live.digest='3'.repeat(64);
    if(fault==='disconnect')req.aborted=true;
    if(fault==='queue')throw Error('held_cash_queue_unavailable');
   }
  });
  assert.equal((await x.dispatch('current',{})).code,200);
  assert.equal(waits,0);
  const p=await x.dispatch('preview',request());assert.equal(p.code,200);
  assert.equal(waits,1);
  const result=await x.dispatch('confirm',consent(p.data),r=>{req=r});
  assert.equal(waits,2);
  assert.equal(result.code,fault==='ok'?200:403);
  assert.equal(result.data.recorded,fault==='ok');
  assert.equal(x.counts.confirm,fault==='ok'?1:0);
 }
});

test('production issuer rejects confirmation without a matching preview before accessing the database',async()=>{
  const x=setup();
  const unavailable=()=>{throw Error('unexpected database call')};
  const real=heldStakeIssuer({snapshot:unavailable,refresh:unavailable,serializable:unavailable});
  x.issuer.confirm=real.confirm;
  const c=await x.dispatch('confirm',consent((await x.dispatch('preview',request())).data));
  assert.equal(c.code,403);assert.equal(c.data.recorded,false);
});

test('a green service or a login alone cannot authorize a save',async()=>{
 for(const missing of ['installation','approval','account','diagnostic']){
  const trace=[];
  const {dispatch}=setup(({scope,keys,auth,account})=>{
   const c={release(){trace.push('release')},query:async(sql,params)=>{
    if(sql.includes('pg_catalog.pg_proc')){
     trace.push('installation');
     const actual=['heldStakeIssue.fragment.sql','run-binding.fragment.sql'].map(name=>
        createHash('sha256').update(readFileSync(new URL('./'+name,import.meta.url))).digest('hex'));
     assert.deepEqual(params,actual);
     return {rows:[{valid:missing!=='installation'}]};
    }
    if(sql.includes('session_user='))return {rows:[{valid:true}]};
    if(sql.includes('strata_held_stake_gate_v1')){
     const {action}=JSON.parse(params[4]);trace.push(action);
     if(action==='resolve')return {rows:[{result:missing==='account'?null:{account,owner:params[2]}}]};
     if(action==='snapshot')return {rows:[{result:{policy:{},route:{verification:'x'},now:Date.now()}}]};
     throw Error('unexpected write');
    }
    trace.push(sql.split(' ')[0]);return {rows:[]};
   }};
   const host={
    approved:async()=>{trace.push('approval');return missing!=='approval'},
    refreshPreview:async()=>{trace.push('read')},
    refresh:async()=>{trace.push('confirm');throw Error('unexpected confirm')},
   };
   return connectHeldOwnerActions({connect:async()=>c},scope,keys,auth,host);
  });
  const response=await dispatch('preview',request());
  assert.equal(response.code,403);assert.equal(response.data.recorded,false);
  assert.deepEqual(trace.slice(-2),['ROLLBACK','release']);
  assert.equal(trace.includes('read'),missing==='diagnostic');
  assert.equal(trace.includes('snapshot'),missing==='diagnostic');
  assert.equal(trace.includes('resolve'),['account','diagnostic'].includes(missing));
  assert.equal(trace.includes('approve')||trace.includes('confirm')||trace.includes('COMMIT'),false);
 }
});

test('read saved stake after MFA without a client owner, preview, signer or write',async()=>{
 const {dispatch,subject,account,flags,counts}=setup();
 for(const b of [null,[],{subject},{account},{revision:4},{approved:true}])
   assert.equal((await dispatch('current',b)).code,403);
 assert.equal(counts.resolve,0);
 const first=await dispatch('current',{});
 assert.equal(first.code,200);
 assert.deepEqual(first.data,{ok:true,ownerUserId:subject,executionAccountId:account,configuredStakeCents:1500,
   riskCapitalCents:4500,stakeRevision:3,recorded:false,executionAuthority:'NONE',releaseAuthorized:false,tradingAuthorized:false});
 flags.current={amount:2000,capital:2000,preset:exact,revision:4};
 const changed=await dispatch('current',{});
 assert.equal(changed.code,200);assert.equal(changed.data.stakeRevision,4);
 for(const current of [{owner:randomUUID()},{capital:2000},{revision:0},{account:''},{amount:2000}]){
   flags.current=current;
   assert.equal((await dispatch('current',{})).code,403);
 }
 assert.equal(counts.preview,0);assert.equal(counts.confirm,0);
});
