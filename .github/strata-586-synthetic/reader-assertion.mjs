// Run only after a failed #586 test, inside the already isolated, synthetic job.
// No test, environment, listener, account, role or provider setting is altered.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {createRequire,SourceMap} from 'node:module';
import {fileURLToPath} from 'node:url';
import {readFileSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
const filename='src/direct-review/market-reader/readerHostIntegration.postgres.test.ts';
const revision='2c7929fc256515415dd68e06ffc694a7b1e2a764',tree='f46e336e09aca5835bd961e2cb3dfe82ac34e2d8';
const sha=s=>createHash('sha256').update(s).digest('hex');
const sourcePin='e94ce08e5bacd31725945e459fa1792fe2239db5593821f2c0af6cb2f76712e6';
const unknown='STRATA_READER_SITE UNKNOWN';
const stage=id=>{
  const line=Number(id.slice(1));
  if(line===273)return 'host_mount';
  if(line===303)return 'restricted_role';
  if(line>=306&&line<=371)return 'catalog_acl';
  if(line>=374&&line<=390)return 'provider_binding';
  if(line===130||line===131)return 'denied_route';
  if(line<190)return 'fixture_transport';
  if(line<=402)return 'owner_stage';
  if(line<=467)return 'enroll_restart';
  if(line<=480)return 'reconcile';
  if(line<=495)return 'target';
  if(line<=501)return 'paired_probe';
  return 'postconditions';
};
// The test-only observer never wraps an authorization decision, changes an
// argument/result, adds a timer or retries. It reads the spent flag only
// after both replies. No status, frame, grant, error or payload is logged.
export function watchPair(pool, q, ref, counts, Observer) {
  const originalQuery=pool.query, own=Object.hasOwn(pool,'query');
  const depth=Observer.prototype.readCompletedDepth;
  let evidence='unseen', ready=false;
  Observer.prototype.readCompletedDepth=function(...args){
    const value=Reflect.apply(depth,this,args);
    if(args[0]?.ready===true && value?.enough===true && value.executionAuthority==='NONE')ready=true;
    return value;
  };
  pool.query=function(...args){
    const finalRead=counts().closed===1 && typeof args[0]==='string' &&
      args[0].includes('private.read_reader_host_evidence_v1(') && args[1]?.[7]==='probe_current';
    if(finalRead)evidence='started';
    const result=Reflect.apply(originalQuery,this,args);
    if(finalRead)void result.then(r=>{evidence=r.rowCount===1?'row':'empty'},()=>{evidence='error'});
    return result;
  };
  return async function finish(results){
    if(own)pool.query=originalQuery; else delete pool.query;
    Observer.prototype.readCompletedDepth=depth;
    const status=results.map(r=>r[0]).sort().join('-');
    const kind=new Map([['200-403','accepted_once'],['403-403','both_refused'],
      ['200-200','double_success'],['403-409','refused_exception'],
      ['200-409','success_exception'],['409-409','double_exception']]).get(status)??'other';
    const {reads,pairs,closed}=counts();
    const ok=results.find(r=>r[0]===200);
    // A close alone is never a proof. A final SQL row is not an accepted grant.
    const feed=ok?.[1]?.observationsVerified===true && ok[1].paired===true?'verified':
      ready?'depth_ready':closed?'closed':pairs?'open':reads>1?'inventory':'idle';
    const final=ok?'accepted':evidence;
    let grant='unknown';
    try {
      const r=await q('SELECT consumed_at IS NOT NULL AS used FROM private.strata_reader_probe_grants_v1 WHERE reference=$1',[ref]);
      if(r.rows.length===1 && typeof r.rows[0].used==='boolean')grant=r.rows[0].used?'used':'unspent';
    } catch { /* Keep the original assertion, never print a diagnostic exception. */ }
    console.log('STRATA_READER_PAIR '+[kind,grant,feed,final].join(' '));
  };
}
const observed='dist/reader-pair-observed.test.ts';
export function observeFixture(s){
  assert.equal(sha(s),sourcePin);
  const call="const results = await Promise.all([call('verify-pair'), call('verify-pair')]);";
  assert.equal(s.split(call).length,2);
  const base='../src/direct-review/market-reader/';
  // Preserve every source assertion, its line number, and both concurrent calls.
  return s.replaceAll("from './","from '"+base)
    .replace(call,'const finishPair=watchPair(pool,q,ref,()=>({reads,pairs,closed}),RawStreamObserver); '+call+' await finishPair(results);')+
    '\nimport { RawStreamObserver } from "'+base+'rawStreamObserver.mjs";\n'+watchPair.toString()+'\n';
}
export async function buildIndex(prepare=false){
  const git=(...a)=>execFileSync('git',a,{encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim();
  assert.equal(git('rev-parse','HEAD'),revision);
  assert.equal(git('rev-parse','HEAD^{tree}'),tree);
  assert.equal(git('status','--porcelain'),'');
  const s=readFileSync(filename,'utf8');
  assert.equal(sha(s),sourcePin);
  assert.equal(process.env.STRATA_OFFLINE_ORDERS_DISABLED,'true');
  for(const k of ['LIVE_EXECUTION_ENABLED','V13_PRODUCTION_EXECUTION_ENABLED','FORWARD_TEST_PRODUCTION_WORKER_ENABLED'])assert.equal(process.env[k],'false');
  const entry=observeFixture(s);
  if(prepare)writeFileSync(observed,entry,{flag:'wx',mode:0o600});
  assert.equal(readFileSync(observed,'utf8'),entry);
  const api=createRequire(resolve('package.json'))('esbuild');
  const settings={entryPoints:[observed],bundle:true,platform:'node',format:'cjs',write:false,logLevel:'silent',
    outfile:'acceptance.cjs',external:['pg-native','pdfjs-dist','pdfjs-dist/*','pino','pino-pretty']};
  const plain=await api.build(settings), output=await api.build({...settings,sourcemap:'external',sourcesContent:false});
  const find=name=>output.outputFiles.find(f=>f.path.endsWith('/'+name)).text;
  const bundled=find('acceptance.cjs');
  assert.equal(sha(plain.outputFiles[0].text),sha(bundled));
  const map=new SourceMap(JSON.parse(find('acceptance.cjs.map')));
  const input=s.split('\n');
  const sites=new Map(), callers=new Map();
  for (const [line,body] of bundled.split('\n').entries()){
    // Shared helper assertions can fail before enrollment or after either restart.
    const call=body.match(/\bawait (mount|denied|unspent)\(/);
    if(call){
      const c=map.findEntry(line,call.index);
      if(c.originalSource?.endsWith(observed)){
        assert.ok(input[c.originalLine].includes(call[0]));
        callers.set(line+1,'C'+String(c.originalLine+1));
      }
    }
    const found=body.match(/\bimport_strict\d*\.default\.(ok|equal|deepEqual|notEqual|rejects)\(/);
    if(!found)continue;
    const e=map.findEntry(line,found.index);
    if(!e.originalSource?.endsWith(observed))continue;
    assert.ok(input[e.originalLine].includes('assert.'+found[1]+'('));
    sites.set(line+1,'R'+String(e.originalLine+1).padStart(3,'0'));
  }
  assert.equal(sites.size,60);
  assert.equal(new Set(sites.values()).size,60);
  assert.equal(callers.size,24);
  assert.equal(new Set(callers.values()).size,24);
  return Object.assign(sites,{callers});
}
export function report(raw,sites){
  if(raw.length>1_000_000 || !/ERR_ASSERTION|AssertionError/.test(raw))return unknown;
  const rows=raw.split('\n').filter(s=>s.startsWith('{"fixtureRelease":'));
  if(rows.length!==1)return unknown;
  let p; try{p=JSON.parse(rows[0])}catch{return unknown}
  if(p?.fixtureRelease!==revision||p.tree!==tree||p.executionAuthority!=='NONE')return unknown;
  const hits=new Set(), calls=new Set();
  for(const m of raw.matchAll(/^\s*(?:# )?at [^\n]*?\/acceptance\.cjs:(\d{1,7}):\d{1,6}\)?\s*$/gm)){
    const id=sites.get(Number(m[1])), caller=sites.callers?.get(Number(m[1]));
    if(caller&&/^C\d{3}$/.test(caller))calls.add(caller);
    if(id&&/^R\d{3}$/.test(id)&&Number(id.slice(1))>62)hits.add(id);
  }
  if(hits.size!==1||calls.size>1)return unknown;
  const [id]=hits;
  const [call]=calls;
  if(call){
    const expected={R273:[391,463,507], R427:[432,450,488,494],
      R130:[393,394,401,431,449,453,454,464,465,466,474,479,493,497,498,508,509]};
    if(!expected[id==='R131'?'R130':id]?.includes(Number(call.slice(1))))return unknown;
  }
  return 'STRATA_READER_SITE '+id+' '+stage(id)+(call?' '+call:'');
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
  if(process.argv[2]==='prepare')await buildIndex(true);
  else try{console.log(report(readFileSync(0,'utf8'),await buildIndex()))}
  catch{console.log(unknown)}
}
