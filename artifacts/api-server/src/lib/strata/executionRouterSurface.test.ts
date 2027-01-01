// Static imports let the isolated CommonJS test bundle use its own NODE_PATH.
import express from 'express';
import kalshi from '../../routes/kalshi';
import {once} from 'node:events';
import test from 'node:test';import assert from 'node:assert/strict';
import {executionRouterSurface} from './executionRouterSurface';import {forwardedIntentHeaders} from './warrenRuntimeBoundary';
const owner='11111111-1111-4111-8111-111111111111',W='warren-buffett-delayed-cross-v1';
function fixture(bot:string|null,authorized=true,failure=false){
 let queried=0,next=0;const sent:Array<{url:string;init:RequestInit}>=[];
 const req={path:'/api/strata/me/control',originalUrl:'/api/strata/me/control',method:'POST',headers:{authorization:'Bearer ORIGINAL_OWNER','content-type':'application/json','x-strata-action-intent':'post-economic-settlement'} as Record<string,string>,body:{action:'STOP',ownerId:'forged-not-authority'} as unknown,once(){},off(){}};
 let finish!:()=>void;const done=new Promise<void>(r=>{finish=r;});
 const res={locals:{strata:undefined as undefined|{subject:string}},destroyed:false,code:0,data:undefined as unknown,headers:{} as Record<string,string>,
  status(n:number){this.code=n;return this;},json(v:unknown){this.data=v;finish();return this;},setHeader(k:string,v:string){this.headers[k]=v;return this;},type(){return this;},send(v:unknown){this.data=v;finish();return this;},end(){finish();return this;}};
 const middleware=executionRouterSurface({db:{query:async(_s:string,args:unknown[])=>{queried++;assert.equal(args[0],owner);return {rows:bot===null?[]:[{bot_id:bot}]};}} as never,
 requireOwner:(_q,s,n)=>{if(!authorized)return void s.status(401).json({error:'Unauthorized'});s.locals.strata={subject:owner};n();},
 championOrigin:'https://existing-champion.example',warrenOrigin:'https://isolated-warren.example',
 fetch:async(u,init)=>{sent.push({url:String(u),init:init!});if(failure)throw Error('uncertain upstream outcome');return new Response('{"ok":true}',{status:200,headers:String(u).startsWith('https://isolated-warren.example')?{'x-strata-execution-runtime':'WARREN'}:{}});}});
 return {req,res,sent,queried:()=>queried,next:()=>next,run:async()=>{await middleware(req as never,res as never,()=>{next++;finish();});await done;}};
}
for(const [name,bot,destination] of [['Warren',W,'isolated-warren'],['Champion','v13-champion-2-c52-confirm53','existing-champion'],['legacy account',null,'existing-champion']] as const)
 test('gateway routes '+name+' without constructing a worker or editing request authority',async()=>{
  const f=fixture(bot);await f.run();assert.equal(f.sent.length,1);assert.ok(f.sent[0].url.startsWith('https://'+destination+'.example/'));assert.equal(f.res.code,200);assert.equal(f.next(),0);
  assert.equal((f.sent[0].init.headers as any).authorization,'Bearer ORIGINAL_OWNER');assert.equal((f.sent[0].init.headers as any)['x-strata-action-intent'],'post-economic-settlement');assert.equal(f.sent[0].init.redirect,'error');
 });
test('failed owner authentication never consults routing DB or reaches either upstream',async()=>{const f=fixture(W,false);await f.run();assert.equal(f.res.code,401);assert.equal(f.queried(),0);assert.equal(f.sent.length,0);});
test('lost Warren POST never falls back to Champion or retries the order',async()=>{const f=fixture(W,true,true);await f.run();assert.equal(f.res.code,503);assert.equal(f.sent.length,1);assert.equal((f.res.data as any).outcomeUnknown,true);assert.equal((f.res.data as any).retryAuthorized,false);});
test('legacy PDF administrative upload preserves bytes and intent for original server authentication',async()=>{
 const f=fixture(W);f.req.path=f.req.originalUrl='/api/strata/fees/platform-artifacts';f.req.body=Buffer.from('%PDF-synthetic-fixture');
 Object.assign(f.req.headers,{'content-type':'application/pdf','x-strata-confirmation':'REVIEW_PLATFORM_KALSHI_FEE_PDF_V1','x-strata-fee-digest':'a'.repeat(64),'x-owner-id':'foreign','x-forwarded-host':'evil.example'});
 await f.run();assert.equal(f.queried(),0);assert.equal(f.sent.length,1);assert.ok(f.sent[0].url.startsWith('https://existing-champion.example/'));assert.ok(Buffer.isBuffer(f.sent[0].init.body));assert.deepEqual(f.sent[0].init.body,f.req.body);
 const h=f.sent[0].init.headers as Record<string,string>;assert.equal(h['content-type'],'application/pdf');assert.equal(h['x-strata-confirmation'],'REVIEW_PLATFORM_KALSHI_FEE_PDF_V1');assert.equal(h['x-strata-fee-digest'],'a'.repeat(64));assert.equal(h['x-owner-id'],undefined);assert.equal(h['x-forwarded-host'],undefined);
});
for(const path of ['/api/healthz','/api/strata/release','/api/strata/live-history','/api/strata/live-history/accounts?scope=all'])test('local read surface '+path+' remains authenticated by its downstream router',async()=>{
 const f=fixture(W);f.req.path=path.split('?')[0];f.req.originalUrl=path;f.req.method='GET';await f.run();assert.equal(f.next(),1);assert.equal(f.sent.length,0);assert.equal(f.queried(),0);
});
test('POST cannot replace the local reviewed-release identity with an upstream write',async()=>{
 const f=fixture(W);f.req.path=f.req.originalUrl='/api/strata/release';await f.run();assert.equal(f.next(),0);assert.equal(f.sent.length,1);assert.ok(f.sent[0].url.startsWith('https://existing-champion.example/'));
});
test('POST cannot use the read-only local history route to bypass original authentication',async()=>{const f=fixture(W);f.req.path=f.req.originalUrl='/api/strata/live-history';await f.run();assert.equal(f.next(),0);assert.equal(f.sent.length,1);});
for(const path of ['/api/strata/me/strike-v4','/api/strata/me/strike-v4/console','/api/strata/me/strike-v4/qualification'])test('STRIKE research read '+path+' stays on the Router for a Warren owner',async()=>{
 const f=fixture(W);f.req.path=f.req.originalUrl=path;f.req.method='GET';await f.run();assert.equal(f.next(),1);assert.equal(f.sent.length,0);assert.equal(f.queried(),0);
});
test('unauthenticated STRIKE research read never reaches Warren or Champion',async()=>{
 const f=fixture(W,false);f.req.path=f.req.originalUrl='/api/strata/me/strike-v4/console';f.req.method='GET';await f.run();assert.equal(f.res.code,401);assert.equal(f.next(),0);assert.equal(f.sent.length,0);assert.equal(f.queried(),0);
});
test('upgraded Warren selection routes owner controls to the Warren service',async()=>{
 const f=fixture('strike-quantitative-v4');await f.run();assert.equal(f.sent.length,1);assert.ok(f.sent[0].url.startsWith('https://isolated-warren.example/'));
});
test('STRIKE selection stays on the Router and does not follow the saved Warren bot',async()=>{
 const f=fixture(W);f.req.path=f.req.originalUrl='/api/strata/me/strike-v4/select';await f.run();assert.equal(f.next(),1);assert.equal(f.sent.length,0);
});
test('cryptocurrency public intelligence stays on the Router and never follows a Kalshi bot',async()=>{
 const f=fixture(W);f.req.path=f.req.originalUrl='/api/strata/crypto/health';f.req.method='GET';await f.run();assert.equal(f.next(),1);assert.equal(f.sent.length,0);assert.equal(f.queried(),0);
});
test('cryptocurrency owner routes stay on the Router after authentication',async()=>{
 const f=fixture(W);f.req.path=f.req.originalUrl='/api/strata/me/crypto/status';f.req.method='GET';await f.run();assert.equal(f.next(),1);assert.equal(f.sent.length,0);assert.equal(f.queried(),0);
});
test('unauthenticated cryptocurrency owner routes never reach Warren or Champion',async()=>{
 const f=fixture(W,false);f.req.path=f.req.originalUrl='/api/strata/me/crypto/status';f.req.method='GET';await f.run();assert.equal(f.res.code,401);assert.equal(f.next(),0);assert.equal(f.sent.length,0);
});
test('STRIKE writes are not served locally and still follow the saved bot',async()=>{
 const f=fixture(W);f.req.path=f.req.originalUrl='/api/strata/me/strike-v4';await f.run();assert.equal(f.next(),0);assert.equal(f.sent.length,1);assert.ok(f.sent[0].url.startsWith('https://isolated-warren.example/'));
});
for(const [name,bot,destination] of [['Warren','strike-quantitative-v4','isolated-warren'],['legacy Warren',W,'isolated-warren'],['Champion','v13-champion-2-c52-confirm53','existing-champion']] as const)
 test('owner protective-release for '+name+' executes on the saved execution runtime',async()=>{
  const f=fixture(bot);f.req.path='/api/strata/production/protective-release/continuous-status';f.req.originalUrl='/api/strata/production/protective-release/continuous-status';f.req.method='GET';
  await f.run();assert.equal(f.sent.length,1);assert.ok(f.sent[0].url.startsWith('https://'+destination+'.example/'));assert.equal(f.res.code,200);assert.equal(f.next(),0);assert.equal(f.queried(),1);
 });
test('unauthenticated protective-release never reaches Warren or Champion',async()=>{
 const f=fixture('strike-quantitative-v4',false);f.req.path=f.req.originalUrl='/api/strata/production/protective-release/continuous-status';f.req.method='GET';
 await f.run();assert.equal(f.res.code,401);assert.equal(f.queried(),0);assert.equal(f.sent.length,0);assert.equal(f.next(),0);
});
test('lost Warren protective-release write never falls back to Champion or retries',async()=>{
 const f=fixture('strike-quantitative-v4',true,true);f.req.path=f.req.originalUrl='/api/strata/production/protective-release/owner-standing-review';
 await f.run();assert.equal(f.res.code,503);assert.equal(f.sent.length,1);assert.ok(f.sent[0].url.startsWith('https://isolated-warren.example/'));assert.equal((f.res.data as any).outcomeUnknown,true);assert.equal((f.res.data as any).retryAuthorized,false);
});
test('non-owner production enable stays on Champion and does not consult bot routing',async()=>{
 const f=fixture('strike-quantitative-v4');f.req.path=f.req.originalUrl='/api/strata/production/owned-execution/enable';
 await f.run();assert.equal(f.queried(),0);assert.equal(f.sent.length,1);assert.ok(f.sent[0].url.startsWith('https://existing-champion.example/'));
});
test('only allowlisted short single-value intent headers are forwarded',()=>{
 assert.deepEqual(forwardedIntentHeaders({'x-strata-read-intent':'read','x-strata-action-intent':['a','b'],'x-strata-confirmation':'x\r\ny','x-strata-fee-digest':'x'.repeat(257),authorization:'secret',host:'evil'}),{'x-strata-read-intent':'read'});
});

test('BTC discovery and detail reach the local display proxy even when Champion is unavailable',async()=>{
 for(const path of ['/api/kalshi/markets/open','/api/kalshi/markets/KXBTC15M-27JAN011745-45']){
  const f=fixture(W,false,true);
  f.req.path=path; f.req.originalUrl=path+'?ignored=1'; f.req.method='GET';
  await f.run();
  assert.equal(f.next(),1);
  assert.equal(f.sent.length,0);
  assert.equal(f.queried(),0);
 }
});
test('display routing does not broaden access to writes, nested paths or unrelated series',async()=>{
 for(const [method,path] of [['POST','/api/kalshi/markets/open'],['GET','/api/kalshi/markets/open/extra'],
   ['GET','/api/kalshi/markets/KXBTC15M-ABC%2Fprivate'],['GET','/api/kalshi/markets/OTHER-01'],
   ['GET','/api/kalshi/markets/KXBTC15M-'],['GET','/api/kalshi/markets/KXBTC15M-'+'A'.repeat(120)]]){
  const f=fixture(W,false);
  f.req.method=method; f.req.path=f.req.originalUrl=path;
  await f.run();
  assert.equal(f.next(),0);
  assert.equal(f.sent.length,1);
  assert.equal(f.sent[0].url,'https://existing-champion.example'+path);
 }
});

test('public BTC display survives a Champion outage without relaying owner credentials',async()=>{
 const app=express();
 const unavailable=()=>{throw Error('Execution upstream unavailable');};
 app.use(executionRouterSurface({db:{query:unavailable},requireOwner:unavailable,
   championOrigin:'https://champion.invalid',warrenOrigin:'https://warren.invalid',fetch:unavailable}));
 app.use('/api',kalshi);
 const ticker='KXBTC15M-27JAN011745-45';
 const market={ticker,status:'active',open_time:'2027-01-01T22:30:00Z',close_time:'2027-01-01T22:45:00Z'};
 const original=globalThis.fetch;
 const calls:string[]=[];
 const server=app.listen(0,'127.0.0.1');
 try{
  await once(server,'listening');
  const address=server.address();
  assert.ok(address&&typeof address==='object');
  globalThis.fetch=async(url,options)=>{
   assert.equal(options?.credentials,'omit');
   assert.equal(new Headers(options?.headers).has('authorization'),false);
   assert.equal(options?.redirect,'error');
   const target=new URL(String(url));
   calls.push(target.pathname);
   if(target.pathname.endsWith('/markets')){
    assert.equal(target.searchParams.get('series_ticker'),'KXBTC15M');
    assert.equal(target.searchParams.get('status'),'open');
    return Response.json({markets:[market]});
   }
   return Response.json({market});
  };
  for(const suffix of ['open',ticker]){
   const res=await original('http://127.0.0.1:'+address.port+'/api/kalshi/markets/'+suffix,
     {headers:{authorization:'Bearer OFFLINE_FIXTURE'},signal:AbortSignal.timeout(5000)});
   assert.equal(res.status,200);
   assert.ok(Date.parse(res.headers.get('X-Strata-Market-Observed-At')??''));
   assert.equal(res.headers.get('cache-control'),'no-store');
   assert.deepEqual((await res.json() as {markets:unknown[]}).markets,[market]);
  }
  assert.deepEqual(calls,['/trade-api/v2/markets','/trade-api/v2/markets/'+ticker]);
 }finally{globalThis.fetch=original;server.close();}
});
