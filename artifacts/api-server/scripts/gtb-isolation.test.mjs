import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const source = path => readFileSync(new URL('../src/lib/'+path, import.meta.url),'utf8').replaceAll('\r\n','\n');
test('the private GTB ledger differs only at the netted entry fill',()=>{
  const base = source('v13-production/ledger.ts');
  const local = source('gtb/ledger.ts');
  const hook = `            if(i.decision?.strategyId===GTB_ID){
              const paired=await netGtbFill(tx,a.id,i.market,i.id,i.side);
              delta+=paired.payout;
              pnl=paired.profit;
            }
`;
  assert.equal(local.split(hook).length,2);
  const normalized=local.replace(/^\/\/ GTB-private[^\n]*\n/,'')
    .replace('import {GTB_ID} from "../gtb/identity";\nimport {netGtbFill} from "../gtb/netting";\n','')
    .replaceAll('../v13-production/','./').replace(hook,'');
  assert.equal(normalized,base);
  assert.ok(!base.includes('netGtbFill'));
  assert.match(source('gtb/custody.ts'), /from "\.\/ledger"/);
});
test('only the designated service constructs a GTB session',()=>{
  assert.ok(source('strata/sharedPersonalTradingControls.ts').includes("runtimeRole==='WARREN'?createGtbSession(pool):closedStrikeRuntime()"));
});
