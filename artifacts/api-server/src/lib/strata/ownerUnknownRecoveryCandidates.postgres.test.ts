import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import type {IRouter} from 'express';
import {generateKeyPair,exportJWK,createLocalJWKSet,SignJWT} from 'jose';
import {createStrataAccess,verifySupabaseAccessToken} from './supabaseAuth';
import {createOwnerUnknownRecoveryRouter} from '../../routes/ownerUnknownRecoveryRouter';
import {pool} from '@workspace/db';
import {createOwnerUnknownRecoveryService} from './ownerUnknownRecoveryService';

const url=process.env.V13_DISPOSABLE_DATABASE_URL;
assert.ok(url&&url===process.env.DATABASE_URL&&/^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/.test(url),
 'only the canonical freshly-created disposable PostgreSQL destination is allowed');
const OWNER='11111111-1111-4111-8111-111111111111';
const OTHER='22222222-2222-4222-8222-222222222222';
const FIRST='33333333-3333-4333-8333-333333333333';
const SECOND='44444444-4444-4444-8444-444444444444';
const IGNORE='55555555-5555-4555-8555-555555555555';
const ticker=(id:string)=>'KXBTC15M-SYNTHETIC-'+id.slice(0,8);
async function seed(id:string,owner:string,account:string,state='UNKNOWN'){
 const market=ticker(id),crossing=market+':first',at='2026-01-01 01:02:03+00';
 await pool.query(`INSERT INTO public.v13_production_account (id,owner_user_id,subaccount,exchange_index,key_fingerprint,cash_micros,initial_cash_micros,reserved_micros)
 VALUES($1,$2,1,2,repeat('a',64),30000000,30000000,6000000) ON CONFLICT(id) DO NOTHING`,[account,owner]);
 await pool.query(`INSERT INTO public.strata_direct_entry_source (id,account_id,market_ticker,crossing_key,observed_at,oldest_source_at,closes_at,evidence_bytes,evidence_sha256)
 VALUES($1,$2,$3,$4,$5::timestamptz,$5::timestamptz,$5::timestamptz+interval '1 minute','{}',encode(sha256(convert_to('{}','UTF8')),'hex'))`,
 ['source-'+id,account,market,crossing,at]);
 await pool.query(`INSERT INTO public.v13_production_intent (id,account_id,direct_source_id,crossing_key,kind,market,side,state,request,decision,policy_hash,fee_fingerprint,capability_digest,client_order_id,reserved_micros,exit_fee_micros,terminal,created_at)
 VALUES($1,$2,$3,$4,'ENTRY',$5,'NO',$6,'{}','{}','policy','fee','capability',$7,6000000,0,$6='TERMINAL',$8::timestamptz)`,
 [id,account,'source-'+id,crossing,market,state,'client-'+id,at]);
}
type Row = Record<string, unknown>;
type Response = {status: number; body: Row; headers: Record<string, string>};

// No network, supertest, listen(), or HTTP request is used. Express Router.handle
// receives precisely the request/res.locals semantics used by the middleware.
function dispatch(router: IRouter, path: string, method = 'GET', authorization?: string, body?: unknown): Promise<Response> {
 return new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(Error('in_process_dispatch_timed_out')), 4000);
  const headers: Record<string, string> = {};
  const req = {method, url: path, originalUrl: path, baseUrl: '', body, query: Object.fromEntries(new URL(path,'https://local.invalid').searchParams), headers: authorization ? {authorization} : {},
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

after(async()=>{await pool.end();});
test('native PostgreSQL returns only the signed owners reserved UNKNOWN entry, with no worker or writer',async()=>{
 await seed(FIRST,OWNER,'synthetic-a');
 await seed(SECOND,OTHER,'synthetic-b');
 await seed(IGNORE,OWNER,'synthetic-a','TERMINAL');
 await pool.query('CREATE ROLE strata_candidate_fixture_read NOLOGIN');
 await pool.query('GRANT SELECT ON public.v13_production_account, public.v13_production_intent TO strata_candidate_fixture_read');
 const client=await pool.connect();
 try{
 await client.query('BEGIN READ ONLY');
 await client.query('SET LOCAL ROLE strata_candidate_fixture_read');
 let dbReads=0;const calls:string[]=[];
 const service=createOwnerUnknownRecoveryService({
  db:{query:(sql:string,args:unknown[])=>{dbReads++;assert.match(sql,/^SELECT/);return client.query(sql,args);},connect:()=>{calls.push('write');throw Error('write_forbidden');}},
  now:Date.now,isScheduled:()=>{calls.push('worker');return false;},
  material:async()=>{calls.push('signer');throw Error('signing_not_authorized');},
  readFeeds:async()=>{calls.push('exchange');throw Error('provider_not_authorized');}
 } as never);
 const first=await service.candidates(OWNER),other=await service.candidates(OTHER);
 assert.equal(first.ok,true,JSON.stringify(first));
 assert.equal(other.ok,true,JSON.stringify(other));
 assert.deepEqual(first.candidates.map(c=>c.intentId),[FIRST]);
 assert.deepEqual(other.candidates.map(c=>c.intentId),[SECOND]);
 assert.equal(first.tradingAuthorized,false);
 assert.equal(first.ordersSubmitted,false);
 assert.deepEqual(calls,[]);assert.equal(dbReads,2);

 const issuer='https://synthetic-project.supabase.co';
 const pair=await generateKeyPair('RS256'),jwk=await exportJWK(pair.publicKey);jwk.alg='RS256';jwk.use='sig';
 const keys=createLocalJWKSet({keys:[jwk]});
 const ownToken=async (subject:string,aal='aal2')=>'Bearer '+await new SignJWT({aal,role:'authenticated'})
  .setProtectedHeader({alg:'RS256'}).setIssuer(issuer+'/auth/v1').setAudience('authenticated')
  .setSubject(subject).setIssuedAt().setExpirationTime('5m').sign(pair.privateKey);
 const {requireUser}=createStrataAccess({verifyToken:value=>verifySupabaseAccessToken(value,{supabaseUrl:issuer,keys}),
   roleOf:async()=> 'STANDARD'});
 const route=createOwnerUnknownRecoveryRouter(requireUser,service);
 const a=await dispatch(route,'/candidates','GET',await ownToken(OWNER)),b=await dispatch(route,'/candidates','GET',await ownToken(OTHER));
 assert.equal(a.status,200,JSON.stringify(a));
 assert.equal(b.status,200,JSON.stringify(b));
 assert.equal(a.headers['cache-control'],'private, no-store');
 assert.deepEqual((a.body.candidates as Array<{intentId:string}>).map(c=>c.intentId),[FIRST]);
 assert.deepEqual((b.body.candidates as Array<{intentId:string}>).map(c=>c.intentId),[SECOND]);
 assert.equal((await dispatch(route,'/candidates','GET',await ownToken(OWNER,'aal1'))).status,401);
 assert.equal((await dispatch(route,'/candidates?ownerId='+OTHER,'GET',await ownToken(OWNER))).status,400);
 assert.deepEqual(calls,[]);assert.equal(dbReads,4);
 const privilege=await client.query("SELECT current_user AS role, has_table_privilege(current_user,'public.v13_production_intent','INSERT,UPDATE,DELETE') AS can_write");
 assert.deepEqual(privilege.rows,[{role:'strata_candidate_fixture_read',can_write:false}]);
 }finally{try{await client.query('ROLLBACK');}finally{client.release();}}
});
