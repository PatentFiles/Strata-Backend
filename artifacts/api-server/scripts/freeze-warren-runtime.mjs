import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import ts from 'typescript';

// Explicit source fork. NEVER run automatically during build/deploy: doing so
// would silently import future Champion changes into the Warren engine.
const baseline=process.argv[2];
if(!/^[a-f0-9]{40}$/.test(baseline??''))throw Error('explicit_40_character_baseline_required');
const repo=execFileSync('git',['rev-parse','--show-toplevel'],{encoding:'utf8'}).trim();
const root='artifacts/api-server/src/lib/warren-runtime/v1';
if(fs.existsSync(path.join(repo,root)))throw Error('warren_snapshot_already_exists_do_not_overwrite');
const files=new Set(execFileSync('git',['ls-tree','-r','--name-only',baseline],{cwd:repo,encoding:'utf8'}).trim().split('\n'));
const src='artifacts/api-server/src/lib/';
const shared=new Set([
 src+'strata/ownerArmContext.ts', // Same authenticated owner/STOP cancellation context.
 src+'strata/deployedGitSha.ts', // Supported API boot permanently disables legacy execution.
 src+'brtiDecisionEvents.ts',src+'brtiDecisionPublisher.ts',src+'kalshiBrtiShadowStream.ts', // Read-only authenticated publisher.
 src+'kalshiAccountClient.ts',src+'readOnlyRateLimit.ts', // One credential-scoped venue quota across all callers.
 src+'logger.ts','lib/db/src/poolConfig.ts',
]);
const contents=new Map(),edges=new Map(),bridges=new Set(),externals=new Set();
const read=f=>{if(!contents.has(f))contents.set(f,execFileSync('git',['show',baseline+':'+f],{cwd:repo,encoding:'utf8',maxBuffer:8e6}).replaceAll('\r\n','\n'));return contents.get(f);};
const resolve=(from,s)=>{
 if(s==='@workspace/v13-strategy')return 'lib/v13-strategy/src/index.ts';
 if(!s.startsWith('.')){externals.add(s);return null;}
 const r=path.posix.normalize(path.posix.join(path.posix.dirname(from),s));
 const options=[r,r+'.ts',r+'.tsx',r+'.mjs',r.replace(/\.js$/,'.ts'),r+'/index.ts'];
 const found=options.find(f=>files.has(f));if(!found)throw Error('unresolved_snapshot_import:'+from+':'+s);return found;
};
const target=f=>f.startsWith(src)?root+'/'+f.slice(src.length):f.startsWith('lib/v13-strategy/src/')?root+'/base-strategy/'+f.slice('lib/v13-strategy/src/'.length):null;
function specs(f){const ast=ts.createSourceFile(f,read(f),ts.ScriptTarget.Latest,true);const out=[];function walk(n){
 let node=null;
 if((ts.isImportDeclaration(n)||ts.isExportDeclaration(n))&&n.moduleSpecifier&&ts.isStringLiteral(n.moduleSpecifier))node=n.moduleSpecifier;
 if(ts.isImportTypeNode(n)&&ts.isLiteralTypeNode(n.argument)&&ts.isStringLiteral(n.argument.literal))node=n.argument.literal;
 if(ts.isCallExpression(n)&&n.arguments.length&&ts.isStringLiteral(n.arguments[0])&&(n.expression.kind===ts.SyntaxKind.ImportKeyword||n.expression.getText(ast)==='require'))node=n.arguments[0];
 if(node)out.push({start:node.getStart(ast),end:node.end,spec:node.text});ts.forEachChild(n,walk);
 }walk(ast);return out;}
function visit(f){if(edges.has(f))return;edges.set(f,[]);if(!target(f))throw Error('unexpected_snapshot_boundary:'+f);
 const imports=specs(f).map(x=>({...x,resolved:resolve(f,x.spec)}));edges.set(f,imports);
 for(const x of imports){if(!x.resolved)continue;if(shared.has(x.resolved)){bridges.add(x.resolved);continue;}visit(x.resolved);}
}
visit(src+'strata/personalExecutionSupervisor.ts');
const entries=[];
for(const [f,imports] of edges){const dest=target(f);let code=read(f);
 for(const imp of [...imports].sort((a,b)=>b.start-a.start)){if(!imp.resolved)continue;const actual=shared.has(imp.resolved)?imp.resolved:target(imp.resolved);
 let rel=path.posix.relative(path.posix.dirname(dest),actual).replace(/\.(ts|tsx)$/,'');if(!rel.startsWith('.'))rel='./'+rel;
 code=code.slice(0,imp.start)+JSON.stringify(rel)+code.slice(imp.end);
 }
 fs.mkdirSync(path.dirname(path.join(repo,dest)),{recursive:true});fs.writeFileSync(path.join(repo,dest),code);
 entries.push({source:f,path:dest.slice(root.length+1),sourceSha256:createHash('sha256').update(read(f)).digest('hex'),forkSha256:createHash('sha256').update(code).digest('hex')});
}
const manifest={version:'WARREN_RUNTIME_FORK_V1',baseline,botId:'warren-buffett-delayed-cross-v1',
 authority:'NONE_WITHOUT_EXISTING_OWNER_AND_EXACT_RELEASE_APPROVAL',
 accounting:'Independent implementation; existing owner-account ledger remains the sole cash authority. No balance/history copied.',
 sharedBoundaries:[...bridges].sort().map(f=>({path:f,baselineSha256:createHash('sha256').update(read(f)).digest('hex')})),
 externalPackages:[...externals].filter(x=>x!=='@workspace/v13-strategy').sort(),files:entries.sort((a,b)=>a.path.localeCompare(b.path))};
fs.writeFileSync(path.join(repo,root,'manifest.json'),JSON.stringify(manifest,null,2)+'\n');
console.log(JSON.stringify({baseline,files:entries.length,sharedBoundaries:[...bridges].sort(),root}));