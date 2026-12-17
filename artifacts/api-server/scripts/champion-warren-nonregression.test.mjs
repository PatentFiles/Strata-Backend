import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {createHash} from 'node:crypto';import {resolve} from 'node:path';
const baseline=JSON.parse(readFileSync(new URL('./champion-warren-baseline.json',import.meta.url),'utf8'));
test('Warren experiments leave the original C52 strategy, worker, sizing, executor and ledger byte-identical',()=>{
 assert.match(baseline.baseline,/^[a-f0-9]{40}$/);assert.equal(baseline.files.length,12);
 for(const file of baseline.files){const actual=createHash('sha256').update(readFileSync(resolve('../..',file.path),'utf8').replaceAll('\r\n','\n')).digest('hex');assert.equal(actual,file.sha256,'C52 change requires its own explicit reviewed release: '+file.path);}
});
test('isolated services construct only their engine; uncertain remote writes cannot fall back to C52',()=>{
 const source=readFileSync('src/lib/strata/sharedPersonalTradingControls.ts','utf8');
 assert.ok(source.includes("(runtimeRole==='WARREN'||runtimeRole==='ROUTER')?{...closedRuntime()"));assert.ok(source.includes("(runtimeRole==='CHAMPION'||runtimeRole==='ROUTER')?closedRuntime():createFrozenWarrenSession"));
 const router=readFileSync('src/lib/strata/warrenRuntimeBoundary.ts','utf8');assert.ok(router.includes("redirect:'error'"));assert.ok(router.includes('retryAuthorized:false'));
});
