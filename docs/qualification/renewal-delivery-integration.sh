#!/bin/sh
set -eu
umask 077
root="$PWD"
node="$1"
pg="$2"
scratch=$(mktemp -d /private/tmp/reconcile-synthetic.XXXXXXXX)
profile="(version 1)(allow default)(deny network*)(allow network* (local unix-socket (subpath \"$scratch\")))(allow network* (remote unix-socket (subpath \"$scratch\")))"
offline(){
 env -i HOME="$scratch" PATH=/usr/bin:/bin TZ=UTC LC_ALL=C NODE_PATH="$root/artifacts/api-server/node_modules" \
 NODE_ENV=test STRATA_OFFLINE_ORDERS_DISABLED=true LIVE_EXECUTION_ENABLED=false V13_PRODUCTION_EXECUTION_ENABLED=false \
 FORWARD_TEST_PRODUCTION_WORKER_ENABLED=false /usr/bin/sandbox-exec -p "$profile" "$@"
}
cleanup(){
  if test -f "$scratch/data/postmaster.pid"; then offline "$pg/pg_ctl" -D "$scratch/data" -m fast -w stop >/dev/null; fi
  test ! -f "$scratch/data/postmaster.pid" && /usr/bin/python3 -c 'import os,sys,shutil,re;p=sys.argv[1];assert re.fullmatch(r"/private/tmp/reconcile-synthetic\.[a-zA-Z0-9]{8}",p) and os.path.realpath(p)==p;shutil.rmtree(p)' "$scratch"
}
trap cleanup EXIT
mkdir -p "$scratch/docs/qualification" "$scratch/artifacts/api-server/scripts"
cp docs/qualification/renewal-delivery-role.review.sql docs/qualification/renewal-inbox.review.sql docs/qualification/direct-review-bind.sql docs/qualification/direct-review-install.sql docs/qualification/direct-review-renew.sql "$scratch/docs/qualification/"
cp docs/qualification/direct-rounding-review-audit.sql docs/qualification/direct-rounding-custody.sql docs/qualification/owner-maintenance.fixture.sql docs/qualification/owner-maintenance.sql "$scratch/docs/qualification/"
cp artifacts/api-server/scripts/direct-review-plan.mjs "$scratch/artifacts/api-server/scripts/"
ln -s "$root/artifacts/api-server/node_modules" "$scratch/node_modules"
offline /usr/bin/python3 - <<'CHECK'
import socket,errno
for family,host in ((socket.AF_INET,'127.0.0.1'),(socket.AF_INET6,'::1')):
 try:
  with socket.socket(family,socket.SOCK_STREAM) as s: s.connect((host,9))
 except OSError as exc: assert exc.errno==errno.EPERM
 else: raise ValueError('network available')
print('TCP v4/v6 denied')
CHECK
source=$(cd artifacts/api-server/src/lib && git rev-parse --show-toplevel)
test -z "$(git --no-optional-locks -C "$source" status --porcelain --untracked-files=no)"
offline "$node" - "$scratch" "$(git -C "$source" rev-parse HEAD)" "$(git -C "$source" rev-parse HEAD^{tree})" <<'BUILD'
const path=require('node:path'),fs=require('node:fs'),scratch=process.argv[2],es=require('esbuild');
const release=JSON.stringify({revision:process.argv[3],tree:process.argv[4],provenance:'git-at-build',dirty:false});
const dir=path.resolve('docs/qualification');
const read=n=>fs.readFileSync(path.join(dir,n+'.fixture.ts'),'utf8');
const cut=(s,left,right)=>{const i=s.indexOf(left),j=s.indexOf(right,i+1);if(i<0||j<i)throw Error('fixture layout changed');return s.slice(i,j);};
const outer=read('renew-reconcile'),child=read('renewal-observer'),quota=read('renewal-quota');
const localQuotaSetup=cut(quota,' CREATE TABLE private.strata_kalshi_balance_read_slots',' GRANT USAGE ON SCHEMA private')+
 cut(quota,' GRANT INSERT ON private.local_budget_observations','`);');
const inner=child.slice(0,child.indexOf('globalThis.__iso_signed')).replaceAll('createRestrictedCollector','restrictedHandoff')+
 "import assert from 'node:assert/strict';import {verify,constants,createPublicKey} from 'node:crypto';\n"+
 "const creds=material,pair={publicKey:createPublicKey(material.privateKey)};\n"+
 cut(quota,'let calls=0,errors=0;', 'const proof=async')+
 `

process.env.STRATA_MEMBER_READ_BUDGET='experimental_v1';
process.env.STRATA_PUBLIC_SELF_SERVICE_ENABLED='true';
const offlineFetch=globalThis.fetch;
globalThis.__iso_signed=async (id:string,options:any)=>{
 assert.equal(options.db,rc);
 assert.equal(process.env.NODE_ENV,'test');
 assert.equal(process.env.STRATA_OFFLINE_ORDERS_DISABLED,'true');
 assert.equal(globalThis.fetch,offlineFetch);
 assert.equal(process.env.LIVE_EXECUTION_ENABLED,'false');
 assert.equal(process.env.V13_PRODUCTION_EXECUTION_ENABLED,'false');
 assert.equal(process.env.FORWARD_TEST_PRODUCTION_WORKER_ENABLED,'false');
 // Exercise the real production-only balance quota inside the IP-blocked child.
 // Keep both disposable PG connection guards and the observer's original clocks.
 process.env.NODE_ENV='production';
 try{return await actual(id,{...options,material:async()=>material})}
 finally{process.env.NODE_ENV='test'}
};
`+
 `
import {prepareRestrictedHandoff} from './renewal-observer.review';
let ready:any;
let connected:Client|undefined;
process.on('message',async(m:any)=>{
 try{
  if(m.cmd==='stop'){
   if(connected)await connected.end();
   await rc.end();process.disconnect();return;
  }
  if(m.cmd==='prepare'){
   assert.equal(connected,undefined);
   const db=new Client({host:process.cwd(),port:48659,database:'postgres',user:'strata_renewal_delivery_v1'});
   await db.connect();
   connected=db;
   const scope=m.scope;
   await assert.rejects(prepareRestrictedHandoff(db,rc,{...scope,spki:'bad'}),/server_key_required/);
   await assert.rejects(prepareRestrictedHandoff(rc,rc,scope),/separate_sessions_required/);
   await assert.rejects(prepareRestrictedHandoff(rc,db,scope),/unverified_channel/);
   await assert.rejects(prepareRestrictedHandoff(db,rc,{...scope,proofOid:scope.proofOid+1000}),/unverified_channel/);
   ready=await prepareRestrictedHandoff(db,rc,scope);
   assert.deepEqual(Object.keys(ready).sort(),['observe','spki']);
   assert.equal(calls,0);
   process.send!({spki:ready.spki,calls});
   return;
  }
  assert.deepEqual(Object.keys(m).sort(),['cmd','plan']);
  assert.equal(m.cmd,'wait');
  const answer=await ready.observe(m.plan);
  await assert.rejects(ready.observe(m.plan),/observer_spent/);
  process.send!({...answer,calls,errors});
 }catch{process.send!({refused:'host-check-failed'})}
});
process.send!({fp});
`;
const parent=outer.slice(0,outer.indexOf('const initial=await pinBuilder();')).replace('await c.query(text(\'renewal-inbox.review\'));',
  ()=>'await c.query(`'+localQuotaSetup+'`);\nawait c.query(text(\'renewal-inbox.review\'));')+
 `
import {waitForObservation,finishReviewedHandoff} from './renew-reconcile.review';
import {previewConnectedHandoff} from './renew-reconcile.review';
const scope={revision:b.revision,tree:b.tree,login:'strata_renewal_delivery_v1',loginOid,proofLogin:'maintenance_fixture',
 proofOid,source:p.source,issuerBundle:h('synthetic-issuer'),observerBundle,host:'disposable.invalid'};
const booted=await ask({cmd:'prepare',scope});
assert.equal(booted.calls,0);
const pin={...scope,spki:booted.spki};
results.push('separate-warm-sessions','reject-key-injection','reject-swapped-or-shared-clients','reject-proof-oid');
await refuse('wrong-operator',()=>previewConnectedHandoff(reader,p,pin),/unverified_channel/);
await refuse('wrong-delivery-oid',()=>previewConnectedHandoff(c,p,{...pin,loginOid:loginOid+1000}),/observer_login_unverified/);
await refuse('wrong-proof-oid',()=>previewConnectedHandoff(c,p,{...pin,proofOid:proofOid+1000}),/observer_login_unverified/);
await c.query('ALTER ROLE strata_renewal_delivery_v1 NOLOGIN');
await refuse('disabled-after-connect',()=>previewConnectedHandoff(c,p,pin),/observer_login_unverified/);
await c.query('ALTER ROLE strata_renewal_delivery_v1 LOGIN');
await c.query('GRANT SELECT(id) ON public.v13_production_account TO strata_renewal_delivery_v1');
await refuse('extra-grant-after-connect',()=>previewConnectedHandoff(c,p,pin),/observer_login_unverified/);
await c.query('REVOKE SELECT(id) ON public.v13_production_account FROM strata_renewal_delivery_v1');
const preview=await previewConnectedHandoff(c,p,pin);
assert.equal(preview.kind,'PREVIEW');
assert.deepEqual(await snapshot(),before);
assert.equal(c.getTransactionStatus(),'I');
assert.equal((await c.query('SELECT count(*)::int n FROM private.renewal_challenge_v1')).rows[0].n,0);
results.push('preview-no-writes-or-grants');
await refuse('no-prior-review',()=>reviewStoppedRenewal(c,p,pin,'challenge'),/explicit_operator_approval_required/);
const digest=await plan(pin);
assert.equal(preview.digest,digest);
await race.query('BEGIN');
await race.query('SELECT pg_advisory_xact_lock(72521347)');
await refuse('busy-operator',()=>reviewStoppedRenewal(c,p,pin,'challenge'),/concurrent_renewal/);
await race.query('ROLLBACK');
await refuse('observer-cannot-wait-as-managed',()=>waitForObservation(reader,pin,digest,uuid()),/unverified_channel/);
const pending=ask({cmd:'wait',plan:digest});
const start=performance.now();
const rec=await reviewStoppedRenewal(c,p,pin,'challenge');
assert.equal(rec.kind,'CHALLENGE');
const challenge=performance.now();
const good={pin,plan:digest,nonce:rec.nonce};
await refuse('lost-ack-replay',()=>reviewStoppedRenewal(c,p,pin,'challenge'),/challenge_already_issued/);
assert.equal((await c.query('SELECT count(*)::int n FROM private.renewal_challenge_v1')).rows[0].n,1);
const changed=async(label:string,id:string,planValue:string)=>{
 const other=await client('postgres');
 try {
  await select(other,id);
  await other.query("SELECT set_config('strata.reviewed_renewal_digest',$1,false)",[planValue]);
  await refuse(label,()=>waitForObservation(other,pin,planValue,rec.nonce),/handoff_absent_expired_or_claimed/);
 } finally {await other.end()}
};
await changed('preclaim-wrong-account','strata-account-'+h('wrong').slice(0,24),digest);
await changed('preclaim-wrong-digest',account,h('different-plan'));
const completed=finishReviewedHandoff(c,p,pin,digest,rec.nonce);
const [answer,out]=await Promise.all([completed,pending]);
assert.equal(answer.kind,'READBACK_REQUIRED');
assert.equal(answer.authority,'NONE');
const end=performance.now();
results.push('signed-observation-from-database-only');

assert.equal(out.status,'OBSERVATION_ONLY');assert.equal(out.calls,7);assert.equal(out.errors,0);

assert.ok(end-start<=5000);
const durable=(await race.query(\`SELECT (o.observed_ms-c.created_ms)::int observed,
 (x.claimed_ms-c.created_ms)::int claimed,(z.decided_ms-c.created_ms)::int decided,
 (floor(extract(epoch FROM clock_timestamp())*1000)-c.created_ms)::int after_commit,
 (SELECT count(*)::int FROM private.strata_kalshi_balance_read_slots) slots,
 (SELECT sum(cost)::int FROM private.local_budget_observations) cost
 FROM private.renewal_challenge_v1 c JOIN private.renewal_observation_v1 o USING(nonce)
 JOIN private.renewal_claim_v1 x USING(nonce) JOIN private.renewal_consumed_v1 z USING(nonce)
 WHERE c.nonce=$1\`,[rec.nonce])).rows[0];
assert.equal(durable.slots,1);assert.equal(durable.cost,60);
assert.ok(0<=durable.observed&&durable.observed<=durable.claimed&&durable.claimed<=durable.decided&&durable.decided<=durable.after_commit&&durable.after_commit<=5000);
await refuse('same-client-reuse',()=>waitForObservation(c,pin,digest,rec.nonce),/handoff_scope_or_reuse/);
const negative=async(label:string,id:string,amount:string,nonce:string)=>{
 const other=await client('postgres');
 try{
  await select(other,id);
  await other.query("SELECT set_config('strata.reviewed_renewal_digest',$1,false)",[amount]);
  await refuse(label,()=>waitForObservation(other,pin,amount,nonce),/handoff_absent_expired_or_claimed/);
 }finally{await other.end()}
};
await negative('claimed-observation',account,digest,rec.nonce);
await negative('unknown-nonce',account,digest,uuid());
await select(race);
await race.query("SELECT set_config('strata.reviewed_renewal_digest',$1,false)",[good.plan]);
assert.equal((await readback(good,race)).kind,'CONFIRMED_STOPPED');
await c.end();
`+
 cut(outer,'const after=(await race.query(', 'console.log(JSON.stringify({checks:')+
 `
const ms=(n:number)=>Math.round(n*1000)/1000;
console.log(JSON.stringify({source:'isolated-synthetic',nonceTransport:'postgres-only',build:b,observerBundle,clock:'monotonic',
 challengeMs:ms(challenge-start),throughCommitAckMs:ms(end-start),
 dbIntervalsMs:durable,verifiedMockGets:out.calls,external:0,orders:0,tcp:false,
 result:'CONFIRMED_STOPPED',elapsedLimitMs:5000,executionAuthority:'NONE',checks:results}));
`;
(async()=>{
const {isolatedDatabase}=await import('./docs/qualification/renewal-isolation.mjs');
for(const [entry,source,stem] of [['renew-reconcile',parent,'check'],['renewal-observer',inner,'collector']])
await es.build({stdin:{contents:source,loader:'ts',sourcefile:entry+'.isolated.ts',resolveDir:dir},bundle:true,format:'esm',platform:'node',
 target:'node24',external:['pg','pg-native'],banner:{js:'import {createRequire as req} from "node:module";const require=req(import.meta.url);globalThis.fetch=()=>{throw Error("no external transport")};globalThis.WebSocket=undefined;'},
 define:{__STRATA_DELIVERY_PROFILE__:require('./docs/qualification/renewal-delivery-profile.cjs').deliveryProfile(),__STRATA_SCOPED_RENEWAL_REVIEW__:'true',__STRATA_DISPOSABLE_PG17__:'true',__STRATA_RENEWAL_BUILD__:release},outfile:path.join(scratch,'docs/qualification/'+stem+'.mjs'),
 plugins:[isolatedDatabase(process.cwd(),stem==='collector'),{name:'synthetic-material-only',setup(build){
   build.onResolve({filter:/ownerSignedExchangeReleaseProof$/},args=>args.importer.endsWith('/renewal-observer.review.ts')?{path:'exchange',namespace:'synthetic'}:undefined);
   build.onLoad({filter:/.*/,namespace:'synthetic'},()=>({contents:'export const inspectOwnerSignedExchangeReleaseProof=(...args)=>globalThis.__iso_signed(...args)',loader:'ts'}));
 }}]});
})().catch(()=>{console.log('isolated-build-failed');process.exitCode=1});
BUILD
cd "$scratch"
offline "$pg/initdb" -D "$scratch/data" --no-locale --encoding=UTF8 --no-sync --auth-host=reject --auth-local=trust -U supabase_admin > "$scratch/init.log"
offline "$pg/pg_ctl" -D "$scratch/data" -l "$scratch/pg.log" -o "-p 48659 -h '' -k $scratch -c unix_socket_permissions=0700 -c cluster_name=isolated_scoped_renewal -c jit=off -c log_min_error_statement=panic" -w start > /dev/null || {
 grep -iE "FATAL:|PANIC:|HINT:|DETAIL:" "$scratch/pg.log" | cut -c1-160 | tail -6
 exit 1
}
offline "$node" "$scratch/docs/qualification/check.mjs" > "$scratch/proof.log" 2>&1 || {
 grep -E '^(Error|TypeError|SyntaxError|ReferenceError|AssertionError|error:|    at .*check.mjs|.*Expected|.*actual:|.*message:|.*reason:)' "$scratch/proof.log" | cut -c1-160 | head -15
 exit 1
}
grep '^{"source"' "$scratch/proof.log"
