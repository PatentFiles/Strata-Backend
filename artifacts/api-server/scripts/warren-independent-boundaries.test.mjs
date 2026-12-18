import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync,readdirSync} from 'node:fs';import {resolve,join} from 'node:path';import {createHash} from 'node:crypto';import ts from 'typescript';
const root=resolve('src/lib/warren-value/v3'),manifest=JSON.parse(readFileSync(join(root,'manifest.json'),'utf8'));const paths=new Set(manifest.files.map(x=>x.path));
const bytes=p=>createHash('sha256').update(readFileSync(p,'utf8').replaceAll('\r\n','\n')).digest('hex');
test('independent version has exact source manifest and no inherited strategy dependencies',()=>{
 assert.equal(manifest.version,'WARREN_INDEPENDENT_SOURCE_MANIFEST_V3');assert.equal(manifest.strategyId,'warren-independent-value-v3');assert.equal(manifest.semanticVersion,'1.0.0');assert.deepEqual(manifest.sharedStrategyDependencies,[]);
 assert.equal(manifest.financialAuthority,'NONE');assert.equal(manifest.nativeLiveBinding,'NOT_IMPLEMENTED');
 for(const f of manifest.files)assert.equal(bytes(join(root,f.path)),f.sha256,'unreviewed v3 bytes: '+f.path);
 for(const n of readdirSync(root).filter(n=>n.endsWith('.ts')&&!n.includes('.test')))assert.ok(paths.has(n),'unlisted v3 file '+n);
});
test('independent decision/order model imports no Champion, baseline Warren, signer, DB, HTTP or mutable policy module',()=>{
 for(const f of manifest.files){const source=readFileSync(join(root,f.path),'utf8'),ast=ts.createSourceFile(f.path,source,ts.ScriptTarget.Latest,true);
  const visit=n=>{let spec;
   if((ts.isImportDeclaration(n)||ts.isExportDeclaration(n))&&n.moduleSpecifier&&ts.isStringLiteral(n.moduleSpecifier))spec=n.moduleSpecifier.text;
   if(ts.isCallExpression(n)&&(n.expression.kind===ts.SyntaxKind.ImportKeyword||n.expression.getText(ast)==='require')){assert.equal(n.arguments.length,1);assert.ok(ts.isStringLiteral(n.arguments[0]),'computed import');spec=n.arguments[0].text;}
   if(spec){if(spec.startsWith('./'))assert.ok(paths.has(spec.slice(2)+'.ts'),f.path+':'+spec);else assert.ok(manifest.allowedExternalPackages.includes(spec),f.path+':'+spec);}
   if(ts.isCallExpression(n))assert.notEqual(n.expression.getText(ast),'fetch','production fetch in independent core');ts.forEachChild(n,visit);};visit(ast);
 }
});
test('existing live selections are not extended or switched to an unqualified independent build',()=>{
 const profiles=readFileSync('src/lib/warren-runtime/v1/experiments/profiles.ts','utf8');assert.doesNotMatch(profiles,/warren-independent-value-v3/);
 const runner=readFileSync('../../research/warren-value-v3/run.mjs','utf8');assert.match(runner,/WV3_OFFLINE_NETWORK_DENIED/);assert.match(runner,/Non-independent module in graph/);
 const route=readFileSync('src/routes/warrenIndependent.ts','utf8');assert.doesNotMatch(route,/router\.(post|put|patch|delete)\(/);assert.match(route,/status\(405\)/);
});
