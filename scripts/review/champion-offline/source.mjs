// A review supplement only. Never called by the current protected workflow.
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync as read,existsSync,lstatSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
const repo = 'PatentFiles/Strata-Backend';
const api = 'artifacts/api-server';
const files = {build:'index.mjs','direct-owner-private':'direct-owner-private.cjs','private-reader':'private-reader.mjs'};
export const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const hex = x => typeof x==='string' && /^[a-f0-9]{64}$/.test(x);
const oid = x => typeof x==='string' && /^(?!0{40}$)[a-f0-9]{40}$/.test(x);
export function guard(pass,reason){if(!pass)throw Error(reason)}
// No environment, workflow input, filesystem flag or CLI argument can grant admission.
// A separate protected review must bind the public candidate and matching host payload.
const issued = null;
const data = read(new URL('./reference.json', import.meta.url));
guard(digest(data)==='0066cd176ccffe241b715b600a1ea8fb93391f5947d1c886eef68ec6f2f48597','changed_reference');
const localRef = JSON.parse(data);
export function publicRelease(){
  guard(issued!==null,'missing_reviewed_public_binding');
  guard(Number.isSafeInteger(issued.pr)&&issued.pr>0&&oid(issued.commit)&&oid(issued.tree)&&
    Array.isArray(issued.stages)&&issued.stages.length>0&&hex(issued.baseline)&&
    issued.stages.at(-1)[0]===issued.commit&&issued.stages.at(-1)[1]===issued.tree&&
    issued.commit!==localRef.stages.at(-1)[0],'invalid_public_binding');
  return issued;
}
export function context(e){
  guard(e.GITHUB_RUN_ATTEMPT==='1','wrong_host_context_attempt');
  guard(e.GITHUB_REF_PROTECTED==='true','wrong_host_context_protection');
  guard(e.GITHUB_REF==='refs/heads/main','wrong_host_context_ref');
  guard(e.GITHUB_REPOSITORY===repo&&e.GITHUB_EVENT_NAME==='workflow_dispatch'&&
    e.RUNNER_OS==='Linux'&&e.RUNNER_ARCH==='X64'&&
    e.HOST_KIND==='github-hosted'&&oid(e.GITHUB_SHA)&&e.HARNESS_HEAD===e.GITHUB_SHA&&
    e.GITHUB_WORKFLOW_SHA===e.GITHUB_SHA&&e.GITHUB_WORKFLOW_REF===repo+
      '/.github/workflows/strata-586-synthetic.yml@refs/heads/main','wrong_host_context');
}
export function validateManifest(m,expected,artifact,revision,tree){
  guard(m&&oid(revision)&&oid(tree)&&m.revision===revision&&m.tree===tree&&
    m.provenance==='git-at-build'&&m.dirty===false&&m.executionAuthority==='NONE'&&
    hex(expected.source)&&m.sourceSha256===expected.source&&hex(expected.artifact)&&
    artifact===expected.artifact,'unbound_build');
}
function git(root,...args){
  try{return execFileSync('git',['--no-optional-locks','--no-replace-objects','-C',root,...args],{
    env:{PATH:process.env.PATH,GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1',GIT_TERMINAL_PROMPT:'0',GIT_NO_LAZY_FETCH:'1',GIT_ALLOW_PROTOCOL:''},
    maxBuffer:16*1024*1024,stdio:['ignore','pipe','pipe']
  });}catch{throw Error('wrong_review_object')}
}
export function checkSource(root,p,mode){
  const g=(...args)=>git(root,...args).toString().trim();
  guard(['acquired','built'].includes(mode)&&p===publicRelease(),'unissued_source');
  guard(oid(p.base)&&oid(p.baseTree)&&p.stages.length>0&&
    g('rev-parse',p.base+'^{tree}')===p.baseTree,'wrong_source_base');
  let last=p.base;
  for(const [commit,tree,parent,delta] of p.stages){
    guard(oid(commit)&&oid(tree)&&parent===last&&hex(delta)&&
      g('show','-s','--format=%H %T %P',commit)===[commit,tree,parent].join(' '),'wrong_review_chain');
    guard(digest(git(root,'diff','--no-ext-diff','--binary','--full-index',parent,commit))===delta,'wrong_review_delta');
    last=commit;
  }
  const [revision,tree]=p.stages.at(-1);
  guard(g('rev-parse','HEAD')===revision&&g('rev-parse','HEAD^{tree}')===tree&&
        !g('status','--porcelain','--untracked-files=all'),'dirty_or_wrong_source');
  guard(g('rev-parse','refs/remotes/check/candidate')===revision,'unexpected_pr_head');
  function file(path){
    const f=join(root,path);
    guard(lstatSync(f).isFile(),'unexpected_file_mode');
    return read(f);
  }
  for(const [name,hash] of Object.entries(p.gates))guard(hex(hash)&&digest(file(name))===hash,'changed_guard');
  const freeze=file(api+'/scripts/champion-warren-baseline.json');
  guard(hex(p.baseline)&&digest(freeze)===p.baseline,'baseline_not_reviewed');
  const rows=JSON.parse(freeze).files;
  guard(rows.length===12&&new Set(rows.map(x=>x.path)).size===12,'invalid_baseline');
  const changes=rows.filter(({path,sha256})=>!hex(sha256)||digest(file(path).toString().replaceAll('\r\n','\n'))!==sha256).map(x=>x.path);
  const required=['scripts/shared-session-budget.test.mjs','lib/db/src/sharedSessionBudget.ts',
    'scripts/railway-preflight-connect.mjs',
    api+'/src/lib/strata/flexRecrossShadow.postgres.test.ts',
    api+'/src/lib/strata/flexShadow.postgres.test.ts',
    api+'/src/direct-review/market-reader/readerHostIntegration.postgres.test.ts'];
  const absent=required.filter(name=>!existsSync(join(root,name))||!g('ls-files','--',name));
  const releaseTests=file('scripts/railway-release.test.mjs').toString();
  const priorFilters=['admission','stagger','failed close','watchdog'];
  const titles=Array.from(releaseTests.matchAll(/^test\('([^'\n]+)'/gm),q=>q[1]);
  const missingTests=priorFilters.filter(word=>!titles.some(title=>title.includes(word)));
  guard(!changes.length&&!absent.length&&!missingTests.length,'independent_review_or_prior_coverage_missing');
  if(mode!=='acquired'){
    for(const [name,entry] of Object.entries(files)){
      const manifest=JSON.parse(file(api+'/dist/'+name+'-manifest.json'));
      const bytes=file(api+'/dist/'+entry);
      validateManifest(name==='build'?manifest:manifest.build,p.manifests[name],digest(bytes),revision,tree);
      if(name==='direct-owner-private')guard(!bytes.includes('owner_fixture.review_one'),'test_issuer_in_production');
    }
  }
  return {revision,tree,changes,absent,missingTests};
}
// Public #601 snapshot only. Read exact tracked objects, never the work tree.
// A missing base, altered guard or unexpected inventory fails closed.
export function publicBase(){
  const gitAtBase=(...args)=>git(process.cwd(),...args);
  const base=localRef.base;
  guard(base==='04a254aa65987613e1c33f09a9622ef3406a4859'&&
    gitAtBase('rev-parse',base+'^{tree}').toString().trim()===localRef.baseTree,'wrong_public_base');
  const blob=path=>gitAtBase('cat-file','blob',base+':'+path);
  const baseline=blob(api+'/scripts/champion-warren-baseline.json');
  guard(digest(baseline)===localRef.baseline,'public_baseline_changed');
  const rows=JSON.parse(baseline).files;
  guard(rows.length===12&&new Set(rows.map(r=>r.path)).size===12&&
    rows.every(r=>hex(r.sha256)&&digest(blob(r.path).toString().replaceAll('\r\n','\n'))===r.sha256),
    'unregistered_base_file');
  for(const [name,sum] of Object.entries(localRef.gates))guard(digest(blob(name))===sum,'public_guard_changed');
  const paths=['scripts/shared-session-budget.test.mjs','lib/db/src/sharedSessionBudget.ts',
    'artifacts/api-server/src/lib/strata/flexRecrossShadow.postgres.test.ts',
    'artifacts/api-server/src/lib/strata/flexShadow.postgres.test.ts',
    'artifacts/api-server/src/direct-review/market-reader/readerHostIntegration.postgres.test.ts'];
  const absent=paths.filter(p=>!gitAtBase('ls-tree','--name-only',base,'--',p).length);
  const names=Array.from(blob('scripts/railway-release.test.mjs').toString().matchAll(/^test\('([^'\n]+)'/gm),m=>m[1]);
  const missing=['admission','stagger','failed close','watchdog'].filter(group=>!names.some(n=>n.includes(group)));
  return {base,tree:localRef.baseTree,absent,missing,authority:'NONE',hosted:false,fullQualification:'BLOCKED'};
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
  try{
    guard(process.argv.length===3,'unexpected_arguments');
    const mode=process.argv[2];
    if(mode==='base')console.log(JSON.stringify(publicBase()));
    else if(mode==='context'){context(process.env);publicRelease();}
    else if(mode==='acquired'||mode==='built')checkSource('/q/source',publicRelease(),mode);
    else throw Error('unsupported_mode');
  }catch(e){
    console.error(e.message==='missing_reviewed_public_binding'?'missing_reviewed_public_binding':'source_validation_refused');
    process.exitCode=1;
  }
}
