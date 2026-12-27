// Entirely in memory, including the two HTTP boundaries and Supabase JWKS.
// The issuer's real JOSE implementation, authentication and input checks run.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,randomBytes} from 'node:crypto';
import {EventEmitter} from 'node:events';
import {Readable} from 'node:stream';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';
import {SignJWT,CompactEncrypt,compactDecrypt,exportJWK,generateKeyPair,importJWK,base64url} from 'jose';

const revision='a'.repeat(40),source='f'.repeat(64),key='sb_publishable_'+'z'.repeat(24);
const domain='strata-direct-review.railway.internal',port=8080,host=domain+':18453';
const address='fd12:1234:abcd::52',client='fd12:1234:abcd::53';
const local='http://127.0.0.1:'+port;
const id=randomUUID(),sessionId=randomUUID(),custody=randomUUID();
const m={dirty:false,provenance:'git-at-build',revision,tree:'f'.repeat(40),sourceSha256:source,executionAuthority:'NONE'};
export async function fixture(){
 const signer=await generateKeyPair('ES256');
 const jwk=await exportJWK(signer.publicKey);
 const virtual={
  'node:os':'export const networkInterfaces=()=>sim.interfaces;',
  'node:http':'export const createServer=(options,handle)=>sim.register(options,handle),request=(options,reply)=>sim.call(options,reply);',
  'test-jwks':`export * from "jose";import {createLocalJWKSet} from "jose";
   export const createRemoteJWKSet=()=>createLocalJWKSet({keys:[${JSON.stringify(jwk)}]});`
 };
 const root=fileURLToPath(new URL('.',import.meta.url));
 const built=await build({absWorkingDir:root,stdin:{
  contents:`export {startPortalIssuer} from './portalIssuer';
    export {retainedDiagnostic,policyDigest} from '../lib/strata/directRoundingReviewEvidence';
    export {stagedService} from './stagedService';`,resolveDir:root
 },platform:'node',target:'node22',format:'esm',bundle:true,write:false,
  define:{__STRATA_PRIVATE_OWNER_BUILD__:'true',__STRATA_BUILD__:JSON.stringify(m),
    'process.env':'sim.env','process.argv':'sim.argv'},
  banner:{js:'export const sim={};'},footer:{js:'//# sourceURL=test-private-portal.mjs'},
  plugins:[{name:'in-memory-boundaries',setup(b){
   b.onResolve({filter:/.*/},a=>{
    if(a.path==='jose'&&a.importer.endsWith('supabaseAuth.ts'))return {path:'test-jwks',namespace:'offline'};
    if(Object.hasOwn(virtual,a.path))return {path:a.path,namespace:'offline'};
   });
   b.onLoad({filter:/.*/,namespace:'offline'},a=>({resolveDir:root,contents:virtual[a.path]}));
  }}]});
 const mod=await import('data:text/javascript;base64,'+Buffer.from(built.outputFiles[0].contents).toString('base64')+'#'+randomUUID());
 const {sim,stagedService:s,retainedDiagnostic,policyDigest}=mod;
 const scope=Object.freeze({runMode:true,custodyId:custody,binding:Object.freeze({...s,mode:'OWNER_ONLY',
   issuerRevision:revision,issuerSourceDigest:source,diagnostic:retainedDiagnostic,documentationPolicyDigest:policyDigest})});
 sim.env={NODE_ENV:'production',PORT:String(port),RAILWAY_PRIVATE_DOMAIN:domain,RAILWAY_GIT_BRANCH:'main',
  RAILWAY_GIT_COMMIT_SHA:revision,RAILWAY_PROJECT_ID:s.projectId,RAILWAY_ENVIRONMENT_ID:s.environmentId,RAILWAY_SERVICE_ID:s.serviceId,
  STRATA_DIRECT_REVIEW_SUPABASE_ORIGIN:new URL(s.authIssuer).origin,STRATA_DIRECT_REVIEW_CUSTODY_ID:custody,
  STRATA_C52_OWNER_PORTAL_ENABLED:'true',STRATA_DIRECT_OWNER_REVIEW_ENABLED:'true',STRATA_DIRECT_HELD_CASH_ENABLED:'true',
  STRATA_DIRECT_HELD_CASH_SHA:revision,STRATA_DIRECT_CHAMPION_IOC_V2_SHA:revision,STRATA_DIRECT_OWNER_RUN_SHA:revision,
  STRATA_DIRECT_OWNER_PUBLISHABLE_KEY:key};
 sim.argv=['node','private-issuer','--serve-managed'];
 sim.interfaces={eth0:[{family:'IPv6',internal:false,address}]};
 sim.register=(options,handle)=>{
  assert.ok(options.maxHeaderSize<=4096);
  sim.handler=handle;
  const listener=new EventEmitter();
  listener.address=()=>({address,port:18453});
  listener.listen=opts=>{sim.bind=opts;queueMicrotask(()=>listener.emit('listening'))};
  listener.close=cb=>{sim.closed=true;cb?.()};
  return listener;
 };
 const calls=[];
 sim.call=(options,reply)=>{
  const request=new EventEmitter();
  request.end=json=>{
   calls.push({options,body:JSON.parse(json)});
   if(sim.failure){queueMicrotask(()=>request.emit('error',Error('transport unavailable')));return}
   const data=sim.result?.(options.path,JSON.parse(json),id)??{ok:true,releaseAuthorized:false,tradingAuthorized:false};
   const response=Readable.from([Buffer.from(JSON.stringify(data))]);
   Object.assign(response,{complete:true,headers:{'content-type':'application/json; charset=utf-8'},statusCode:200,rawTrailers:[]});
   queueMicrotask(()=>reply(response));
  };
  return request;
 };
 const issue=claims=>new SignJWT({aal:'aal2',role:'authenticated',session_id:sessionId,...claims})
  .setProtectedHeader({alg:'ES256'}).setSubject(id).setIssuer(s.authIssuer).setAudience('authenticated')
  .setExpirationTime('2m').sign(signer.privateKey);
 function send(content='',extra={},changes={}){
  const headers={host,...(content?{'content-length':String(Buffer.byteLength(content)),'content-type':'application/jose'}:{}),...extra};
  const req=Readable.from(content?[Buffer.from(content)]:[]);
  Object.assign(req,{headers,headersDistinct:Object.fromEntries(Object.entries(headers).map(([k,v])=>[k,[v]])),
    httpVersion:'1.1',url:content?'/action':'/config',method:content?'POST':'GET',complete:true,rawTrailers:[],
    socket:{localAddress:address,remoteAddress:client,localPort:18453},...changes});
  return new Promise(resolve=>{
   const res=new EventEmitter();
   res.writeHead=(status,head)=>{res.status=status;res.head=head};
   res.end=text=>{res.writableEnded=true;resolve({text,status:res.status,head:res.head})};
   sim.handler(req,res);
  });
 }
 return {sim,calls,send,s,issue,scope,open:()=>mod.startPortalIssuer(scope,port,key)};
}
async function clientFor(f){
 const config=await f.send();
 assert.equal(config.status,200);
 assert.equal(config.head['cache-control'],'private, no-store');
 const {publicKey,...info}=JSON.parse(config.text);
 assert.deepEqual(info,{revision,auth:f.s.authIssuer,key});
 assert.deepEqual(Object.keys(publicKey).sort(),['e','kty','n']);
 assert.equal(base64url.decode(publicKey.n).length,384);
 const peer=await importJWK(publicKey,'RSA-OAEP-256');
 const token=await f.issue({});
 const sealed=(data,header={alg:'RSA-OAEP-256',enc:'A256GCM'})=>
  new CompactEncrypt(Buffer.from(JSON.stringify(data))).setProtectedHeader(header).encrypt(peer);
 const value=(changes={})=>({revision,nonce:randomUUID(),issuedAt:Date.now(),path:'held-stake/current',
    body:{},token,replyKey:base64url.encode(randomBytes(32)),...changes});
 const open=async(res,v)=>{
  assert.equal(res.status,200);assert.equal(res.head['content-type'],'application/jose');
  const decrypted=await compactDecrypt(res.text,base64url.decode(v.replyKey));
  assert.deepEqual(decrypted.protectedHeader,{alg:'dir',enc:'A256GCM'});
  const payload=JSON.parse(Buffer.from(decrypted.plaintext).toString());
  assert.equal(payload.nonce,v.nonce);assert.equal(payload.revision,revision);
  return payload;
 };
 return {value,sealed,open};
}

test('requires verified private build, serving mode, exact identity and a single private IPv6 listener',async()=>{
 const {sim,open}=await fixture();
 const env=sim.env;
 for(const change of [
  {STRATA_C52_OWNER_PORTAL_ENABLED:'false'},{RAILWAY_GIT_BRANCH:'staging'},{RAILWAY_GIT_COMMIT_SHA:'e'.repeat(40)},
  {RAILWAY_SERVICE_ID:randomUUID()},{RAILWAY_PRIVATE_DOMAIN:'unknown.railway.internal'},
  {RAILWAY_PUBLIC_DOMAIN:'unexpected.invalid'},{RAILWAY_TCP_PROXY_DOMAIN:'unexpected.invalid'},
  {STRATA_DIRECT_OWNER_RUN_SHA:''},{STRATA_DIRECT_HELD_CASH_SHA:''},{LIVE_EXECUTION_ENABLED:'true'},
  {NODE_TLS_REJECT_UNAUTHORIZED:'0'},{DATABASE_URL:'synthetic'}]){
  sim.env={...env,...change};await assert.rejects(open());
 }
 sim.env=env;sim.argv[2]='--service-preflight';await assert.rejects(open());sim.argv[2]='--serve-managed';
 sim.interfaces={eth0:[{family:'IPv6',address:'::1',internal:true}]};
 await assert.rejects(open());
 sim.interfaces.eth0.push({family:'IPv6',address},{family:'IPv6',address:client});
 await assert.rejects(open());assert.equal(sim.bind,undefined);
});
test('only six exact operations, authenticated then dispatched locally once, sealed response bound to caller',async t=>{
 const f=await fixture(),server=await f.open();t.after(server.close);
 assert.deepEqual(f.sim.bind,{host:address,port:18453,ipv6Only:true,exclusive:true});
 const {value,sealed,open}=await clientFor(f);
 const accountId='strata-account-'+'a'.repeat(24),previewDigest='c'.repeat(64);
 const direct={accountId,previewDigest,diagnosticDigest:f.scope.binding.diagnostic.receiptDigest,
  documentationPolicyDigest:f.scope.binding.documentationPolicyDigest};
 const cases=[
  ['held-stake/current',{}],
  ['held-stake/preview',{configuredStakeCents:2000,revision:3,policyConfirmation:'I_APPROVE_MY_OWN_STAKE_RISK_POLICY_REVISION',
     presetSelection:{presetId:'strata-cash-all-in-no-loss-v1',presetRevision:1,capitalBudgetCents:2000}}],
  ['held-stake/confirm',{previewDigest,confirmation:'APPROVE_CHAMPION_CEILING_V2_WITH_HOLD',
    modelConsent:'BIND_SAME_HISTORICAL_FEE_SOURCE_TO_CHAMPION_POLICY_V1',stakeConsent:'APPROVE_HELD_CHAMPION_CASH_ALL_IN_V1'}],
  ['preview',{accountId}],
  ['confirm',{...direct,confirmation:'I_APPROVE_DIRECT_FOR_THIS_ARM_UNTIL_STOP_V2'}],
  ['revoke',{...direct,confirmation:'I_REVOKE_DIRECT_FOR_THIS_RUN_V2'}]
 ];
 for(const [path,body] of cases){
  const v=value({path,body}),wire=await sealed(v);
  const result=await open(await f.send(wire),v);
  assert.equal(result.status,200);assert.equal(result.data.tradingAuthorized,false);
  const {options,body:actual}=f.calls.at(-1);
  assert.deepEqual(actual,body);
  assert.equal(options.path,'/rounding/direct/owner/'+path);
  assert.equal(options.hostname,'127.0.0.1');assert.equal(options.port,port);assert.equal(options.method,'POST');
  assert.equal(options.agent,false);assert.equal(options.headers.origin,local);
  assert.equal(options.headers.authorization,'Bearer '+v.token);
  assert.deepEqual(Object.keys(options.headers).sort(),['authorization','content-length','content-type','origin']);
  assert.equal((await f.send(wire)).status,403);
  assert.equal((await f.send(await sealed(value({nonce:v.nonce})))).status,403);
  assert.equal((await f.send(await sealed(value({replyKey:v.replyKey})))).status,403);
 }
 assert.equal(f.calls.length,cases.length);
 f.sim.failure=true;
 const [path,body]=cases[2],v=value({path,body}),wire=await sealed(v);
 const after=await open(await f.send(wire),v);
 assert.equal(after.status,503);assert.equal(after.data.commitOutcome,'UNKNOWN');
 assert.equal((await f.send(wire)).status,403);assert.equal(f.calls.length,cases.length+1);
});
test('denies foreign transports, unverified subjects, replay, malformed JOSE and off-list commands before local access',async t=>{
 const f=await fixture(),server=await f.open();t.after(server.close);
 const {value,sealed,open}=await clientFor(f);
 for(const headers of [{authorization:'forbidden'},{cookie:'ignored'},{origin:local},{'x-forwarded-for':'127.0.0.1'},
   {host:'127.0.0.1:18453'},{'content-length':'16385'},{'content-type':'text/plain'}]){
  assert.equal((await f.send('opaque',headers)).status,403);
 }
 for(const change of [{url:'/config?x=1'},{method:'PUT'},{socket:{localAddress:address,localPort:18453,remoteAddress:'::1'}}])
  assert.equal((await f.send('',{},change)).status,403);
 for(const changes of [{path:'held-stake/current?test'},{path:'../run'},{path:'__proto__'},{path:'confirm',body:{}},
   {body:{accountId:id}},{path:'held-stake/confirm',body:{previewDigest:'a'.repeat(64)}},
   {revision:'f'.repeat(40)},{issuedAt:Date.now()-31000},{issuedAt:Date.now()+20000},
   {nonce:'malformed'},{replyKey:'a'},{auth:'synthetic'}]){
  const v=value(changes),r=await f.send(await sealed(v));
  assert.equal(r.status,403);assert.ok(!r.text.includes(v.token));
 }
 const extra=await sealed(value(),{alg:'RSA-OAEP-256',enc:'A256GCM',kid:'x'});
 assert.equal((await f.send(extra)).status,403);
 for(const token of [await f.issue({aal:'aal1'}),await f.issue({role:'other'}),await f.issue({session_id:null}),'abc.def.ghi']){
  const v=value({token}),r=await open(await f.send(await sealed(v)),v);
  assert.equal(r.status,401);
 }
 assert.equal(f.calls.length,0);
});

test('the encrypted channel check takes no token or account and never dispatches a command',async t=>{
 const f=await fixture(),server=await f.open();t.after(server.close);
 const {value,sealed,open}=await clientFor(f);
 const empty={token:'',path:'channel/check'};
 const message=value(empty),wire=await sealed(message);
 const r=await open(await f.send(wire),message);
 assert.equal(r.status,200);
 assert.deepEqual(r.data,{ok:true,executionAuthority:'NONE',tradingAuthorized:false,releaseAuthorized:false});
 assert.equal((await f.send(wire)).status,403);
 for(const bad of [value({path:'channel/check'}),value({...empty,body:{account:'other'}}),
  value({...empty,revision:'d'.repeat(40)}),value({...empty,issuedAt:Date.now()-31000}),
  value({...empty,path:'held-stake/current'}),value({...empty,path:'confirm'})])
   assert.equal((await f.send(await sealed(bad))).status,403);
 assert.equal(f.calls.length,0);
});
