import test from 'node:test';import assert from 'node:assert/strict';
import {warrenOwnerBoundary,executionRuntimeRole,closedRuntime,warrenRoutedOwnerPath,warrenOwnerProxyTimeoutMs} from './warrenRuntimeBoundary';
const owner='11111111-1111-4111-8111-111111111111',W='warren-buffett-delayed-cross-v1';
function harness(role:'COMBINED'|'CHAMPION'|'WARREN',bot:string|null=W,send?:typeof fetch){
 let reads=0,next=0;const calls:Array<{url:string;init:RequestInit}>=[];
 const req={originalUrl:'/api/strata/me/start-prepared',method:'POST',body:{requestId:'unchanged'},headers:{authorization:'Bearer TEST_OWNER_TOKEN'},once(){},off(){}};
 const res={locals:{strata:{subject:owner}},destroyed:false,statusCode:0,headers:{} as Record<string,string>,body:null as any,
 setHeader(k:string,v:string){this.headers[k]=v;return this;},status(n:number){this.statusCode=n;return this;},json(v:unknown){this.body=v;return this;},type(){return this;},send(v:unknown){this.body=v;return this;},end(){}};
 const middleware=warrenOwnerBoundary({role,origin:'https://isolated-warren.example',db:{query:async(_s:string,args:unknown[])=>{reads++;assert.equal(args[0],owner);return {rows:bot===null?[]:[{bot_id:bot}]};}} as never,
 fetch:async(url,init)=>{calls.push({url:String(url),init:init!});return send?send(url,init):new Response(JSON.stringify({ok:true,workerStarted:true}),{status:200,headers:{'content-type':'application/json','x-strata-execution-runtime':'WARREN'}});}});
 return {req,res,calls,reads:()=>reads,next:()=>next,run:()=>middleware(req as never,res as never,()=>{next++;})};
}
test('only durable owner ARM receives a deadline beyond its 180-second preparation lifetime',()=>{
 assert.equal(warrenOwnerProxyTimeoutMs('POST','/api/strata/me/arm'),195_000);
 assert.equal(warrenOwnerProxyTimeoutMs('POST','/api/strata/me/arm?query=ignored'),195_000);
 for(const [method,path] of [['GET','/api/strata/me/arm/outcome'],['GET','/api/strata/me/arm'],
   ['POST','/api/strata/me/start-prepared'],['POST','/api/strata/me/control'],['POST','/api/strata/me/arm/other']])
  assert.equal(warrenOwnerProxyTimeoutMs(method!,path!),90_000);
});
test('default combined path is unchanged and invalid runtime names fail closed',async()=>{
 const h=harness('COMBINED');await h.run();assert.equal(h.reads(),0);assert.equal(h.calls.length,0);assert.equal(h.next(),1);
 assert.equal(executionRuntimeRole({}),'COMBINED');assert.throws(()=>executionRuntimeRole({STRATA_EXECUTION_RUNTIME_ROLE:'warren'}));assert.equal((await closedRuntime().start()).workerStarted,false);
});
test('C52 owner remains in original process without a Warren request',async()=>{const h=harness('CHAMPION','v13-champion-2-c52-confirm53');await h.run();assert.equal(h.next(),1);assert.equal(h.calls.length,0);});
test('Warren process refuses Champion owners and accepts only saved Warren identity',async()=>{
 const denied=harness('WARREN','v13-champion-2-c52-confirm53');await denied.run();assert.equal(denied.res.statusCode,409);assert.equal(denied.next(),0);
 const yes=harness('WARREN');await yes.run();assert.equal(yes.next(),1);assert.equal(yes.res.headers['X-Strata-Execution-Runtime'],'WARREN');
 const strike=harness('WARREN','strike-quantitative-v4');await strike.run();assert.equal(strike.next(),1);assert.equal(strike.res.headers['X-Strata-Execution-Runtime'],'WARREN');
});
test('forwarding preserves verified bearer and body once, never an owner-id impersonation',async()=>{
 const h=harness('CHAMPION');await h.run();assert.equal(h.calls.length,1);assert.equal(h.next(),0);assert.equal(h.res.statusCode,200);
 assert.equal(h.calls[0].url,'https://isolated-warren.example/api/strata/me/start-prepared');assert.equal(h.calls[0].init.redirect,'error');
 assert.equal((h.calls[0].init.headers as any).authorization,'Bearer TEST_OWNER_TOKEN');assert.deepEqual(JSON.parse(String(h.calls[0].init.body)),h.req.body);
 assert.equal(Object.keys(h.calls[0].init.headers as any).some(k=>/owner|user-id/i.test(k)),false);
});
for(const failure of ['network','wrong-runtime','malformed','too-large'])test('uncertain '+failure+' write is never retried or sent to Champion',async()=>{
 const h=harness('CHAMPION',W,async()=>{if(failure==='network')throw Error('network');return new Response(failure==='malformed'?'invalid':'{}',
  {headers:{'x-strata-execution-runtime':failure==='wrong-runtime'?'CHAMPION':'WARREN',...(failure==='too-large'?{'content-length':'999999999'}:{})}});});
 await h.run();assert.equal(h.calls.length,1);assert.equal(h.next(),0);assert.equal(h.res.statusCode,503);assert.equal(h.res.body.outcomeUnknown,true);assert.equal(h.res.body.retryAuthorized,false);assert.equal('workerStarted' in h.res.body,false);
});
test('GET errors remain non-monetary and unsupported paths never proxy',async()=>{
 const h=harness('CHAMPION',W,async()=>{throw Error('lost')});h.req.method='GET';await h.run();assert.equal(h.res.body.outcomeUnknown,false);
 const p=harness('CHAMPION');p.req.originalUrl='/api/strata/production/enable';await p.run();assert.equal(p.res.statusCode,400);assert.equal(p.calls.length,0);
});
test('owner protective-release paths are routed and query strings stay bounded',()=>{
 assert.equal(warrenRoutedOwnerPath('/api/strata/production/protective-release/continuous-status'),true);
 assert.equal(warrenRoutedOwnerPath('/api/strata/production/protective-release/owner-standing-review?sha=1'),true);
 assert.equal(warrenRoutedOwnerPath('/api/strata/production/enable'),false);
 assert.equal(warrenRoutedOwnerPath('/api/strata/production/protective-release-evil'),false);
});
test('Warren owner protective-release forwards once and never falls back to Champion',async()=>{
 const h=harness('CHAMPION');h.req.originalUrl='/api/strata/production/protective-release/continuous-status';h.req.method='GET';
 await h.run();assert.equal(h.calls.length,1);assert.equal(h.next(),0);assert.equal(h.res.statusCode,200);
 assert.equal(h.calls[0].url,'https://isolated-warren.example/api/strata/production/protective-release/continuous-status');
});
test('plain HTTP remote origins and credentials in origins are rejected before any IO',()=>{
 for(const origin of ['http://remote.example','https://u:p@example.com','https://example.com/path','https://example.com/?x=1'])
  assert.throws(()=>warrenOwnerBoundary({db:{} as never,role:'CHAMPION',origin}),/origin_invalid/);
});

test('dedicated service cannot expose legacy/provisioning/admin app surfaces',async()=>{
 const {isolatedWarrenSurface}=await import('./warrenRuntimeBoundary');
 for(const path of ['/api/admin/key-provisioning','/api/production/start','/api/strata/admin/kill','/api/kalshi/orders','/clerk']){
  let next=0,status=0;const res={status:(n:number)=>{status=n;return res;},json:()=>{}};
  isolatedWarrenSurface('WARREN')({path} as never,res as never,()=>{next++;});assert.equal(status,404);assert.equal(next,0);
 }
 for(const path of ['/api/healthz','/api/strata/me/control','/api/strata/me/warren-experiments','/api/strata/production/protective-release/continuous-status','/api/strata/production/protective-release/owner-self-activate']){
  let next=0;isolatedWarrenSurface('WARREN')({path} as never,{} as never,()=>{next++;});assert.equal(next,1);
 }
 for(const path of ['/api/strata/production/enable','/api/strata/production/protective-release-evil']){
  let next=0,status=0;const res={status:(n:number)=>{status=n;return res;},json:()=>{}};
  isolatedWarrenSurface('WARREN')({path} as never,res as never,()=>{next++;});assert.equal(status,404);assert.equal(next,0);
 }
 let same=0;isolatedWarrenSurface('CHAMPION')({path:'/api/production/status'} as never,{} as never,()=>{same++;});assert.equal(same,1);
});
