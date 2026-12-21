import assert from 'node:assert/strict';
import {readFileSync as read,writeFileSync} from 'node:fs';
import {execFileSync as run} from 'node:child_process';
const sha=run('git',['-C','source','rev-parse','HEAD'],{encoding:'utf8'}).trim();
assert.equal(sha,'2c7929fc256515415dd68e06ffc694a7b1e2a764');
assert.equal(run('git',['-C','source','rev-parse','HEAD^{tree}'],{encoding:'utf8'}).trim(),'f46e336e09aca5835bd961e2cb3dfe82ac34e2d8');
assert.equal(run('git',['-C','source','status','--porcelain'],{encoding:'utf8'}),'');
const src=f=>read('source/artifacts/api-server/src/'+f,'utf8');
assert.match(read('source/docs/operations/flex-issuer-candidate/01-default-off-schema.sql','utf8'),/flex_active_installed_inert CHECK\(execution_authority IS FALSE\)/);
assert.match(src('lib/strata/ownerArmStore.ts'),/await requireDirectRunForStart\(tx/);
assert.match(src('lib/strata/personalExecutionSupervisor.ts'),/directRounding\.assertWire\(token\)/);
assert.match(src('direct-review/market-reader/privateReaderProcess.ts'),/await mountPrivateReader\(/);
assert.match(src('lib/v13-production/executor.ts'),/flex_shadow_locked_final_no_transport/);
for(const fee of ['durable','reviewed'])run(process.execPath,['verify-native.mjs',fee],{stdio:'inherit'});
for(const t of ['readerHostIntegration','flexShadow']){
 const lines=read(t+'.postgres.test.ts.log','utf8').split('\n');
 const matches=lines.filter(l=>l.startsWith('{"fixtureRelease":')).map(l=>JSON.parse(l));
 assert.equal(matches.length,1);
 assert.equal(matches[0].fixtureRelease,sha);
 assert.equal(matches[0].tree,'f46e336e09aca5835bd961e2cb3dfe82ac34e2d8');
 assert.equal(matches[0].executionAuthority,'NONE');
 assert.ok(lines.includes('server stopped'));
}
const status={sha,tree:'f46e336e09aca5835bd961e2cb3dfe82ac34e2d8',syntheticOnly:true,orders:0,hostedProviderRead:false,
 flexActiveGrant:false,readerAndShadow:'isolated-components-passed',fullQualification:'BLOCKED',armStart:'NOT_CLEARED'};
console.log(JSON.stringify(status));
writeFileSync('blocked.json', JSON.stringify(status)+'\n',{flag:'wx'});
process.exitCode=78;
