// Offline issuer wiring tests. Run in the candidate tree with Node 24.
// The only inputs are source code and a query double. No PostgreSQL access.
import {registerHooks} from 'node:module';
import {test} from 'node:test';
import assert from 'node:assert/strict';

const base=new URL('../../../artifacts/api-server/src/direct-review/',import.meta.url);
const hooks=registerHooks({resolve(name,ctx,next){
 if(ctx.parentURL?.startsWith(base.href)){
  if(name==='./config')return {shortCircuit:true,url:'data:text/javascript,'+encodeURIComponent(
    'export const login="strata_direct_review_service",writer="strata_direct_review_writer"')};
  if(name==='../lib/strata/directRoundingReviewEvidence')return {shortCircuit:true,url:'data:text/javascript,'+encodeURIComponent(
    'export const policyDigest="synthetic",retainedDiagnostic={receiptDigest:"synthetic"}')};
  if(name==='./pricePreflight'||name==='./heldGatePreflight')return next(name+'.ts',ctx);
 }
 return next(name,ctx);
}});
const {checkIssuerRoles}=await import(new URL('preflight.ts',base)).finally(()=>hooks.deregister());
const {heldGate,heldRunSource}=await import(new URL('heldGatePreflight.ts',base));
const previous='aefcc9cc91ff4ba059b781fa16fcfce35ccdef88cbe61bfbc13e537bf2f03bd1';
const guards=['27b621e70399b2881630961edc0a397441c1e8bd9bceb59742b6849224beb39a','aaf959daaede5b07a2142a6c079e3ffdadf074a515de1e278d40eceea0250729'];
const marker='c'.repeat(40);
const keys=['RAILWAY_GIT_COMMIT_SHA','STRATA_DIRECT_OWNER_RUN_SHA','STRATA_DIRECT_CHAMPION_IOC_V2_SHA'];
function scope(t){
 for(const k of keys){
   const old=process.env[k]; t.after(()=>{if(old===undefined)delete process.env[k];else process.env[k]=old});
   process.env[k]=marker;
 }
}
function setup(fail,extra=false){
 const calls=[];
 return {calls,async query(q,v=[]){
   const fields=q.match(/AS (paired|permitted|ok)\s*$/i);
   const name=fields?.[1];
   if(!name){
     if(q.startsWith("SELECT current_setting('search_path')"))return {rows:[{path:'old'}]};
     if(q.startsWith("SET LOCAL")||q.startsWith("SELECT pg_catalog.set_config"))return {rows:[]};
     throw Error("unexpected SQL");
   }
   assert.equal(Math.max(...Array.from(q.matchAll(/\$(\d+)/g),m=>Number(m[1]))),v.length);
   calls.push({q,v,name});
   const row={[name]:name!==fail||extra};
   return {rows:name===fail&&extra?[row,row]:[row]};
 }};
}
test('legacy preflight keeps existing isolation, source, table count and gate checks',async t=>{
 scope(t);
 const db=setup();
 assert.equal(await checkIssuerRoles(db,true),true);
 assert.deepEqual(db.calls.map(c=>c.name),['permitted','ok']);
 const [run,price]=db.calls;
 assert.ok(run.q.includes(previous)&&!run.q.includes(heldRunSource)&&!run.q.includes('serializable'));
 assert.equal(JSON.parse(run.v[2]).length,7);assert.equal(JSON.parse(price.v[0]).length,19);
 assert.ok(!guards.some(g=>price.q.includes(g)));
 assert.ok(!run.v.includes(heldGate)&&!price.v.includes(heldGate));
});
test('an already pinned catalog avoids only path changes and retains all privilege checks',async t=>{
 scope(t);
 for(const path of ['pg_catalog','old']){
  for(const failed of [undefined,'paired','ok']){
   const db=setup(failed),changes=[];
   const client={async query(q,v){
    if(q.startsWith("SELECT current_setting('search_path')"))return {rows:[{path}]};
    if(q.startsWith('SET LOCAL')||q.startsWith('SELECT pg_catalog.set_config'))changes.push([q,v]);
    return db.query(q,v);
   }};
   assert.equal(await checkIssuerRoles(client,true,true),!failed);
   assert.deepEqual(db.calls.map(x=>x.name),failed==='paired'?['permitted','paired']:['permitted','paired','ok']);
   assert.equal(changes.length,path==='pg_catalog'?0:2);
   if(changes.length)assert.deepEqual(changes.at(-1)[1],[path]);
  }
 }
});
test('queue and both gated SQL profiles, current guard pins and restriction checks are joined',async t=>{
 scope(t);
 const db=setup();
 assert.equal(await checkIssuerRoles(db,true,true),true);
 assert.deepEqual(db.calls.map(x=>x.name),['permitted','paired','ok']);
 const [run,pair,price]=db.calls;
 assert.ok(run.q.includes(heldRunSource)&&!run.q.includes(previous)&&run.q.includes('serializable'));
 assert.equal(run.v.at(-1),heldGate);assert.equal(price.v.at(-1),heldGate);
 assert.ok(guards.every(g=>price.q.includes(g)));
 const all=JSON.parse(pair.v[4]),direct=JSON.parse(run.v[2]),policy=JSON.parse(price.v[0]);
 assert.deepEqual(all,[...direct,...policy]);assert.equal(direct.length,13);assert.equal(policy.length,27);
 for(const key of ['proargnames','proisstrict','provolatile','proconfig','prosecdef','proowner','prosrc','is_grantable','rolbypassrls','polwithcheck','has_column_privilege'])
   assert.ok(pair.q.includes(key));
 assert.equal(direct.find(x=>x.rel==='private.strata_held_cash_request_v1').upd,'');
 assert.equal(direct.find(x=>x.rel==='private.strata_held_cash_reply_v1').ins,'');
 assert.ok(pair.q.includes('private.strata_held_cash_queue_v1(uuid,jsonb,uuid,text,jsonb)'));
 assert.equal(direct.find(x=>x.rel==='private.strata_owner_arm_attempt').lock_only,true);
 assert.equal(policy.find(x=>x.rel==='private.kalshi_account_worker_lease').lock_only,true);
});
test('missing or mismatched release, invalid mode, and any denied stage fail closed',async t=>{
 scope(t);
 for(const k of keys){
   process.env[k]='b'.repeat(40);const db=setup();
   assert.equal(await checkIssuerRoles(db,true,true),false);assert.equal(db.calls.length,0);
   process.env[k]=marker;
 }
 assert.equal(await checkIssuerRoles(setup(),false,true),false);
 assert.equal(await checkIssuerRoles(setup(),true,'true'),false);
 for(const stage of ['permitted','paired','ok']){
   assert.equal(await checkIssuerRoles(setup(stage),true,true),false);
   assert.equal(await checkIssuerRoles(setup(stage,true),true,true),false);
 }
});

test('the private service readiness path derives its installed profile from the exact held SHA',async t=>{
 scope(t);
 const key='STRATA_DIRECT_HELD_CASH_SHA';
 const previousPin=process.env[key];
 t.after(()=>{if(previousPin===undefined)delete process.env[key];else process.env[key]=previousPin});
 process.env[key]=marker;
 const db=setup();
 assert.equal(await checkIssuerRoles(db,true),true);
 assert.deepEqual(db.calls.map(x=>x.name),['permitted','paired','ok']);
 assert.equal(await checkIssuerRoles(setup(),true,false),false);
 assert.equal(await checkIssuerRoles(setup(),false),false);
 process.env[key]='b'.repeat(40);
 const stale=setup();
 assert.equal(await checkIssuerRoles(stale,true),false);
 assert.equal(stale.calls.length,0);
});

test('independent linked profile requires exactly the held release and one digest column',async t=>{
 scope(t);
 for(const key of ['STRATA_DIRECT_HELD_CASH_SHA','STRATA_DIRECT_HELD_LINK_SHA']){
   const old=process.env[key];
   t.after(()=>{if(old===undefined)delete process.env[key];else process.env[key]=old});
   process.env[key]=marker;
 }
 const linked=setup();
 assert.equal(await checkIssuerRoles(linked,true,true),true);
 const [run,pair,price]=linked.calls;
 assert.equal(pair.v[1],'40781bd2e5ce040afa8ca2c8ba29ea99e0182977b357db823264201106addeef');
 const rel='private.strata_held_renewal_link_v1';
 assert.equal(JSON.parse(run.v[2]).some(x=>x.rel===rel),false);
 assert.deepEqual(JSON.parse(price.v[0]).filter(x=>x.rel===rel).map(x=>[x.rd,x.ins,x.upd]),[['digest','','']]);
 assert.equal(JSON.parse(pair.v[4]).length,41);
 assert.ok(pair.q.includes("k.relname='strata_held_renewal_link_v1'"));
 assert.equal(await checkIssuerRoles(setup('paired'),true,true),false);
 process.env.STRATA_DIRECT_HELD_LINK_SHA='e'.repeat(40);
 assert.equal(await checkIssuerRoles(setup(),true,true),false);
});
