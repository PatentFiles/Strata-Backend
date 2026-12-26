// Run only the built-in, no-network negative checks against the exact compiled modules.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
const git=ref=>execFileSync('git',['rev-parse',ref],{encoding:'utf8'}).trim();
assert.equal(process.env.NODE_ENV,'test');
assert.equal(process.env.STRATA_OFFLINE_ORDERS_DISABLED,'true');
for(const key of ['LIVE_EXECUTION_ENABLED','V13_PRODUCTION_EXECUTION_ENABLED','FORWARD_TEST_PRODUCTION_WORKER_ENABLED'])assert.equal(process.env[key],'false');
let calls=0;
globalThis.fetch=()=>{calls++;throw Error('forbidden')};
globalThis.WebSocket=undefined;
const base=resolve('artifacts/api-server/dist/stopped-renewal',git('HEAD'));
const get=p=>readFileSync(resolve(base,p));
const m=JSON.parse(get('release.json'));
assert.equal(m.version,'STRATA_STOPPED_RENEWAL_BUILD_V2');
assert.equal(m.revision,git('HEAD'));
assert.equal(m.tree,git('HEAD^{tree}'));
assert.equal(m.executionAuthority,'NONE');
assert.equal(m.activated,false);
const observer='restricted/observer.mjs',operator='managed/docs/qualification/operator.mjs';
for(const [path,digest] of Object.entries({[observer]:m.observerBundle,[operator]:m.operatorBundle,...Object.fromEntries(Object.entries(m.templates).map(([p,h])=>['managed/'+p,h]))})){
 assert.equal(createHash('sha256').update(get(path)).digest('hex'),digest);
}
for(const target of [observer,operator]){
 const bytes=get(target).toString('utf8');
 assert.ok(bytes.includes('strata_renewal_delivery_v1')&&!bytes.includes('CREATE ROLE')&&!bytes.includes('ALTER ROLE'));
}
const {openRenewalJournal,prepareStoppedRenewal,readBackStoppedRenewal,reviewStoppedRenewal}=await import(pathToFileURL(resolve(base,operator)));
const {prepareRenewalProofHost,createRestrictedCollector,connectRestrictedHandoff}=await import(pathToFileURL(resolve(base,observer)));
const noConnection={getTransactionStatus:()=>'I',connection:{stream:{}},query(){calls++;throw Error('forbidden')}};
const collector=createRestrictedCollector();
for(const api of [openRenewalJournal,prepareStoppedRenewal,readBackStoppedRenewal,prepareRenewalProofHost])assert.equal(typeof api,'function');
assert.equal('prepareStoppedRenewal' in await import(pathToFileURL(resolve(base,observer))),false);
assert.equal('prepareRenewalProofHost' in await import(pathToFileURL(resolve(base,operator))),false);
const pin={revision:m.revision,tree:m.tree,source:m.source,issuerBundle:m.issuerBundle,observerBundle:m.observerBundle,
 spki:collector.spki,login:'strata_renewal_delivery_v1',proofLogin:'synthetic',loginOid:10001,proofOid:10002,host:'disposable.invalid'};
for(const key of ['source','issuerBundle','observerBundle'])
 await assert.rejects(reviewStoppedRenewal(noConnection,{}, {...pin,[key]:'1'.repeat(64)}),/release_pair_mismatch/);
for(const key of ['revision','tree'])
 await assert.rejects(reviewStoppedRenewal(noConnection,{}, {...pin,[key]:'1'.repeat(40)}),/build_unverified/);
await assert.rejects(reviewStoppedRenewal(noConnection,{},pin),/direct_verified_tls_required/);
await assert.rejects(collector.publish(noConnection,{...noConnection},pin,'0'.repeat(64),'bad'),/direct_verified_tls_required/);
await assert.rejects(collector.publish(noConnection,{...noConnection},pin,'0'.repeat(64),'bad'),/observer_spent/);
const {spki:unused,...scope}=pin;
await assert.rejects(connectRestrictedHandoff(noConnection,pin),/server_key_required/);
await assert.rejects(connectRestrictedHandoff(noConnection,scope),/restricted_host_unavailable/);
assert.ok(!get(operator).toString().includes('STRATA_RENEWAL_DELIVERY_PASSWORD'));
assert.ok(get(observer).toString().includes('STRATA_RENEWAL_DELIVERY_PASSWORD'));
assert.equal(calls,0);
console.log(JSON.stringify({integrity:10,refusals:10,activated:false,calls}));
