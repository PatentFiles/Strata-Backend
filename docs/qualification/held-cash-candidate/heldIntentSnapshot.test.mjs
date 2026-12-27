// In-memory database double. Exercise the actual snapshot helper, including
// its query contract, without creating a pool or reading any credentials.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readHeldIntents} from '../../../artifacts/api-server/src/lib/strata/heldIntentSnapshot.ts';

const account='fixture-account';
const scope=()=>Object.freeze({});
const changed=/held_intent_history_changed/;
function intent(n){
  return {id:'intent-'+n,account_id:account,created_at:new Date('2026-12-03T00:00:00Z'),
    request:{clientOrderId:'order-'+n,decision:{amount:20}},row_revision:String(100+n),
    held_row_digest:n.toString(16).padStart(64,'0')};
}
function fixture(rows=[intent(1),intent(2)]){
  const db={rows,calls:[],async query(sql,params){
    this.calls.push({sql,params});
    const full=sql.startsWith('SELECT i.*');
    return {rows:structuredClone(full?this.rows:this.rows.map(({id,row_revision,held_row_digest})=>
      ({id,row_revision,held_row_digest})))};
  }};
  return db;
}

test('read full rows once per request, compare proofs on every follow-up, lock the final rows',async()=>{
  const db=fixture(),key=scope();
  const first=await readHeldIntents(db,account,false,key);
  const expected=db.rows.map(({held_row_digest,...row})=>row);
  assert.deepEqual(first,expected);
  first[0].request.decision.amount=999;
  first[0].created_at.setTime(0);
  const second=await readHeldIntents(db,account,false,key);
  assert.deepEqual(second,expected);
  second[1].request.clientOrderId='edited';
  const last=await readHeldIntents(db,account,true,key);
  assert.deepEqual(last,expected);
  assert.equal(db.calls.length,3);
  for(const [i,{sql,params}] of db.calls.entries()){
    assert.deepEqual(params,[account]);
    assert.match(sql,i===0?/^SELECT i\.\*,/:/^SELECT i\.id,/);
    assert.match(sql,/i\.xmin::text AS row_revision/);
    assert.match(sql,/encode\(sha256\(pg_catalog\.record_send\(i\)\),'hex'\) AS held_row_digest/);
    assert.match(sql,/FROM public\.v13_production_intent i WHERE i\.account_id=\$1\s+ORDER BY i\.created_at,i\.id LIMIT 1001/);
    assert.equal(/FOR SHARE OF i\s*$/.test(sql),i===2);
  }
});

test('reject content changes, same-content rewrites, reordering, changed IDs and cardinality drift',async()=>{
  const mutations=[
    rows=>{rows[0].held_row_digest='f'.repeat(64);},
    rows=>{rows[0].row_revision='500';},
    rows=>rows.reverse(),
    rows=>{rows[1].id='other';},
    rows=>{rows[1].id=rows[0].id;},
    rows=>rows.pop(),
    rows=>rows.push(intent(3)),
    rows=>{rows.length=0;},
  ];
  for(const change of mutations)for(const locked of [false,true]){
    const db=fixture(),key=scope();
    await readHeldIntents(db,account,false,key);
    if(locked)await readHeldIntents(db,account,false,key);
    change(db.rows);
    await assert.rejects(readHeldIntents(db,account,locked,key),changed);
  }
});

test('scope must be frozen, primed and bound to a single account, separate requests cannot share proofs',async()=>{
  const db=fixture(),key=scope();
  await assert.rejects(readHeldIntents(db,account,false,{}),changed);
  await assert.rejects(readHeldIntents(db,account,true,key),changed);
  assert.equal(db.calls.length,0);
  await readHeldIntents(db,account,false,key);
  for(const lock of [true,false])await assert.rejects(readHeldIntents(db,'other',lock,key),changed);
  assert.equal(db.calls.length,1);
  db.rows[0].request.decision.amount=30;
  db.rows[0].held_row_digest='c'.repeat(64);
  assert.equal((await readHeldIntents(db,account,false,scope()))[0].request.decision.amount,30);
  assert.match(db.calls[1].sql,/^SELECT i\.\*,/);
  await assert.rejects(readHeldIntents(db,account,true,key),changed);
  const wrong=fixture([{...intent(1),account_id:'other'}]);
  await assert.rejects(readHeldIntents(wrong,account,false,scope()),changed);
});

test('reject malformed proofs on the full and locked reads, including a duplicate initial ID',async()=>{
  for(const patch of [{id:''},{id:42},{row_revision:101},{row_revision:'1.0'},{row_revision:''},
    {held_row_digest:null},{held_row_digest:'0'.repeat(63)},{held_row_digest:'G'.repeat(64)}]){
    for(const locked of [false,true]){
      const db=fixture(),key=scope();
      if(locked)await readHeldIntents(db,account,false,key);
      Object.assign(db.rows[0],patch);
      await assert.rejects(readHeldIntents(db,account,locked,key),changed);
    }
  }
  await assert.rejects(readHeldIntents(fixture([intent(1),intent(1)]),account,false,scope()),changed);
});

test('accept empty and maximum histories and reject the overflow sentinel or an insert after empty',async()=>{
  for(const count of [0,1000]){
    const db=fixture(Array.from({length:count},(_,i)=>intent(i))),key=scope();
    assert.equal((await readHeldIntents(db,account,false,key)).length,count);
    assert.equal((await readHeldIntents(db,account,true,key)).length,count);
    db.rows.push(intent(count));
    await assert.rejects(readHeldIntents(db,account,true,key),changed);
    if(count===1000)await assert.rejects(readHeldIntents(db,account,false,scope()),changed);
  }
});

test('concurrent first reads cannot overwrite a request baseline or suppress a database failure',async()=>{
  const db=fixture(),key=scope();
  const results=await Promise.allSettled([readHeldIntents(db,account,false,key),readHeldIntents(db,account,false,key)]);
  assert.equal(results.filter(x=>x.status==='fulfilled').length,1);
  assert.match(results.find(x=>x.status==='rejected').reason.message,changed);
  db.query=async()=>{throw Error('lock unavailable');};
  await assert.rejects(readHeldIntents(db,account,true,key),/lock unavailable/);
});
