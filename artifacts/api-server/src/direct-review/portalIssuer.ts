// Private owner portal, opt-in only on the paired issuer process. The API
// transports opaque ciphertext. No forwarded identity, headers, URLs or cookies.
import {createServer,request,type IncomingMessage,type ServerResponse} from 'node:http';
import {networkInterfaces} from 'node:os';
import {isIPv6} from 'node:net';
import {performance} from 'node:perf_hooks';
import {once} from 'node:events';
import {base64url,CompactEncrypt,compactDecrypt,decodeJwt,exportJWK,generateKeyPair} from 'jose';
import {BUILD_PROVENANCE} from '../lib/buildProvenance';
import {remoteJwks,verifySupabaseAccessToken} from '../lib/strata/supabaseAuth';
import {isAccount,isDigest,isUser,policyDigest,retainedDiagnostic,sha256} from '../lib/strata/directRoundingReviewEvidence';
import {OWNER_APPROVE_RUN,OWNER_REVOKE_RUN} from './decision';
import {stagedService} from './stagedService';
import type {IssuerScope} from './config';

declare const __STRATA_PRIVATE_OWNER_BUILD__:boolean;
const domain='strata-direct-review.railway.internal',privatePort=18453;
const routes=Object.freeze({
 'held-stake/current':'/rounding/direct/owner/held-stake/current',
 'held-stake/preview':'/rounding/direct/owner/held-stake/preview',
 'held-stake/confirm':'/rounding/direct/owner/held-stake/confirm',
 preview:'/rounding/direct/owner/preview',
 confirm:'/rounding/direct/owner/confirm',
 revoke:'/rounding/direct/owner/revoke'
});
type Action=keyof typeof routes;
type Row=Record<string,unknown>;
type Result={status:number;data:Row};
const privateAddress=(a:unknown):a is string=>typeof a==='string'&&isIPv6(a)&&/^f[cd][0-9a-f]{2}:/i.test(a)&&!a.includes('%');
const uuid4=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
function check(v:unknown):asserts v{if(v!==true)throw Error('portal_refused')}
function exact(v:unknown,keys:string):asserts v is Row{
 const expected=keys?keys.split(' '):[];
 check(!!v&&typeof v==='object'&&Object.getPrototypeOf(v)===Object.prototype&&
   Object.keys(v).length===expected.length&&expected.every(k=>Object.hasOwn(v,k)));
}
function canonical(bytes:Uint8Array):unknown{
 const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
 const value:unknown=JSON.parse(text);
 check(JSON.stringify(value)===text);
 return value;
}
function authority(scope:IssuerScope,port:number,key:string){
 const b=scope.binding,e=process.env,m=BUILD_PROVENANCE;
 check(typeof __STRATA_PRIVATE_OWNER_BUILD__!=='undefined'&&__STRATA_PRIVATE_OWNER_BUILD__===true&&
  process.argv.length===3&&process.argv[2]==='--serve-managed'&&
  e.NODE_ENV==='production'&&e.RAILWAY_GIT_BRANCH==='main'&&e.NODE_TLS_REJECT_UNAUTHORIZED!=='0'&&
  m?.provenance==='git-at-build'&&m.dirty===false&&m.executionAuthority==='NONE'&&
  /^[0-9a-f]{40}$/.test(m.tree??'')&&/^[0-9a-f]{40}$/.test(b.issuerRevision)&&m.revision===b.issuerRevision&&
  b.issuerSourceDigest===m.sourceSha256&&isDigest(b.issuerSourceDigest)&&
  e.RAILWAY_GIT_COMMIT_SHA===b.issuerRevision&&e.RAILWAY_PRIVATE_DOMAIN===domain&&
  !e.RAILWAY_PUBLIC_DOMAIN&&!e.RAILWAY_TCP_PROXY_DOMAIN&&
  b.projectId===stagedService.projectId&&e.RAILWAY_PROJECT_ID===b.projectId&&
  b.environmentId===stagedService.environmentId&&e.RAILWAY_ENVIRONMENT_ID===b.environmentId&&
  b.serviceId===stagedService.serviceId&&e.RAILWAY_SERVICE_ID===b.serviceId&&
  b.authIssuer===stagedService.authIssuer&&e.STRATA_DIRECT_REVIEW_SUPABASE_ORIGIN===new URL(b.authIssuer).origin&&
  Object.isFrozen(scope)&&Object.isFrozen(b)&&scope.runMode===true&&b.mode==='OWNER_ONLY'&&
  b.diagnostic===retainedDiagnostic&&b.documentationPolicyDigest===policyDigest&&
  isUser(scope.custodyId)&&scope.custodyId===e.STRATA_DIRECT_REVIEW_CUSTODY_ID&&
  e.STRATA_C52_OWNER_PORTAL_ENABLED==='true'&&e.STRATA_DIRECT_OWNER_REVIEW_ENABLED==='true'&&
  e.STRATA_DIRECT_HELD_CASH_ENABLED==='true'&&e.STRATA_DIRECT_HELD_CASH_SHA===b.issuerRevision&&
  e.STRATA_DIRECT_CHAMPION_IOC_V2_SHA===b.issuerRevision&&e.STRATA_DIRECT_OWNER_RUN_SHA===b.issuerRevision&&
  e.STRATA_DIRECT_OWNER_PUBLISHABLE_KEY===key&&/^sb_publishable_[A-Za-z0-9_-]{16,160}$/.test(key)&&
  ['LIVE_EXECUTION_ENABLED','V13_PRODUCTION_EXECUTION_ENABLED','FORWARD_TEST_PRODUCTION_WORKER_ENABLED']
   .every(name=>e[name]===undefined||e[name]==='false')&&
  ['DATABASE_URL','V13_DISPOSABLE_DATABASE_URL','SUPABASE_SERVICE_ROLE_KEY','PGPASSWORD','KALSHI_PRIVATE_KEY','KALSHI_API_KEY_ID']
   .every(name=>e[name]===undefined)&&
  port===Number(e.PORT??'8080')&&Number.isInteger(port)&&port>0&&port<65536&&port!==privatePort);
}

// The receiving application repeats validation, independently checks its
// authenticated AAL2 session and applies the existing account and SQL gates.
function command(path:unknown,body:unknown):asserts path is Action{
 check(typeof path==='string'&&Object.hasOwn(routes,path));
 if(path==='held-stake/current')return exact(body,'');
 if(path==='held-stake/preview'){
  exact(body,'configuredStakeCents revision policyConfirmation presetSelection');
  const {configuredStakeCents:n,revision:r,presetSelection:p}=body;
  exact(p,'presetId presetRevision capitalBudgetCents');
  check(typeof n==='number'&&Number.isSafeInteger(n)&&n>=500&&n<=2500000&&
   typeof r==='number'&&Number.isSafeInteger(r)&&r>=1&&r<2147483647&&
   body.policyConfirmation==='I_APPROVE_MY_OWN_STAKE_RISK_POLICY_REVISION'&&
   p.presetId==='strata-cash-all-in-no-loss-v1'&&p.presetRevision===1&&p.capitalBudgetCents===n);
 }else if(path==='held-stake/confirm'){
  exact(body,'previewDigest confirmation modelConsent stakeConsent');
  check(isDigest(body.previewDigest)&&body.confirmation==='APPROVE_CHAMPION_CEILING_V2_WITH_HOLD'&&
   body.modelConsent==='BIND_SAME_HISTORICAL_FEE_SOURCE_TO_CHAMPION_POLICY_V1'&&
   body.stakeConsent==='APPROVE_HELD_CHAMPION_CASH_ALL_IN_V1');
 }else if(path==='preview'){
  exact(body,'accountId');check(isAccount(body.accountId));
 }else{
  exact(body,'accountId confirmation previewDigest diagnosticDigest documentationPolicyDigest');
  check(isAccount(body.accountId)&&isDigest(body.previewDigest)&&
   body.confirmation===(path==='confirm'?OWNER_APPROVE_RUN:OWNER_REVOKE_RUN)&&
   body.diagnosticDigest===retainedDiagnostic.receiptDigest&&body.documentationPolicyDigest===policyDigest);
 }
}

const allowHeaders=new Set(['host','content-length','content-type','connection','user-agent',
 'accept','accept-encoding','accept-language','sec-fetch-mode','cache-control','pragma']);
function transport(req:IncomingMessage,address:string){
 check(req.socket.localAddress===address&&req.socket.localPort===privatePort&&
  privateAddress(req.socket.remoteAddress)&&req.httpVersion==='1.1'&&
  req.headers.host===domain+':'+privatePort&&
  Object.entries(req.headersDistinct).every(([k,v])=>allowHeaders.has(k)&&v?.length===1));
 if(req.method==='GET'&&req.url==='/config'){
  check(!req.headers['content-type']&&(req.headers['content-length']??'0')==='0');
  return 0;
 }
 const len=req.headers['content-length']??'';
 check(req.method==='POST'&&req.url==='/action'&&req.headers['content-type']==='application/jose'&&
  /^[1-9]\d{0,4}$/.test(len)&&Number(len)<=16384);
 return Number(len);
}
async function boundedBody(req:IncomingMessage,max:number){
 const chunks:Buffer[]=[];
 let n=0;
 for await(const chunk of req){
  check(Buffer.isBuffer(chunk));
  n+=chunk.length;check(n<=max);chunks.push(chunk);
 }
 check(req.complete&&n>0&&req.rawTrailers.length===0);
 return Buffer.concat(chunks,n);
}

// One newly constructed request, fixed destination and allowlisted operation.
// No redirects, cookie jar, retry, caller headers or outbound host selection.
function local(port:number,action:Action,token:string,body:unknown,signal:AbortSignal):Promise<Result>{
 const json=JSON.stringify(body);
 check(Buffer.byteLength(json)<=4096&&!signal.aborted);
 return new Promise((resolve,reject)=>{
  const req=request({hostname:'127.0.0.1',family:4,port,method:'POST',path:routes[action],
   agent:false,signal,headers:{'content-type':'application/json','content-length':Buffer.byteLength(json),
    origin:'http://127.0.0.1:'+port,authorization:'Bearer '+token}},response=>{
   void (async()=>{
    const status=response.statusCode;
    check(typeof status==='number'&&[200,400,401,403,503].includes(status)&&
      response.headers['content-type']?.split(';')[0]==='application/json');
    const bytes=await boundedBody(response,16384);
    const data:Row=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
    check(!!data&&typeof data==='object'&&!Array.isArray(data)&&data.ok===(status===200)&&
     data.tradingAuthorized===false&&data.releaseAuthorized===false&&
     (!Object.hasOwn(data,'executionAuthority')||data.executionAuthority==='NONE'));
    return {status,data};
   })().then(resolve,()=>{response.destroy();reject(Error('portal_local_response_unavailable'))});
  });
  req.on('error',()=>reject(Error('portal_local_connection_unavailable')));
  req.end(json);
 });
}
function rememberOnce(){
 const seen=new Map<string,{time:number;expires:number}>();
 return (nonce:string,replyKey:string,issuedAt:number)=>{
  const now=Date.now(),time=performance.now();
  for(const [key,v] of seen)if(now>v.expires&&time-v.time>32000)seen.delete(key);
  const hash=sha256(replyKey);
  check(seen.size<4096&&!seen.has(nonce)&&!seen.has(hash));
  const expiry={time,expires:issuedAt+30000};
  seen.set(nonce,expiry);seen.set(hash,expiry);
 };
}
const unavailable={ok:false,reason:'verified_aal2_required',tradingAuthorized:false,releaseAuthorized:false};
const uncertain={ok:false,reason:'read_back_before_retry',recorded:null,reviewRecorded:null,
 uncertain:true,commitOutcome:'UNKNOWN',tradingAuthorized:false,releaseAuthorized:false};
const recent=(ms:unknown):ms is number=>typeof ms==='number'&&Number.isSafeInteger(ms)&&Date.now()-ms<=30000&&ms-Date.now()<=2000;
const closedHeaders={'cache-control':'private, no-store','x-content-type-options':'nosniff',connection:'close'};
function send(res:ServerResponse,status:number,type:string,body:string){
 if(!res.destroyed&&!res.writableEnded&&!res.headersSent){
  res.writeHead(status,{...closedHeaders,'content-type':type,'content-length':Buffer.byteLength(body)});
  res.end(body);
 }
}
function refused(res:ServerResponse){
 send(res,403,'application/json','{"ok":false,"reason":"portal_request_refused"}');
}

export async function startPortalIssuer(scope:IssuerScope,port:number,publishableKey:string):Promise<{close:()=>Promise<void>}>{
 const active=()=>authority(scope,port,publishableKey);
 active();
 // Bind only the container's private ULA. Public, wildcard, dual-stack and
 // ambiguous bindings are refused, including during a staged deployment.
 const ips=[...new Set(Object.values(networkInterfaces()).flatMap(iface=>
  (iface??[]).filter(i=>!i.internal&&i.family==='IPv6'&&privateAddress(i.address)).map(i=>i.address)))];
 if(ips.length!==1)throw Error('portal_private_interface_unavailable');
 const address=ips[0]!;
 const {issuerRevision:revision,authIssuer:auth}=scope.binding;
 const origin=new URL(auth).origin,keys=remoteJwks(origin),consume=rememberOnce();
 // Isolate the public handshake budget from authenticated account requests.
 const consumeProbe=rememberOnce();
 const pair=await generateKeyPair('RSA-OAEP-256',{modulusLength:3072,extractable:false});
 const {kty,n,e}=await exportJWK(pair.publicKey);
 check(kty==='RSA'&&typeof n==='string'&&base64url.decode(n).length===384&&e==='AQAB');
 const config=JSON.stringify({revision,auth,key:publishableKey,publicKey:{kty,n,e}});
 const handle=async(req:IncomingMessage,res:ServerResponse)=>{
  active();
  const size=transport(req,address);
  if(!size)return send(res,200,'application/json',config);
  const raw=await boundedBody(req,size);
  check(raw.length===size);
  const compact=raw.toString('latin1');
  check(/^[\w-]+(?:\.[\w-]+){4}$/.test(compact));
  const header=canonical(base64url.decode(compact.split('.')[0]!));
  exact(header,'alg enc');
  check(header.alg==='RSA-OAEP-256'&&header.enc==='A256GCM');
  const {plaintext}=await compactDecrypt(compact,pair.privateKey,{
   keyManagementAlgorithms:['RSA-OAEP-256'],contentEncryptionAlgorithms:['A256GCM']});
  const q=canonical(plaintext);
  exact(q,'revision nonce issuedAt path token body replyKey');
  const {nonce,issuedAt,path,token,body,replyKey}=q;
  check(q.revision===revision&&typeof nonce==='string'&&uuid4.test(nonce)&&recent(issuedAt)&&
    typeof token==='string'&&token.length<=8192&&
    typeof replyKey==='string'&&/^[\w-]{43}$/.test(replyKey));
  const secret=base64url.decode(replyKey);
  check(secret.length===32&&base64url.encode(secret)===replyKey);
  // Prove the exact browser POST, private transport and sealed reply before
  // presenting a login. This branch has no identity or application handler.
  if(path==='channel/check'){
   exact(body,'');
   check(token===''&&recent(issuedAt)&&!res.destroyed&&!req.aborted);
   active();
   consumeProbe(nonce,replyKey,issuedAt);
   return reply({status:200,data:{ok:true,executionAuthority:'NONE',tradingAuthorized:false,releaseAuthorized:false}});
  }
  check(/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token));
  command(path,body);
  let result:Result;
  try{
   const who=await verifySupabaseAccessToken(token,{supabaseUrl:origin,keys});
   const claims=decodeJwt(token);
   check(who.issuer===auth&&who.audience==='authenticated'&&who.aal==='aal2'&&isUser(who.subject)&&
    claims.sub===who.subject&&claims.role==='authenticated'&&isUser(claims.session_id)&&
    typeof claims.exp==='number'&&Number.isSafeInteger(claims.exp*1000)&&claims.exp*1000>Date.now());
  }catch{
   return reply({status:401,data:unavailable});
  }
  // Consume only after independent authentication, synchronously, before
  // dispatch. The keypair and replay cache share this server's lifetime.
  active();
  check(recent(issuedAt)&&!res.destroyed&&!req.aborted);
  consume(nonce,replyKey,issuedAt);
  const abort=new AbortController();
  const stop=()=>abort.abort();
  res.once('close',stop);
  try{
   result=await local(port,path,token,body,AbortSignal.any([abort.signal,AbortSignal.timeout(25000)]));
  }catch{
   result={status:503,data:uncertain};
  }finally{res.off('close',stop)}
  await reply(result);
  async function reply({status,data}:Result){
   const bytes=Buffer.from(JSON.stringify({revision,nonce,status,data}));
   const encrypted=await new CompactEncrypt(bytes).setProtectedHeader({alg:'dir',enc:'A256GCM'}).encrypt(secret);
   send(res,200,'application/jose',encrypted);
  }
 };
 let busy=0;
 const server=createServer({maxHeaderSize:4096,headersTimeout:5000,requestTimeout:8000,keepAliveTimeout:1000},(req,res)=>{
  if(busy>=8)return refused(res);
  busy++;
  void handle(req,res).catch(()=>refused(res)).finally(()=>{busy--});
 });
 server.maxConnections=24;
 server.maxRequestsPerSocket=1;
 server.on('checkContinue',(_req,res)=>refused(res));
 server.on('clientError',(_err,socket)=>socket.destroy());
 active();
 server.listen({host:address,port:privatePort,ipv6Only:true,exclusive:true});
 try{
  await once(server,'listening');
  active();
  const bound=server.address();
  check(!!bound&&typeof bound==='object'&&bound.address===address&&bound.port===privatePort);
 }catch{
  server.close();
  throw Error('portal_private_listener_unavailable');
 }
 server.on('error',()=>{server.close();console.error('portal_private_listener_closed')});
 console.info(JSON.stringify({event:'portal_issuer_ready',revision,privateIPv6:true,executionAuthority:'NONE'}));
 let ending:Promise<void>|undefined;
 return Object.freeze({close:()=>ending??=new Promise<void>(resolve=>server.close(()=>resolve()))});
}
