import {receiptLine} from './close.mjs';
import {digest} from './source.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
const bad='STRATA_OWNER_COMPONENT '+digest('{}\n')+' {}';
test('host refuses absent or repeated component output',()=>{
  for(const log of ['',bad+'\n'+bad, bad+'x'.repeat(6100)])
    assert.throws(()=>receiptLine(log,{}),/missing_or_repeated_marker/);
});
test('host refuses altered, incomplete or noncanonical output',()=>{
  assert.throws(()=>receiptLine(bad+' ',{}),/bad_component_digest/);
  assert.throws(()=>receiptLine(bad,{}),/scope_changed/);
  const json='{"orders":1,"orders":0}';
  assert.throws(()=>receiptLine('STRATA_OWNER_COMPONENT '+digest(json+'\n')+' '+json,{}),/scope_changed/);
});
