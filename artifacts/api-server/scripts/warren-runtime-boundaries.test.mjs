import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {resolve,relative,dirname,join} from 'node:path';
import {createHash} from 'node:crypto';
import ts from 'typescript';
const root=resolve('src/lib/warren-runtime/v1'),repo=resolve('../..');
const manifest=JSON.parse(readFileSync(join(root,'manifest.json'),'utf8'));
const digest=p=>createHash('sha256').update(readFileSync(p,'utf8').replaceAll('\r\n','\n')).digest('hex');
const files=new Set(manifest.files.map(x=>resolve(root,x.path)));
const bridges=new Set(manifest.sharedBoundaries.map(x=>resolve(repo,x.path)));
const external=new Set(manifest.externalPackages);
const resolveRelative=(file,spec)=>{
 const base=resolve(dirname(file),spec);
 return [base,base+'.ts',base+'.tsx',base+'.mjs',base.replace(/\.js$/,'.ts'),join(base,'index.ts')].find(x=>files.has(x)||bridges.has(x));
};
test('Warren fork has exact reviewed bytes and independent executor, exit sender and accounting',()=>{
 assert.equal(manifest.version,'WARREN_RUNTIME_FORK_V1');assert.match(manifest.baseline,/^[a-f0-9]{40}$/);
 for(const f of ['strata/personalExecutionSupervisor.ts','strata/accountProductionSession.ts',
  'strata/ownerFeeEmergencyExitSignedDispatch.ts','v13-production/executor.ts','v13-production/ledger.ts','base-strategy/parameters.ts'])
  assert.ok(files.has(resolve(root,f)),f);
 for(const f of manifest.files)assert.equal(digest(join(root,f.path)),f.forkSha256,'unreviewed Warren change:'+f.path);
 function walk(dir){for(const d of readdirSync(dir,{withFileTypes:true})){const f=join(dir,d.name);if(d.isDirectory())walk(f);
  else if(/\.(ts|tsx|mjs)$/.test(f))assert.ok(files.has(f),'unlisted runtime source:'+f);}}
 walk(root);
});
test('no Warren dependency can import mutable Champion strategy or financial implementation',()=>{
 for(const f of files){const source=readFileSync(f,'utf8');const ast=ts.createSourceFile(f,source,ts.ScriptTarget.Latest,true);
  function walk(n){let spec=null;
   if((ts.isImportDeclaration(n)||ts.isExportDeclaration(n))&&n.moduleSpecifier&&ts.isStringLiteral(n.moduleSpecifier))spec=n.moduleSpecifier.text;
   if(ts.isImportTypeNode(n)&&ts.isLiteralTypeNode(n.argument)&&ts.isStringLiteral(n.argument.literal))spec=n.argument.literal.text;
   if(ts.isCallExpression(n)&&(n.expression.kind===ts.SyntaxKind.ImportKeyword||n.expression.getText(ast)==='require')){
    assert.equal(n.arguments.length,1);assert.ok(ts.isStringLiteral(n.arguments[0]),'computed runtime import:'+f);spec=n.arguments[0].text;
   }
   if(spec){assert.notEqual(spec,'@workspace/v13-strategy');
    if(spec.startsWith('.'))assert.ok(resolveRelative(f,spec),'unreviewed cross-engine dependency:'+relative(root,f)+':'+spec);
    else assert.ok(external.has(spec),'unreviewed external dependency:'+spec);
   }ts.forEachChild(n,walk);
  }walk(ast);
 }
});
test('shared platform trust boundaries cannot silently drift from the qualified baseline',()=>{
 for(const b of manifest.sharedBoundaries)assert.equal(digest(resolve(repo,b.path)),b.baselineSha256,
  'platform change requires BOTH-engine qualification:'+b.path);
});
test('public composition contains two distinct engines and does not inherit Champion rollout flags for Warren',()=>{
 const source=readFileSync('src/lib/strata/sharedPersonalTradingControls.ts','utf8');
 assert.match(source,/createBotRuntimeRouter\(pool,/);
 assert.ok(source.includes("(runtimeRole==='WARREN'||runtimeRole==='ROUTER')?closedRuntime():championSession"));
 assert.ok(source.includes("(runtimeRole==='CHAMPION'||runtimeRole==='ROUTER')?closedRuntime():warrenSession"));
 assert.match(source,/expectedBotId:CHAMPION_RUNTIME_BOT/);assert.match(source,/expectedBotId:WARREN_RUNTIME_BOT/);
 const w=source.slice(source.indexOf('const warrenSession='),source.indexOf('export const personalTradingSession'));
 for(const name of ['PUBLIC_METADATA_PREFETCH','FINAL_PUBLIC_METADATA_PREFETCH','EARLY_DIRECT_PUBLIC_METADATA_PREFETCH',
  'OVERLAP_INITIAL_MARKET_READ','FINAL_ACCOUNT_SNAPSHOT_OVERLAP','BOUNDED_HISTORY_READS']){
  assert.ok(w.includes('STRATA_WARREN_'+name+'_ENABLED'));assert.ok(!w.includes('process.env.STRATA_'+name+'_ENABLED'));
 }
});

test('authentication and build-identity boundaries remain unchanged during retirement',()=>{
 for(const [p,hash] of [
  ['src/lib/strata/supabaseAuth.ts','0a987d4e43429675649994b56595faca4b7e750fde9428d4b9f546e8a3852f26'],
  ['src/lib/buildProvenance.ts','b9d3dbe763d72f370907565b545e6b0b5d97de77b540544211974f8210ac72d0'],
 ])assert.equal(digest(p),hash,'authentication or build boundary changed:'+p);
});