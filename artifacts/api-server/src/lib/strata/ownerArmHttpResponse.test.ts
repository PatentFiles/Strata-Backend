import test from 'node:test';
import assert from 'node:assert/strict';
import {sendDurableArmResponse} from './ownerArmHttpResponse';

test('durable PREPARING receipt is returned before slow owner checks complete',async()=>{
  const sent:string[]=[];
  let finish!:()=>void;
  const blocked=new Promise<void>(resolve=>{finish=resolve});
  const work=sendDurableArmResponse<string>(async accept=>{
    accept('PREPARING');
    await blocked;
    return 'READY';
  },receipt=>sent.push(receipt));
  assert.deepEqual(sent,['PREPARING']);
  finish();await work;
  assert.deepEqual(sent,['PREPARING'],'the final readback is obtained by GET; no duplicate POST response');
});
test('pre-commit validation refusal is returned once without an acceptance receipt',async()=>{
  const sent:string[]=[];
  await sendDurableArmResponse<string>(async()=> 'BLOCKED',v=>sent.push(v));
  assert.deepEqual(sent,['BLOCKED']);
});
test('duplicate callback invocations cannot emit a second HTTP response',async()=>{
  const sent:string[]=[];
  await sendDurableArmResponse<string>(async accept=>{accept('PREPARING');accept('PREPARING');return 'READY'},v=>sent.push(v));
  assert.deepEqual(sent,['PREPARING']);
});
