// Same code and exchange as production, with an in-memory Railway hop, a
// fixture JWKS, and no real account, DNS resolution, database or provider.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {EventEmitter} from 'node:events';
import {Readable} from 'node:stream';
import {createServer} from 'node:https';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import express from 'express';
import {build} from 'esbuild';
import {fixture} from '../../src/direct-review/portalIssuer.test.mjs';
import {buildPortal} from './buildPortal.mjs';

const site='strata-backend-production-e38b.up.railway.app', origin='https://'+site;
const ui=await buildPortal(), revision='a'.repeat(40);
const integration=await build({
 absWorkingDir:import.meta.dirname,stdin:{resolveDir:import.meta.dirname,contents:
  'export {mountOwnerPortal} from "../../src/ownerPortal";export {ownerChannel} from "./portalTransport";'},
 write:false,bundle:true,format:'esm',platform:'node',banner:{js:'export const mock={};'},
 define:{__STRATA_BUILD__:JSON.stringify({revision,tree:'c'.repeat(40),dirty:false,provenance:'git-at-build',executionAuthority:'NONE'}),
  __STRATA_OWNER_UI__:JSON.stringify(ui),'process.env':'mock.env','fetch':'mock.fetch',
  'window':'mock.window','location':'mock.location','isSecureContext':'mock.secure'},
 plugins:[{name:'isolated-network',setup(b){
  b.onResolve({filter:/^node:(http|dns\/promises)$/},a=>({path:a.path,namespace:'local'}));
  b.onLoad({filter:/.*/,namespace:'local'},()=>({contents:'export const lookup=(...a)=>mock.lookup(...a),request=(...a)=>mock.request(...a)'}));
 }}]
});
async function edge(t,host=site){
 assert.ok(host===site||/^127\.0\.0\.1:\d+$/.test(host));
 const f=await fixture(),server=await f.open();
 t.after(server.close);
 const {mock,mountOwnerPortal,ownerChannel}=await import('data:text/javascript;base64,'+
   Buffer.from(integration.outputFiles[0].text.replaceAll(site,host)).toString('base64')+'#'+randomUUID());
 const {projectId,environmentId}=f.s;
 mock.env={NODE_ENV:'production',STRATA_EXECUTION_RUNTIME_ROLE:'CHAMPION',
  RAILWAY_ENVIRONMENT_ID:environmentId,RAILWAY_PROJECT_ID:projectId,RAILWAY_SERVICE_ID:'9a58fc83-23bb-470a-9b1d-4be1f7931348',
  RAILWAY_GIT_BRANCH:'main',RAILWAY_GIT_COMMIT_SHA:revision,STRATA_DIRECT_HELD_CASH_ENABLED:'true',
  STRATA_DIRECT_HELD_CASH_SHA:revision,STRATA_DIRECT_OWNER_RUN_SHA:revision,STRATA_DIRECT_CHAMPION_IOC_V2_SHA:revision,
  LIVE_EXECUTION_ENABLED:'false',V13_PRODUCTION_EXECUTION_ENABLED:'false',FORWARD_TEST_PRODUCTION_WORKER_ENABLED:'false'};
 let handler;
 const app={use(path,h){assert.equal(path,'/c52');handler=h}};
 mountOwnerPortal(app);assert.equal(handler,undefined);
 mock.env.STRATA_C52_OWNER_PORTAL_ENABLED='true';
 mock.env.LIVE_EXECUTION_ENABLED='true';assert.throws(()=>mountOwnerPortal(app));
 mock.env.LIVE_EXECUTION_ENABLED='false';mountOwnerPortal(app);
 mock.window={top:1,self:1};mock.location=new URL(origin+'/c52/');mock.secure=true;
 mock.lookup=async(host,opts)=>{
  assert.equal(host,'strata-direct-review.railway.internal');assert.equal(opts.family,6);
  return {address:'fd12:1234:abcd::52'};
 };
 const requests=[];
 mock.request=(opts,cb)=>{
  const req=new EventEmitter();
  req.end=async value=>{
   requests.push({opts,value});
   const result=await f.send(value,opts.headers,{method:opts.method,url:opts.path});
   const stream=Readable.from([Buffer.from(result.text)]);
   cb(Object.assign(stream,{headers:result.head,complete:true,statusCode:result.status}));
  };
  return req;
 };
 async function serve(path,content='',extra={}){
  const headers={host:site,'x-forwarded-proto':'https',...(content?{origin,'content-type':'application/jose',
    'content-length':String(Buffer.byteLength(content))}:{}),...extra};
  const req=Object.assign(Readable.from(content?[Buffer.from(content)]:[]),{method:content?'POST':'GET',
    originalUrl:path,headersDistinct:Object.fromEntries(Object.entries(headers).map(([k,v])=>[k,[v]])),get:k=>headers[k]});
  const out={status:200,headers:{},body:''};
  const res={set(h){Object.assign(out.headers,h)},sendStatus(n){out.status=n},send(s){out.body=s},
   type(s){out.headers['content-type']=s==='html'?'text/html; charset=utf-8':s;return this},
   json(data){this.type('application/json').send(JSON.stringify(data))}};
  await handler(req,res);
  return out;
 }
 mock.fetch=async(url,options)=>{
  assert.equal(options.credentials,'omit');assert.equal(options.redirect,'error');
  assert.equal(options.mode,'same-origin');
  assert.equal(options.referrerPolicy,options.method==='POST'?'origin':'no-referrer');
  const out=await serve(url,options.body);
  return new Response(out.body,out);
 };
 return {f,serve,requests,mock,ownerChannel,handler};
}

test('opaque browser and API transport to private issuer with independent signed AAL2 verification',async t=>{
 const {f,serve,requests,ownerChannel,mock}=await edge(t);
 assert.equal((await serve('/c52/')).body,ui.html);
 assert.equal((await serve('/c52/client.js')).body,ui.script);
 for(const path of ['/c52/healthz','/c52/config?account=other','/c52/action','/c52/orders'])
  assert.equal((await serve(path)).status,403);
 for(const extra of [{origin:'null'},{origin:''},{host:'wrong'},{origin:'https://wrong.invalid'},{authorization:'bad'},
   {'sec-fetch-site':'cross-site'},{'content-type':'application/json'},{'x-forwarded-proto':'http'}])
   assert.equal((await serve('/c52/action','a.b.c.d.e',extra)).status,403);
 assert.equal(requests.length,0);
 const channel=await ownerChannel(),token=await f.issue({});
 assert.equal(requests.length,2);assert.equal(f.calls.length,0);
 await assert.rejects(channel.request('channel/check',token,{}));
 await assert.rejects(channel.request('channel/check','',{subject:'unexpected'}));
 await assert.rejects(channel.request('held-stake/current','',{}));
 await assert.rejects(channel.request('orders',token,{}));
 const denied=await channel.request('held-stake/current',await f.issue({aal:'aal1'}),{});
 assert.equal(denied.status,401);assert.equal(f.calls.length,0);
 const result=await channel.request('held-stake/current',token,{});
 assert.equal(result.status,200);assert.equal(f.calls.length,1);
 assert.equal(f.calls[0].options.headers.authorization,'Bearer '+token);
 assert.equal(f.calls[0].options.path,'/rounding/direct/owner/held-stake/current');
 assert.equal(requests.length,4);
 for(const r of requests){
  assert.equal(r.opts.port,18453);assert.equal(r.opts.hostname,'fd12:1234:abcd::52');
  assert.ok(!JSON.stringify(r).includes(token)&&!JSON.stringify(r).includes('held-stake'));
 }
 const replay=requests.at(-1).value;
 assert.equal((await serve('/c52/action',replay)).status,503);
 mock.lookup=async()=>({address:'::1'});
 assert.equal((await serve('/c52/config')).status,503);
 assert.equal(f.calls.length,1);
});

test('successful config with a blocked encrypted POST fails before any sign-in',async t=>{
 const {ownerChannel,mock,f,requests}=await edge(t);
 const fetch=mock.fetch;
 mock.fetch=(url,opts)=>url==='/c52/action'?new Response('Forbidden',{status:403}):fetch(url,opts);
 await assert.rejects(ownerChannel());
 assert.equal(requests.length,1);assert.equal(f.calls.length,0);
});

// A browser route mock cannot prove what the network stack actually sends.
// Run the real handler on a disposable TLS loopback origin, replacing only
// the production hostname in the bundle. Never inject an Origin or Referer.
function tlsServer(app){
 const dir=mkdtempSync(join(tmpdir(),'strata-c52-https-'));
 try{
  const key=join(dir,'key.pem'),cert=join(dir,'cert.pem');
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1',
   '-subj','/CN=127.0.0.1','-keyout',key,'-out',cert],{stdio:'ignore',timeout:10000});
  return createServer({key:readFileSync(key),cert:readFileSync(cert)},app);
 }finally{rmSync(dir,{force:true,recursive:true})}
}
if(process.env.STRATA_TEST_PORTAL_BROWSER==='1')for(const engine of ['chromium','webkit']){
 test(engine+' sends its own Origin on the account-free probe and sealed saved-stake read',async t=>{
  const app=express(),server=tlsServer(app),wire=[];
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.close();server.closeAllConnections()});
  const host='127.0.0.1:'+server.address().port,local='https://'+host;
  const {handler,f,requests}=await edge(t,host);
  app.use('/c52',(req,res,next)=>{
   if(!req.socket.encrypted||req.socket.remoteAddress!=='127.0.0.1')return res.sendStatus(403);
   // The TLS endpoint supplies only the Railway HTTPS marker.
   req.headersDistinct['x-forwarded-proto']=['https'];
   req.headers['x-forwarded-proto']='https';
   if(req.method==='POST'){
    const row={origin:req.headers.origin,referer:req.headers.referer,
     auth:!!req.headers.authorization,cookie:!!req.headers.cookie};
    wire.push(row);
    res.on('finish',()=>{row.status=res.statusCode});
   }
   next();
  },handler);
  const browser=await (await import('playwright'))[engine].launch();
  t.after(()=>browser.close());
  const page=await browser.newPage({ignoreHTTPSErrors:true});
  page.setDefaultTimeout(15000);
  const factor=randomUUID(),challenge=randomUUID(),token=await f.issue({});
  const uid=JSON.parse(Buffer.from(token.split('.')[1],'base64url')).sub;
  const row={ownerUserId:uid,executionAccountId:'strata-account-'+'7'.repeat(24),
   configuredStakeCents:1500,riskCapitalCents:4500,stakeRevision:3};
  const held={ok:true,recorded:false,tradingAuthorized:false,executionAuthority:'NONE',releaseAuthorized:false};
  const presetId='strata-cash-all-in-no-loss-v1',previewDigest='d'.repeat(64);
  let offered;
  f.sim.result=(path,body,id)=>{
   assert.equal(id,uid);
   const route=path.split('/').at(-1);
   if(route==='current')return {...held,...row};
   if(route==='preview'){
    const amount=body.configuredStakeCents;
    assert.equal(body.revision,row.stakeRevision);
    assert.equal(body.presetSelection.capitalBudgetCents,amount);
    offered=amount;
    return {...held,...row,amount,presetId,presetRevision:1,previous:row.configuredStakeCents,
     capitalCents:amount,allInCents:amount,allocationPercent:100,includesFees:true,
     revision:row.stakeRevision,previewDigest,expires:Date.now()+60000,
     maxOpenPositions:1,lossHistoryCutoff:false,scoutCents:52,confirmCents:53,hold:'HOLD_TO_SETTLEMENT_V1',
     marketFeeCheckRequired:true,historicalSourceAuthenticityVerified:false,publicationKnownCurrent:false,
     feeSource:'c326a69f596a11e8f8be2620402d39a8d4823920c21cc97c93a114d862699601',
     feeFormula:'standard-quadratic-0.07-v1',feeMode:'OWNER_ATTESTED_HISTORICAL_BASELINE',publicationMonitor:'unchanged',
     confirmation:'APPROVE_CHAMPION_CEILING_V2_WITH_HOLD',modelConsent:'BIND_SAME_HISTORICAL_FEE_SOURCE_TO_CHAMPION_POLICY_V1',
     stakeConsent:'APPROVE_HELD_CHAMPION_CASH_ALL_IN_V1'};
   }
   assert.equal(route,'confirm');assert.equal(body.previewDigest,previewDigest);
   assert.equal(offered,2000);
   Object.assign(row,{configuredStakeCents:offered,riskCapitalCents:offered,stakeRevision:row.stakeRevision+1});
   offered=undefined;
   return {...held,recorded:true,view:{...row,riskPresetId:presetId,riskPresetRevision:1,
    executionAccountExists:true,policyApproved:true,policyVersion:3,approvedMaxEntryAllInCents:2000,approvedMaxEntryStakeCents:2000}};
  };
  // Only the synthetic identity provider is intercepted. All /c52/ requests
  // reach the server above through the browser's own HTTP implementation.
  await page.route(new URL(f.s.authIssuer).origin+'/**',async route=>{
   const r=route.request(),url=new URL(r.url());
   if(!url.href.startsWith(f.s.authIssuer+'/'))return route.abort();
   const headers={'access-control-allow-origin':local,'access-control-allow-headers':'apikey,authorization,content-type',
    'access-control-allow-methods':'POST, OPTIONS'};
   if(r.method()==='OPTIONS')return route.fulfill({status:204,headers});
   const json=url.pathname.endsWith('/token')?{access_token:'first',user:{id:uid,
    factors:[{factor_type:'totp',status:'verified',id:factor}]}}:
    url.pathname.endsWith('/challenge')?{id:challenge}:{access_token:token};
   return route.fulfill({json,headers});
  });
  await page.goto(local+'/c52/');
  await page.waitForSelector('#email');
  assert.equal(f.calls.length,0);
  assert.equal(requests.length,2);
  assert.equal(wire.length,1);
  const denied=await page.evaluate(async()=>(
   await fetch('/c52/action',{credentials:'omit',mode:'same-origin',referrerPolicy:'no-referrer',
    redirect:'error',method:'POST',headers:{'Content-Type':'application/jose'},body:'a.b.c.d.e'})
  ).status);
  // WebKit reproduces the incident. Chromium can retain the exact origin
  // under the old policy, so the issuer then rejects this malformed envelope.
  // Check the actual boundary that rejected it. Neither may call an account.
  if(engine==='webkit'||wire[1].origin!==local){
   assert.ok(wire[1].origin===undefined||wire[1].origin==='null');
   assert.equal(denied,403);
   assert.equal(requests.length,2);
  }else{
   assert.equal(wire[1].origin,local);
   assert.equal(denied,503);
   assert.equal(requests.length,3);
   assert.equal(requests.at(-1).value,'a.b.c.d.e');
  }
  assert.equal(f.calls.length,0);
  const beforeLogin=requests.length;
  await page.fill('#email','fixture@example.invalid');await page.fill('#password','fixture');
  await page.click('#signin');await page.fill('#code','123456');await page.click('#verify');
  await page.waitForSelector('#heldAmount');
  assert.match(await page.textContent('#heldSaved'),/\$15\.00/);
  assert.ok(await page.isHidden('#preview'));
  await page.fill('#heldAmount','20');assert.ok(await page.isEnabled('#heldPreview'));
  assert.ok(await page.isHidden('#runPanel'));
  assert.equal(f.calls.length,1);
  assert.equal(requests.length,beforeLogin+1);
  assert.equal(wire.length,3);
  await page.click('#heldPreview');await page.waitForSelector('#heldReview');
  assert.match(await page.textContent('#heldTerms'),/100%/);
  assert.equal(row.configuredStakeCents,1500);assert.ok(await page.isDisabled('#heldSave'));
  await page.check('#heldAck');await page.click('#heldSave');
  await page.getByText('Saved $20.00 at 100%',{exact:false}).waitFor();
  assert.match(await page.textContent('#heldSaved'),/\$20\.00/);
  assert.deepEqual(f.calls.map(c=>c.options.path.split('/').at(-1)),['current','preview','confirm','current']);
  assert.equal(row.stakeRevision,4);
  assert.ok(await page.isVisible('#heldAmount'));
  assert.ok(await page.isHidden('#preview'));
  await page.fill('#heldAmount','25');
  assert.ok(await page.isEnabled('#heldPreview'));
  assert.ok(await page.isHidden('#runPanel'));
  assert.ok(await page.isDisabled('#heldSave'));
  assert.equal(row.configuredStakeCents,2000);
  assert.equal(wire.length,6);
  for(const row of [wire[0],...wire.slice(2)]){
   assert.equal(row.status,200);assert.equal(row.origin,local);
   assert.ok(!row.referer||row.referer===local+'/');
   assert.equal(row.auth,false);assert.equal(row.cookie,false);
  }
 });
}
