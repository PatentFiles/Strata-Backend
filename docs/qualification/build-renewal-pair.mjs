import profile from './renewal-delivery-profile.cjs';
import {isolatedDatabase} from './renewal-isolation.mjs';
import {execFileSync} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
const hash=x=>createHash('sha256').update(x).digest('hex');
const check=v=>{if(!v)throw Error('unverified release')};
function verifiedRelease(root) {
 const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim();
 const raw=f=>readFileSync(resolve(root,'artifacts/api-server/dist',f));
 const revision=git('rev-parse','HEAD'),tree=git('rev-parse','HEAD^{tree}');
 check(/^[a-f0-9]{40}$/.test(revision)&&/^[a-f0-9]{40}$/.test(tree)&&git('status','--porcelain')==='');
 const {build,version,target,bundleSha256}=JSON.parse(raw('direct-owner-private-manifest.json'));
 check(version==='STRATA_DIRECT_REVIEW_BUNDLE_V1'&&target==='private-owner'&&hash(raw('direct-owner-private.cjs'))===bundleSha256);
 for(const b of [build,JSON.parse(raw('build-manifest.json'))]){
  check(b.version==='STRATA_BUILD_V1'&&b.dirty===false&&b.provenance==='git-at-build'&&
        b.revision===revision&&b.tree===tree&&b.executionAuthority==='NONE'&&/^[a-f0-9]{64}$/.test(b.sourceSha256));
 }
 const script='artifacts/api-server/scripts/direct-review-plan.mjs';
 // Parse the static binding and installation identity only. No generated transaction leaves this function.
 const sql=execFileSync(process.execPath,[script,'binding',revision,build.sourceSha256,randomUUID(),'2000-01-01T00:00:00.000Z'],{encoding:'utf8',env:{},cwd:root});
 const body=sql.match(/\$binding\$(.*?)\$binding\$/)?.[1],tag=sql.match(/strata-owner-plan:[a-f0-9]{64}/)?.[0];
 check(tag&&body&&!body.includes("'")&&!body.includes(';'));
 const b=JSON.parse(body);
 check(b.mode==='OWNER_ONLY'&&b.issuerRevision===revision&&b.issuerSourceDigest===build.sourceSha256&&b.diagnostic);
 return {revision,tree,source:build.sourceSha256,issuerBundle:bundleSha256,tag,dirty:false,provenance:"git-at-build"};
}

// Offline compiler. This program does not open a database session, generate
// an approval, start a service, or supply credentials to either side.
import {createRequire} from 'node:module';
const {build}=createRequire(new URL('../../artifacts/api-server/package.json',import.meta.url))('esbuild');
import {fileURLToPath} from 'node:url';
import {mkdirSync,writeFileSync,existsSync} from 'node:fs';
import {dirname} from 'node:path';
const root=fileURLToPath(new URL('../../',import.meta.url));
const release=verifiedRelease(root);
const base='docs/qualification/';
const output=resolve(root,'artifacts/api-server/dist/stopped-renewal',release.revision);
check(!existsSync(output));
const sql=['direct-review-bind','direct-review-install','direct-review-renew',
 'direct-rounding-review-audit','direct-rounding-custody'].map(name=>base+name+'.sql');
const files=Object.fromEntries(['artifacts/api-server/scripts/direct-review-plan.mjs',...sql]
 .map(p=>[p,readFileSync(resolve(root,p))]));
const templates=Object.fromEntries(Object.entries(files).map(([p,b])=>[p,hash(b)]));
const compile=async (name,roleBinding)=>{
 const result=await build({
  absWorkingDir:root,entryPoints:[base+(name==='renewal-observer'?'renewal-proof-host':'renewal-coordinate')+'.review.ts'],
  bundle:true,write:false,metafile:true,platform:'node',format:'esm',target:'node24',
  external:['pg','pg-native'],
  banner:{js:'import {createRequire as createRestrictedRequire} from "node:module"; const require=createRestrictedRequire(import.meta.url);'},
  define:{__STRATA_DELIVERY_PROFILE__:profile.deliveryProfile(),__STRATA_SCOPED_RENEWAL_REVIEW__:'true',__STRATA_DISPOSABLE_PG17__:'false',
   __STRATA_RENEWAL_BUILD__:JSON.stringify({...release,...roleBinding})},
  plugins:[isolatedDatabase(root,name==='renewal-observer')]
 });
 const inputs=Object.keys(result.metafile.inputs),observer=name==='renewal-observer';
 check(result.outputFiles.length===1&&!inputs.some(p=>p.includes('.fixture.')||p.includes('synthetic:')));
 check(inputs.includes('artifacts/api-server/src/lib/strata/ownerSignedExchangeReleaseProof.ts')===observer);
 check(!observer||!inputs.includes(base+'renew-reconcile.review.ts'));
 check(inputs.includes(base+'renewal-journal.review.ts')===!observer);
 check(inputs.includes(base+'renewal-proof-host.review.ts')===observer);
 check(inputs.includes(base+'renewal-coordinate.review.ts')===!observer);
 const allowed=new Set([
  '<define:__STRATA_RENEWAL_BUILD__>',
  base+'renewal-coordinate.review.ts',base+'renewal-journal.review.ts',base+'renew-reconcile.review.ts',base+'renewal-wire.review.ts',base+'renewal-delivery.review.ts',
  ...['index','parameters','release'].map(f=>'lib/v13-strategy/src/'+f+'.ts'),
  ...['v13-production/types','v13-production/requestQuantity','v13-production/reconciliationObservation','v13-production/prepareReadTiming',
      'strata/retainedZeroFillOrderEvidence','strata/economicRecoveryReadBatch','strata/economicExitDischargeScope',
      'strata/protectiveExitSourceFreshness','strata/expiredExitNoSendEvidence','strata/localExitNoSendEvidence',
      'strike/v4/spec','strike/v4/wire','strike/v4_0/spec','strike/v4_0/wire','warren-value/v3/implementation','warren-value/v3/spec',
      'strata/strikeExitNoSendEvidence','strata/neverPostedReleaseHistory'].map(f=>'artifacts/api-server/src/lib/'+f+'.ts')
 ]);
 const emitted=Object.values(result.metafile.outputs)[0];
 check(Object.hasOwn(emitted.inputs,base+'renewal-quota.review.ts')===observer);
 check(observer||Object.keys(emitted.inputs).every(p=>allowed.has(p)));
 check(observer||emitted.imports.every(i=>['node:crypto','node:child_process','node:url','node:fs','node:tls'].includes(i.path)));
 const bytes=result.outputFiles[0].contents;
 check(!Buffer.from(bytes).includes('__iso_signed'));
 return bytes;
};
const observer=await compile('renewal-observer',{role:'observer'});
const observerBundle=hash(observer);
const operator=await compile('renew-reconcile',{role:'operator',observerBundle,templates});
const hosts=Object.fromEntries(['renewal-host.mjs','renewal-manage.mjs','renewal-observe.mjs']
 .map(name=>[name,hash(readFileSync(resolve(root,base+name)))]));
const manifest={hosts,version:'STRATA_STOPPED_RENEWAL_BUILD_V2',...release,observerBundle,operatorBundle:hash(operator),
 templates,schema:hash(readFileSync(resolve(root,base+'renewal-inbox.review.sql'))),executionAuthority:'NONE',activated:false};
check(JSON.stringify(verifiedRelease(root))===JSON.stringify(release));
function save(rel,bytes){
 const dest=resolve(output,rel);
 mkdirSync(dirname(dest),{recursive:true,mode:0o700});
 writeFileSync(dest,bytes,{flag:'wx',mode:0o400});
 check(hash(readFileSync(dest))===hash(bytes));
}
save('restricted/observer.mjs',observer);
save('managed/'+base+'operator.mjs',operator);
for(const [p,b] of Object.entries(files))save('managed/'+p,b);
save('release.json',JSON.stringify(manifest,null,2)+'\n');
console.log(JSON.stringify({revision:release.revision,tree:release.tree,observerBundle,operatorBundle:manifest.operatorBundle,manifestSha256:hash(readFileSync(resolve(output,"release.json"))),activated:false}));
