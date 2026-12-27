// Same code and exchange as production, with an in-memory Railway hop, a
// fixture JWKS, and no real account, DNS resolution, database or provider.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {EventEmitter} from 'node:events';
import {Readable} from 'node:stream';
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
async function edge(t){
 const f=await fixture(),server=await f.open();
 t.after(server.close);
 const {mock,mountOwnerPortal,ownerChannel}=await import('data:text/javascript;base64,'+
   Buffer.from(integration.outputFiles[0].contents).toString('base64')+'#'+randomUUID());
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
  const out=await serve(url,options.body);
  return new Response(out.body,out);
 };
 return {f,serve,requests,mock,ownerChannel};
}

test('opaque browser and API transport to private issuer with independent signed AAL2 verification',async t=>{
 const {f,serve,requests,ownerChannel,mock}=await edge(t);
 assert.equal((await serve('/c52/')).body,ui.html);
 assert.equal((await serve('/c52/client.js')).body,ui.script);
 for(const path of ['/c52/healthz','/c52/config?account=other','/c52/action','/c52/orders'])
  assert.equal((await serve(path)).status,403);
 for(const extra of [{host:'wrong'},{origin:'https://wrong.invalid'},{authorization:'bad'},
   {'sec-fetch-site':'cross-site'},{'content-type':'application/json'},{'x-forwarded-proto':'http'}])
   assert.equal((await serve('/c52/action','a.b.c.d.e',extra)).status,403);
 assert.equal(requests.length,0);
 const channel=await ownerChannel(),token=await f.issue({});
 await assert.rejects(channel.request('orders',token,{}));
 const denied=await channel.request('held-stake/current',await f.issue({aal:'aal1'}),{});
 assert.equal(denied.status,401);assert.equal(f.calls.length,0);
 const result=await channel.request('held-stake/current',token,{});
 assert.equal(result.status,200);assert.equal(f.calls.length,1);
 assert.equal(f.calls[0].options.headers.authorization,'Bearer '+token);
 assert.equal(f.calls[0].options.path,'/rounding/direct/owner/held-stake/current');
 assert.equal(requests.length,3);
 for(const r of requests){
  assert.equal(r.opts.port,18453);assert.equal(r.opts.hostname,'fd12:1234:abcd::52');
  assert.ok(!JSON.stringify(r).includes(token)&&!JSON.stringify(r).includes('held-stake'));
 }
 const replay=requests[2].value;
 assert.equal((await serve('/c52/action',replay)).status,503);
 mock.lookup=async()=>({address:'::1'});
 assert.equal((await serve('/c52/config')).status,503);
 assert.equal(f.calls.length,1);
});

if(process.env.STRATA_TEST_PORTAL_BROWSER==='1')test('Chromium loads the released bundle, signs in with fixture MFA and reads a sealed saved stake',async t=>{
 const {chromium}=await import('playwright');
 const browser=await chromium.launch();t.after(()=>browser.close());
 const {serve,f}=await edge(t);
 const page=await browser.newPage();
 page.setDefaultTimeout(10000);
 const factor=randomUUID(),challenge=randomUUID(),token=await f.issue({});
 const uid=JSON.parse(Buffer.from(token.split('.')[1],'base64url')).sub;
 f.sim.result=(_path,_body,id)=>({ok:true,recorded:false,tradingAuthorized:false,executionAuthority:'NONE',
  releaseAuthorized:false,ownerUserId:id,executionAccountId:'strata-account-'+'7'.repeat(24),
  configuredStakeCents:1500,riskCapitalCents:4500,stakeRevision:3});
 await page.route('**/*',async route=>{
  const r=route.request(),url=new URL(r.url());
  if(url.origin===origin){
   const out=await serve(url.pathname+url.search,r.postData()??'');
   return route.fulfill(out);
  }
  if(!url.href.startsWith(f.s.authIssuer+'/'))return route.abort();
  const headers={'access-control-allow-origin':origin,'access-control-allow-headers':'apikey,authorization,content-type',
   'access-control-allow-methods':'POST, OPTIONS'};
  if(r.method()==='OPTIONS')return route.fulfill({status:204,headers});
  const json=url.pathname.endsWith('/token')?{access_token:'first',user:{id:uid,
   factors:[{factor_type:'totp',status:'verified',id:factor}]}}:
   url.pathname.endsWith('/challenge')?{id:challenge}:{access_token:token};
  return route.fulfill({json,headers});
 });
 await page.goto(origin+'/c52/');
 await page.fill('#email','fixture@example.invalid');await page.fill('#password','fixture');
 await page.click('#signin');await page.fill('#code','123456');await page.click('#verify');
 await page.click('#heldLoad');await page.waitForSelector('#heldAmount');
 assert.match(await page.textContent('#heldSaved'),/\$15\.00/);
 await page.fill('#heldAmount','20');assert.ok(await page.isEnabled('#heldPreview'));
 assert.equal(f.calls.length,1);
});
