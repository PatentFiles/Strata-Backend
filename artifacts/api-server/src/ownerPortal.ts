// Public Strata owner UI. The isolated issuer remains on the private network.
// No general URL forwarding, shared Wallets session, account selector, cookies,
// keys for signing, order handler, or credential-bearing headers cross this edge.
import type { Express, Request, Response } from 'express';
import { request } from 'node:http';
import { lookup } from 'node:dns/promises';
import { isIPv6 } from 'node:net';
import { BUILD_PROVENANCE } from './lib/buildProvenance';

declare const __STRATA_OWNER_UI__: {html:string;script:string};
const site='strata-backend-production-e38b.up.railway.app';
const remote='strata-direct-review.railway.internal';
const issuer='https://wqsmfbzfbiilhtzpqbrb.supabase.co/auth/v1';
const start='/c52/';
const shape=/^[\w-]+\.[\w-]+\.[\w-]+\.[\w-]+\.[\w-]+$/;
const replyShape=/^[\w-]+\.\.[\w-]+\.[\w-]+\.[\w-]+$/;
function check(ok:unknown):asserts ok { if(!ok)throw Error('owner_portal_unavailable') }
function ready(){
 const e=process.env,b=BUILD_PROVENANCE;
 check(e.NODE_ENV==='production'&&e.STRATA_EXECUTION_RUNTIME_ROLE==='CHAMPION'&&
  e.STRATA_C52_OWNER_PORTAL_ENABLED==='true'&&e.STRATA_DIRECT_HELD_CASH_ENABLED==='true'&&
  e.RAILWAY_PROJECT_ID==='e254aec8-5b93-4938-b344-1020d5f854b4'&&e.RAILWAY_ENVIRONMENT_ID==='76dec66a-693b-41b3-9a28-70278bad6a8f'&&
  e.RAILWAY_SERVICE_ID==='9a58fc83-23bb-470a-9b1d-4be1f7931348'&&e.RAILWAY_GIT_BRANCH==='main'&&
  b?.dirty===false&&b.provenance==='git-at-build'&&b.executionAuthority==='NONE'&&
  b.revision&&/^[0-9a-f]{40}$/.test(b.revision)&&/^[0-9a-f]{40}$/.test(b.tree??'')&&
  e.RAILWAY_GIT_COMMIT_SHA===b.revision&&e.STRATA_DIRECT_HELD_CASH_SHA===b.revision&&
  e.STRATA_DIRECT_OWNER_RUN_SHA===b.revision&&e.STRATA_DIRECT_CHAMPION_IOC_V2_SHA===b.revision&&
  e.NODE_TLS_REJECT_UNAUTHORIZED!=='0'&&!e.STRATA_DIRECT_REVIEW_DB_PASSWORD&&
  ['LIVE_EXECUTION_ENABLED','V13_PRODUCTION_EXECUTION_ENABLED','FORWARD_TEST_PRODUCTION_WORKER_ENABLED'].every(k=>e[k]==='false'));
 return b!.revision!;
}
function validateConfig(raw:string){
 const {auth,key,revision,publicKey:p}=JSON.parse(raw);
 check(issuer===auth&&ready()===revision&&typeof key==='string'&&/^sb_publishable_[A-Za-z0-9_-]{16,160}$/.test(key)&&
  p?.kty==='RSA'&&p.e==='AQAB'&&typeof p.n==='string'&&/^[a-zA-Z0-9_-]{512}$/.test(p.n));
 // Return only these fields. Never reflect unexpected upstream content.
 return {auth:issuer,key,revision,publicKey:{kty:'RSA',n:p.n,e:'AQAB'}};
}
async function exchange(envelope?:string):Promise<string>{
 const post=envelope!==undefined;
 const {address}=await lookup(remote,{family:6});
 check(isIPv6(address)&&/^f[cd][0-9a-f]{2}:/i.test(address));
 const type=post?'application/jose':'application/json';
 return new Promise((resolve,reject)=>{
  const req=request({hostname:address,family:6,port:18453,method:post?'POST':'GET',
   path:post?'/action':'/config',agent:false,maxHeaderSize:4096,
   headers:{host:remote+':18453',connection:'close',...(post?{'content-type':type,'content-length':Buffer.byteLength(envelope!)}:{})},
   signal:AbortSignal.timeout(post?28500:5000)},res=>{
    res.on('error',reject);
    if(res.statusCode!==200||res.headers['content-type']?.split(';')[0]!==type||
       res.headers['content-encoding']||res.headers['set-cookie']||res.headers.location){
     res.destroy();reject(Error('owner_response_refused'));return;
    }
    let body='';
    res.setEncoding('utf8');
    res.on('data',(s:string)=>{
     body+=s;
     if(body.length>(post?65536:4096)){res.destroy();reject(Error('owner_response_too_large'))}
    });
    res.on('end',()=>{if(res.complete)resolve(body);else reject(Error('owner_response_incomplete'))});
   });
  req.on('error',reject);req.end(envelope);
 });
}
async function read(req:Request){
 let size=0;const chunks:Buffer[]=[];
 for await(const value of req){
  const part=Buffer.from(value);size+=part.length;
  check(size<=16384);chunks.push(part);
 }
 const data=Buffer.concat(chunks).toString('utf8');
 check(shape.test(data)&&size===data.length);
 return data;
}
function secure(res:Response){
 res.set({'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff',
  'X-Frame-Options':'DENY','Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Resource-Policy':'same-origin',
  'Permissions-Policy':'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self' "+
   new URL(issuer).origin+"; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; object-src 'none'"});
}
export function mountOwnerPortal(app:Express){
 if(process.env.STRATA_C52_OWNER_PORTAL_ENABLED!=='true'||process.env.STRATA_EXECUTION_RUNTIME_ROLE!=='CHAMPION')return;
 const revision=ready();
 check(typeof __STRATA_OWNER_UI__!=='undefined'&&__STRATA_OWNER_UI__.html&&__STRATA_OWNER_UI__.script);
 let active=0;
 app.use('/c52',async(req,res)=>{
  secure(res);
  const path=req.originalUrl;
  const get=req.method==='GET',post=req.method==='POST'&&path===start+'action';
  if(req.get('host')!==site||req.get('x-forwarded-proto')!=='https'||
     req.headersDistinct.host?.length!==1||req.headersDistinct['x-forwarded-proto']?.length!==1||
     req.get('authorization')||req.get('proxy-authorization')||req.get('content-encoding')||
     (!get&&!post)||req.get('upgrade')||req.get('transfer-encoding')||
     (get&&(req.get('content-length')??'0')!=='0')){
   res.sendStatus(403);return;
  }
  if(get&&path===start){res.type('html').send(__STRATA_OWNER_UI__.html);return}
  const sameSite=req.get('sec-fetch-site');
  if(sameSite&&sameSite!=='same-origin'){res.sendStatus(403);return}
  if(get&&path===start+'client.js'){res.type('application/javascript').send(__STRATA_OWNER_UI__.script);return}
  if((get&&path!==start+'config')||(post&&(
    req.get('origin')!=='https://'+site||req.headersDistinct.origin?.length!==1||
    req.headersDistinct['content-type']?.length!==1||req.get('content-type')!=='application/jose'||
    !/^[1-9]\d{0,4}$/.test(req.get('content-length')??'')||Number(req.get('content-length'))>16384))){
   res.sendStatus(403);return;
  }
  if(active>=12){res.sendStatus(429);return}
  active++;
  try{
   check(ready()===revision);
   const data=await exchange(post?await read(req):undefined);
   check(ready()===revision);
   if(post){check(replyShape.test(data));res.type('application/jose').send(data)}
   else res.json(validateConfig(data));
  }catch{
   if(!res.headersSent&&!res.destroyed)res.sendStatus(503);
  }finally{active--}
 });
 console.info(JSON.stringify({event:'c52_owner_page_ready',revision,execution:'NONE'}));
}
