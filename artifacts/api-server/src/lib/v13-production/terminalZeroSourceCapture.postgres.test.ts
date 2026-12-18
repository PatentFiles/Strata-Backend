import test, {after} from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {Pool} from "pg";
import {ProductionLedger} from "./ledger";
import {digest, type Request, type Snapshot} from "./types";
import {reconciliationObservation} from "./reconciliationObservation";
import {zeroFillExitFixture} from "../strata/retainedZeroFillExitFixture";
import {
  currentExpectedHistoryRequests, readRetainedZeroFillOrders, validateRetainedZeroFillOrder,
  ZERO_FILL_ARCHIVE_KIND, ZERO_FILL_EXIT_ARCHIVE_KIND,
} from "../strata/retainedZeroFillOrderEvidence";

// Test the real account/intent transaction without creating an exchange adapter.
const url = process.env.V13_DISPOSABLE_DATABASE_URL;
assert.ok(url && /^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/.test(url)
  && process.env.DATABASE_URL === url && process.env.NODE_ENV === "test");
const db = new Pool({connectionString: url});
after(() => db.end());
const kind = "TERMINAL_ZERO_FILL_SOURCE_V1";
const captures = async (id:string) => (await db.query(
  "SELECT * FROM v13_production_observation WHERE account_id=$1 AND kind=$2", [id,kind])).rows;

async function seed(exit=false) {
  const owner=randomUUID(), account=randomUUID(), f=zeroFillExitFixture(owner,account);
  const id=exit?f.intent.id:randomUUID(), parentId=exit?f.parent.id:id;
  const req:Request=exit?f.request:{...f.parent.request,clientOrderId:"v13p-"+id};
  const decision=exit?f.intent.decision:f.parent.decision;
  const {policy_hash:policyHash,fee_fingerprint:fee}=f.parent;
  const snapshot:Snapshot=exit?f.snapshot:{...f.snapshot,positions:[],fills:[],cashMicros:"25000000",
    orders:[{orderId:randomUUID(),request:req,terminal:true,filledHundredths:"0"}]};
  await db.query(`INSERT INTO v13_production_account
    (id,owner_user_id,subaccount,exchange_index,key_fingerprint,cash_micros,initial_cash_micros,reserved_micros)
    VALUES($1,$2,1,2,$3,$4,25000000,$5)`,
    [account,owner,snapshot.identity.keyFingerprint,snapshot.cashMicros,exit?0:1550000]);
  await db.query(`INSERT INTO strata_direct_entry_source
    (id,account_id,market_ticker,crossing_key,observed_at,oldest_source_at,closes_at,evidence_bytes,evidence_sha256)
    VALUES($1,$2,$3,$3||':first',now(),now(),now()+interval '15 minutes','{}',$4)`,
    [account,account,req.market,digest({})]);
  async function insert(i:string,r:Request,d:object,filledParent=false) {
    const entry=r.action==="BUY";
    await db.query(`INSERT INTO v13_production_intent(id,account_id,parent_id,kind,market,side,state,
      request,decision,policy_hash,fee_fingerprint,capability_digest,client_order_id,exchange_order_id,
      reserved_micros,exit_fee_micros,filled_hundredths,terminal,direct_source_id,crossing_key,created_at,dispatch_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,0,$16,$17,$18,$19,$20,$21)`,
      [i,account,entry?null:parentId,entry?"ENTRY":"EXIT",r.market,r.side,filledParent?"TERMINAL":"UNKNOWN",
        r,d,policyHash,fee,digest({id:i,request:r,decision:d,policyHash,fee}),r.clientOrderId,
        filledParent?f.parent.exchange_order_id:null,exit?0:1550000,filledParent?300:0,filledParent,
        entry?account:null,entry?r.market+":first":null,entry?f.parent.created_at:f.intent.created_at,
        entry?f.parent.dispatch_at:f.intent.dispatch_at]);
  }
  if(exit){
    await insert(parentId,f.parent.request,f.parent.decision,true);
    const fill=f.snapshot.fills[0]!;
    await db.query(`INSERT INTO v13_production_event
      (account_id,event_id,intent_id,kind,digest,payload,cash_delta_micros,pnl_micros,occurred_at)
      VALUES($1,$2,$3,'FILL',$4,$5,-1550000,0,$6)`,
      [account,"fill:"+fill.id,parentId,digest(fill),fill,new Date(fill.occurredAtMs)]);
  }
  await insert(id,req,decision);
  await db.query(`INSERT INTO v13_production_position(id,account_id,market,side,quantity_hundredths,basis_micros)
    VALUES($1,$2,$3,$4,$5,$6)`,[parentId,account,req.market,req.side,exit?300:0,exit?1550000:0]);
  snapshot.observedAtMs=Date.now()-1;
  return {account,owner,id,parentId,snapshot,ledger:new ProductionLedger(db,account)};
}

for (const exit of [false,true]) test((exit?"EXIT":"ENTRY")+" retains an exact source once, without granting an archive", async()=>{
  const {account,owner,id,parentId,snapshot,ledger}=await seed(exit);
  const race=await Promise.allSettled([ledger.reconcile(snapshot,"0",Date.now()),
    new ProductionLedger(db,account).reconcile(snapshot,"0",Date.now())]);
  assert.equal(race.filter(r=>r.status==="fulfilled").length,1);
  assert.match(String(race.find(r=>r.status==="rejected")?.reason),/production_observation_raced/);
  const [capture]=await captures(account);
  const p=capture.payload;
  assert.equal(capture.digest,digest(p));
  assert.deepEqual(p.intentIds,[id]);
  assert.equal(p.accountId,account);
  assert.equal(p.ownerId,owner);
  assert.equal(p.authority,"NONE");
  assert.equal(p.tradingAuthorized,false);
  assert.deepEqual(p.snapshot,snapshot);
  const source=(await db.query("SELECT * FROM v13_production_observation WHERE account_id=$1 AND id=$2",
    [account,p.sourceObservationId])).rows[0];
  assert.equal(source.kind,"RECONCILIATION");
  assert.deepEqual(source.payload,reconciliationObservation(snapshot));
  assert.equal(p.sourceObservationDigest,source.digest);
  assert.equal(p.sourceSnapshotDigest,digest(p.snapshot));
  const intents=(await db.query("SELECT * FROM v13_production_intent WHERE account_id=$1",[account])).rows;
  const intent=intents.find(i=>i.id===id), parent=exit?intents.find(i=>i.id===parentId):undefined;
  assert.equal(intent.state,"TERMINAL");
  assert.equal(intent.filled_hundredths,"0");
  assert.deepEqual(await readRetainedZeroFillOrders(db,account,intents,true),[]);
  assert.throws(()=>validateRetainedZeroFillOrder(intent,capture,source,owner,account,parent));
  // Offline compatibility probe only. No operator archive is written.
  function validate(original:Snapshot,who=owner) {
    const payload={version:1,authority:"OPERATOR_HISTORY_RECOVERY_ONLY",tradingAuthorized:false,
      ownerId:owner,accountId:account,intentId:id,...(exit?{parentIntentId:parentId}:{}),
      sourceObservationId:source.id,sourceObservationDigest:source.digest,
      sourceSnapshotDigest:p.sourceSnapshotDigest,snapshot:original};
    const receipt={...capture,kind:exit?ZERO_FILL_EXIT_ARCHIVE_KIND:ZERO_FILL_ARCHIVE_KIND,
      payload,digest:digest(payload)};
    return validateRetainedZeroFillOrder(intent,receipt,source,who,account,parent);
  }
  const verified=validate(p.snapshot);
  assert.equal(verified.sourceSnapshotDigest,digest(snapshot));
  assert.throws(()=>validate(p.snapshot,randomUUID()));
  assert.throws(()=>validate({...p.snapshot,cashMicros:"1"}));
  if(exit) assert.throws(()=>validate({...p.snapshot,orders:[...p.snapshot.orders].reverse()}));
  const absent={...snapshot,orders:snapshot.orders.slice(1)};
  const requests=snapshot.orders.map(o=>o.request);
  assert.deepEqual(currentExpectedHistoryRequests({expectedRequests:requests},absent),requests);
  const history={expectedRequests:requests,retainedZeroFillOrders:[verified]};
  assert.deepEqual(currentExpectedHistoryRequests(history,absent),requests.slice(1));
  assert.throws(()=>currentExpectedHistoryRequests(history,{...snapshot,
    orders:[{...snapshot.orders[0]!,filledHundredths:"100"},...absent.orders]}));
  // A cold ledger sees the same order and then an omission. Neither poll
  // may duplicate the preimage or change historical truth.
  const cold=new ProductionLedger(db,account);
  await cold.reconcile(snapshot,"1",Date.now());
  await cold.reconcile(absent,"2",Date.now());
  assert.deepEqual(await captures(account),[capture]);
  const a=await cold.readAccount();
  assert.equal(a.cash_micros,snapshot.cashMicros);
  assert.equal(a.reserved_micros,"0");
  assert.equal(a.blocked_reason,null);
  assert.equal(a.execution_enabled,false);
  assert.equal(a.kill_switch,true);
  assert.equal(a.commissioned,false);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM v13_production_event WHERE account_id=$1",
    [account])).rows[0].n,exit?1:0);
});

test("missing, nonterminal, stale, wrong-account or unsigned observations cannot create a source",async()=>{
  const {account,ledger,snapshot}=await seed();
  await ledger.reconcile({...snapshot,orders:[]},"0",Date.now());
  await ledger.reconcile({...snapshot,orders:[{...snapshot.orders[0]!,terminal:false}]},"1",Date.now());
  const guard={now:Date.now,deadlineMs:Date.now()+10000,async lock(){},async beforeCommit(){}};
  for(const mismatch of [{authenticated:false},{complete:false},{cashExact:false},{observedAtMs:Date.now()-16000},
    {identity:{...snapshot.identity,keyFingerprint:"e".repeat(64)}}]){
    await assert.rejects(ledger.reconcileHeld({...snapshot,...mismatch},"2",guard),
      /production_history_incomplete_stale_or_cash_unproven|production_account_mismatch|production_held_reconciliation_expired/);
  }
  assert.deepEqual(await captures(account),[]);
  assert.equal((await ledger.readAccount()).reserved_micros,"1550000");
});

test("failure after capture rolls back the entire held transaction, including the source",async()=>{
  const {account,ledger,snapshot}=await seed();
  await assert.rejects(ledger.reconcileHeld(snapshot,"0",{
    now:Date.now,deadlineMs:Date.now()+10000,async lock(){},
    async beforeCommit(tx){
      const pending=await tx.query("SELECT kind FROM v13_production_observation WHERE account_id=$1",[account]);
      assert.deepEqual(pending.rows.map(r=>r.kind).sort(),["HELD_RECONCILIATION_RECEIPT","RECONCILIATION",kind]);
      throw Error("synthetic_lost_fence");
    },
  }),/synthetic_lost_fence/);
  assert.equal((await db.query("SELECT id FROM v13_production_observation WHERE account_id=$1",[account])).rowCount,0);
  assert.equal((await ledger.readAccount()).reserved_micros,"1550000");
  await new ProductionLedger(db,account).reconcile(snapshot,"0",Date.now());
  assert.equal((await captures(account)).length,1);
});
