// Exercise both sides of the private HTTP hop, including Express's actual
// body, origin, auth/session and response handling. No server.listen, external
// JWKS lookup, database, issuer secrets or exchange requests.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {compileFunction} from 'node:vm';
import * as http from 'node:http';
import {Duplex} from 'node:stream';
import {build} from 'esbuild';
import {SignJWT,generateKeyPair,exportJWK,createLocalJWKSet} from 'jose';

const root=import.meta.dirname;
async function bundle(contents,request){
 const result=await build({absWorkingDir:root,stdin:{resolveDir:root,contents},
  platform:'node',target:'node22',format:'cjs',bundle:true,write:false,
  plugins:[{name:'isolated-issuer-call',setup(b){
   // Make the local client function callable in this test bundle only.
   b.onLoad({filter:/\/portalIssuer\.ts$/},async({path})=>({
    loader:'ts',contents:await readFile(path,'utf8')+'\nexport {local};'
   }));
  }}]});
 const require=createRequire(import.meta.url),mod={exports:{}};
 compileFunction(result.outputFiles[0].text,['require','module','exports','__filename','__dirname'])(
  name=>name==='node:http'&&request?{...http,request}:require(name),mod,mod.exports,import.meta.filename,root);
 return mod.exports;
}
function wire(server,port){
 const peer=target=>Object.assign(new Duplex({
  read(){},write(chunk,_encoding,done){target().push(chunk);done()},
  final(done){target().push(null);done()}
 }),{localAddress:'127.0.0.1',remoteAddress:'127.0.0.1',localPort:port,remotePort:port,
     setTimeout(){return this},setNoDelay(){return this},setKeepAlive(){return this},destroySoon(){return this.end()}});
 const client=peer(()=>backend),backend=peer(()=>client);
 server.emit('connection',backend);
 return client;
}
test('private CJS client and Express read a saved policy over HTTP with verified MFA and no cash write',async()=>{
 const {reviewApp,connectHeldOwnerActions,auth,retainedDiagnostic,policyDigest}=await bundle(`
  export {reviewApp} from '../../src/direct-review/service';
  export {connectHeldOwnerActions} from '../../../../docs/qualification/held-cash-candidate/heldOwnerGate.ts';
  export * as auth from '../../src/lib/strata/supabaseAuth';
  export {retainedDiagnostic,policyDigest} from '../../src/lib/strata/directRoundingReviewEvidence';
 `);
 const owner=randomUUID(),account='strata-account-'+'a'.repeat(24),port=18452;
 const scope={custodyId:randomUUID(),runMode:true,binding:{mode:'OWNER_ONLY',diagnostic:retainedDiagnostic,
  documentationPolicyDigest:policyDigest,issuerRevision:'a'.repeat(40),issuerSourceDigest:'b'.repeat(64),
  authIssuer:'https://'+'x'.repeat(20)+'.supabase.co/auth/v1'}};
 const signer=await generateKeyPair('ES256'),keys=createLocalJWKSet({keys:[await exportJWK(signer.publicKey)]});
 const issue=subject=>new SignJWT({aal:'aal2',role:'authenticated',session_id:randomUUID()})
  .setProtectedHeader({alg:'ES256'}).setAudience('authenticated').setIssuer(scope.binding.authIssuer)
  .setSubject(subject).setExpirationTime('2m').sign(signer.privateKey);
 const calls=[],headers=[];
 let saved={owner,account,amount:1500,capital:4500,revision:3,preset:'strata-fixed-15-no-loss-cap-v1'};
 const db={async connect(){return {
  async query(sql,args){
   if(sql==='BEGIN ISOLATION LEVEL SERIALIZABLE READ ONLY'||sql==='ROLLBACK')return;
   if(sql.startsWith('SELECT session_user='))return {rows:[{valid:true}]};
   assert.match(sql,/^SELECT private\.strata_held_stake_gate_v1/);
   assert.deepEqual(args,[scope.custodyId,JSON.stringify(scope.binding),args[2],null,'{"action":"resolve"}']);
   calls.push(args[2]);
   return {rows:[{result:args[2]===owner?saved:null}]};
  },release(){}
 }}};
 const forbidden=()=>{throw Error('current must not invoke a signed cash refresh')};
 const actions=connectHeldOwnerActions(db,scope,keys,auth,{approved:async()=>true,refresh:forbidden,refreshPreview:forbidden});
 const app=reviewApp(db,scope,keys,'sb_publishable_'+'x'.repeat(24),undefined,actions);
 const server=http.createServer((req,res)=>{
  headers.push([req.method,req.url,req.headers.host,req.headers.origin,req.headers['content-length'],req.headers['content-type']]);
  app(req,res);
 });
 const {local}=await bundle('export {local} from "../../src/direct-review/portalIssuer";',(options,reply)=>{
  assert.equal(options.agent,false);assert.equal(options.hostname,'127.0.0.1');assert.equal(options.port,port);
  // Equivalent single-use pool, but HTTP frames go only to in-memory streams.
  const agent=new http.Agent({keepAlive:false});agent.createConnection=()=>wire(server,port);
  return http.request({...options,agent},reply);
 });
 const read=async subject=>local(port,'held-stake/current',await issue(subject),{},AbortSignal.timeout(3000));
 const expected=()=>({status:200,data:{ok:true,executionAuthority:'NONE',recorded:false,releaseAuthorized:false,
  tradingAuthorized:false,ownerUserId:owner,executionAccountId:account,configuredStakeCents:saved.amount,
  riskCapitalCents:saved.capital,stakeRevision:saved.revision}});
 assert.deepEqual(await read(owner),expected());
 assert.equal((await read(randomUUID())).status,403);
 saved={owner,account,amount:2000,capital:2000,revision:4,preset:'strata-cash-all-in-no-loss-v1'};
 assert.deepEqual(await read(owner),expected());
 assert.equal(calls.length,3);assert.notEqual(calls[1],owner);
 assert.equal(headers.length,3);
 for(const fields of headers)assert.deepEqual(fields,['POST','/rounding/direct/owner/held-stake/current',
  '127.0.0.1:'+port,'http://127.0.0.1:'+port,'2','application/json']);
});
