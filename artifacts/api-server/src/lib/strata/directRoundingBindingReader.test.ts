import test from 'node:test';import assert from 'node:assert/strict';
import {createDirectRoundingBindingReader as reader} from './directRoundingBindingReader';
const acc='strata-account-'+'c'.repeat(24), owner='11111111-1111-4111-8111-111111111111';
const row={accountId:acc,subaccount:1,exchangeIndex:2,executionFingerprint:'a'.repeat(64),verificationFingerprint:'b'.repeat(64)};
test('bound metadata only, two parameters, no credential material returned',async()=>{const r=reader(async(sql,args)=>{assert.match(sql,/^\s*SELECT/i);assert.doesNotMatch(sql,/vault|private_key|for update/i);assert.deepEqual(args,[acc,owner]);return {rows:[{...row,unexpected:'do not emit'}]};},owner,acc);assert.deepEqual(await r(acc),row);});
test('no cross-owner or cross-account caller input',async()=>{let calls=0;const r=reader(async()=>{calls++;return {rows:[]};},owner,acc);assert.equal(await r(acc+'x'),null);assert.equal(calls,0);assert.throws(()=>reader(async()=>({rows:[]}),'fake',acc));});
for(const rows of [[],[row,row],[{...row,exchangeIndex:1}],[{...row,accountId:'other'}],[{...row,verificationFingerprint:row.executionFingerprint}],[{...row,subaccount:'1'}]])test('refuse missing, ambiguous, or invalid binding '+JSON.stringify(rows).slice(0,110),async()=>assert.equal(await reader(async()=>({rows}),owner,acc)(acc),null));
