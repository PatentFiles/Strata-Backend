import assert from 'node:assert/strict';
import test, {after} from 'node:test';
import net from 'node:net';
import tls from 'node:tls';
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import {readFileSync, existsSync} from 'node:fs';
import {resolve} from 'node:path';
import type {IRouter, RequestHandler} from 'express';
import {createLocalJWKSet, exportJWK, generateKeyPair, SignJWT} from 'jose';

// Exercise actual Express routing and real JWT verification without a listener.
let networkAttempts = 0;
const denyNetwork = () => {networkAttempts++; throw Error('offline_network_forbidden');};
net.Socket.prototype.connect = denyNetwork as never;
net.Server.prototype.listen = denyNetwork as never;
tls.connect = denyNetwork as never;
http.request = http.get = denyNetwork as never;
https.request = https.get = denyNetwork as never;
dns.lookup = denyNetwork as never;
globalThis.fetch = denyNetwork as never;
after(() => assert.equal(networkAttempts, 0, 'the suite must make zero network attempts'));
process.env.DATABASE_URL = 'postgresql://offline:offline@127.0.0.1:1/offline';


const imports=Promise.all([import('./warrenExperiments'),import('../lib/strata/supabaseAuth'),import('./strataRouter')]);
const supabaseUrl='https://synthetic-project.supabase.co',owner='11111111-1111-4111-8111-111111111111',foreignOwner='99999999-9999-4999-8999-999999999999';
type Row=Record<string,unknown>;type Response={status:number;body:Row;headers:Record<string,string>};
function dispatch(router: IRouter, path: string, method = 'GET', authorization?: string, body?: unknown): Promise<Response> {
 return new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(Error('in_process_dispatch_timed_out')), 4000);
  const headers: Record<string, string> = {};
  const req = {get path(){return new URL(this.url,'https://fixture.invalid').pathname;},method, url: path, originalUrl: path, baseUrl: '', body, query: Object.fromEntries(new URL(path,'https://local.invalid').searchParams), headers: authorization ? {authorization} : {},
   header(name: string) {return (this.headers as Record<string, string>)[name.toLowerCase()];}};
  const res = {locals: {}, statusCode: 200, headersSent: false,
   setHeader(name: string, value: string) {headers[name.toLowerCase()] = value; return this;},
   status(code: number) {this.statusCode = code; return this;},
   json(value: unknown) {this.headersSent = true; clearTimeout(timer);
    // JSON serialization here catches accidental BigInt or cyclic response data.
    try {resolve({status: this.statusCode, body: JSON.parse(JSON.stringify(value)) as Row, headers});}
    catch (error) {reject(error);} return this;},
  };
  const done = (error?: unknown) => {clearTimeout(timer); error ? reject(error) :
   resolve({status: 404, body: {error: 'not_found'}, headers});};
  try {(router as unknown as {handle(req: unknown, res: unknown, done: (error?: unknown) => void): void}).handle(req, res, done);}
  catch (error) {clearTimeout(timer); reject(error);}
 });
}

const keysPromise = (async () => {
 const pair = await generateKeyPair('RS256');
 const foreignPair = await generateKeyPair('RS256');
 const publicJwk = await exportJWK(pair.publicKey);
 publicJwk.alg = 'RS256'; publicJwk.use = 'sig';
 return {pair, foreignPair, keys: createLocalJWKSet({keys: [publicJwk]})};
})();

async function token(options: {sub?: string | null; aal?: string | null; issuer?: string; audience?: string;
 expires?: number | null; foreignSignature?: boolean; futureNotBefore?: boolean} = {}) {
 const {pair, foreignPair} = await keysPromise;
 const jwt = new SignJWT({...(options.aal === null ? {} : {aal: options.aal ?? 'aal2'}), role: 'authenticated'})
  .setProtectedHeader({alg: 'RS256'}).setIssuer(options.issuer ?? `${supabaseUrl}/auth/v1`)
  .setAudience(options.audience ?? 'authenticated').setIssuedAt();
 if (options.sub !== null) jwt.setSubject(options.sub ?? owner);
 if (options.expires !== null) jwt.setExpirationTime(options.expires ?? Math.floor(Date.now()/1000) + 600);
 if (options.futureNotBefore) jwt.setNotBefore(Math.floor(Date.now()/1000) + 600);
 return jwt.sign(options.foreignSignature ? foreignPair.privateKey : pair.privateKey);
}


async function harness(isolated=false){
 const [{warrenExperimentsRouter},{createStrataAccess,verifySupabaseAccessToken},{createStrataRouter}]=await imports;
 const {keys}=await keysPromise,calls:Array<{action:string;owner:string;body?:unknown}>=[];
 const auth={verifyToken:(value:string)=>verifySupabaseAccessToken(value,{supabaseUrl,keys}),roleOf:async()=> 'STANDARD'};
 const service={status:async(o:string)=>{calls.push({action:'status',owner:o});return {ok:true};},
  performance:async(o:string)=>{calls.push({action:'performance',owner:o});return {ok:true};},
  select:async(o:string,b:unknown)=>{calls.push({action:'select',owner:o,body:b});return {ok:true};}};
 const router=isolated?createStrataRouter({...auth,warrenOnlyRuntime:true,warrenExperiments:service,
  control:{start:async()=>{throw Error('no_start');},stop:async()=>{throw Error('no_stop');},view:()=>({})}} as never):
  warrenExperimentsRouter(createStrataAccess(auth).requireUser,service as never);
 return {router,calls};
}
for(const [name,options] of [['aal1',{aal:'aal1'}],['missing aal',{aal:null}],['wrong issuer',{issuer:'https://attacker.invalid/auth/v1'}],['expired',{expires:1}],['forged signature',{foreignSignature:true}],['malformed owner',{sub:'x'}]] as const)
 test(name+' fails before any experiment read or selection',async()=>{const h=await harness(),bearer='Bearer '+await token(options);
  for(const [path,method] of [['/','GET'],['/performance','GET'],['/select','POST']])assert.equal((await dispatch(h.router,path,method,bearer,{})).status,401);
  assert.deepEqual(h.calls,[]);
 });
test('two AAL2 owners are derived from verified JWT, never a request body owner',async()=>{
 const h=await harness();for(const sub of [owner,foreignOwner]){
  const r=await dispatch(h.router,'/select','POST','Bearer '+await token({sub}),{owner:sub===owner?foreignOwner:owner});assert.equal(r.status,200);
  assert.equal(h.calls.at(-1)?.owner,sub);
 }
});
test('isolated Warren HTTP router excludes all-account developer controls and preserves owner MFA',async()=>{
 const h=await harness(true),bearer='Bearer '+await token();
 for(const path of ['/production/status','/admin/kill','/live-history?scope=all','/production/owned-execution/enable'])assert.equal((await dispatch(h.router,path,'GET',bearer)).status,404);
 assert.equal((await dispatch(h.router,'/production/protective-release/continuous-status','GET')).status,401);
 assert.equal((await dispatch(h.router,'/me/warren-experiments','GET',bearer)).status,200);
 assert.equal((await dispatch(h.router,'/me/warren-experiments/select','POST','Bearer '+await token({aal:'aal1'}),{})).status,401);
 assert.deepEqual(h.calls,[{action:'status',owner}]);
});
