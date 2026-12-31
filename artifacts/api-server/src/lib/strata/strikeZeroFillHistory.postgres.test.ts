import test, {after} from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {Pool} from "pg";
import {ProductionLedger} from "../v13-production/ledger";
import {digest, type Request, type Snapshot} from "../v13-production/types";
import {readFileSync} from "node:fs";
import {readNeverPostedReleaseHistory} from "./neverPostedReleaseHistory";
import {migrationFlatHistoryCheck} from "./ownerApiFeePolicyMigration";
import {readStrikeZeroSources,verifyStrikeZeroSources} from "./strikeZeroFillHistory";
import {withOwnerArmFence} from "./ownerArmContext";
import {zeroFillExitFixture} from "./retainedZeroFillExitFixture";
import {currentExpectedHistoryRequests} from "./retainedZeroFillOrderEvidence";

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
  const id=randomUUID(), parentId=exit?randomUUID():id;
  f.intent.id=id;
  f.parent.id=parentId;
  f.request.clientOrderId="v13p-"+id;
  f.parent.request.clientOrderId="v13p-"+parentId;
  f.snapshot.fills[0]!.clientOrderId=f.parent.request.clientOrderId;
  const req:Request=exit?f.request:{...f.parent.request,clientOrderId:"v13p-"+id};
  const {policy_hash:policyHash,fee_fingerprint:fee}=f.parent;
  const snapshot:Snapshot=exit?f.snapshot:{...f.snapshot,positions:[],fills:[],cashMicros:"25000000",
    orders:[{orderId:randomUUID(),request:req,terminal:true,filledHundredths:"0"}]};
  await db.query(`INSERT INTO v13_production_account
    (id,owner_user_id,subaccount,exchange_index,key_fingerprint,cash_micros,initial_cash_micros,reserved_micros)
    VALUES($1,$2,1,2,$3,$4,25000000,$5)`,
    [account,owner,snapshot.identity.keyFingerprint,snapshot.cashMicros,exit?0:1550000]);
  async function insert(i:string,r:Request,filledParent=false) {
    const entry=r.action==="BUY", strategyId="strike-quantitative-v4", parameterHash=digest("params");
    const intent={market:r.market,action:r.action,side:r.side,mode:"IOC",priceMicros:r.limitMicros,
      centicontracts:300,decisionDigest:digest("decision")};
    const d={strategyId,version:"4.6.0",parameterHash,scope:{accountBinding:digest({accountId:account,ownerId:owner}),policyHash},
      source:{strategyId,bot_strategy_id:strategyId,parameterHash,strike_source_id:entry?i:null},intent};
    if(entry)await db.query(`INSERT INTO private.strata_strike_v4_live_source
      (id,execution_account_id,owner_user_id,market_ticker,observed_at,decision_digest,evidence_digest,original_evidence)
      VALUES($1,$2,$3,$4,now(),$5,$6,$7)`,[i,account,owner,r.market,intent.decisionDigest,digest(d),d]);
    await db.query(`INSERT INTO v13_production_intent(id,account_id,parent_id,kind,market,side,state,
      request,decision,policy_hash,fee_fingerprint,capability_digest,client_order_id,exchange_order_id,
      reserved_micros,exit_fee_micros,filled_hundredths,terminal,strike_source_id,crossing_key,created_at,dispatch_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,0,$16,$17,$18,$19,$20,$21)`,
      [i,account,entry?null:parentId,entry?"ENTRY":"EXIT",r.market,r.side,filledParent?"TERMINAL":"UNKNOWN",
        r,d,policyHash,fee,digest({id:i,request:r,decision:d,policyHash,fee}),r.clientOrderId,
        filledParent?f.parent.exchange_order_id:null,exit?0:1550000,filledParent?300:0,filledParent,
        entry?i:null,entry?r.market+":first":null,entry?f.parent.created_at:f.intent.created_at,
        entry?f.parent.dispatch_at:f.intent.dispatch_at]);
  }
  if(exit){
    await insert(parentId,f.parent.request,true);
    const fill=f.snapshot.fills[0]!;
    await db.query(`INSERT INTO v13_production_event
      (account_id,event_id,intent_id,kind,digest,payload,cash_delta_micros,pnl_micros,occurred_at)
      VALUES($1,$2,$3,'FILL',$4,$5,-1550000,0,$6)`,
      [account,"fill:"+fill.id,parentId,digest(fill),fill,new Date(fill.occurredAtMs)]);
  }
  await insert(id,req);
  await db.query(`INSERT INTO v13_production_position(id,account_id,market,side,quantity_hundredths,basis_micros)
    VALUES($1,$2,$3,$4,$5,$6)`,[parentId,account,req.market,req.side,exit?300:0,exit?1550000:0]);
  snapshot.observedAtMs=Date.now()-1;
  return {account,owner,id,parentId,snapshot,ledger:new ProductionLedger(db,account)};
}

test("two stopped Warren accounts can reconcile omitted terminal IOC orders with the original evidence only",async t=>{
  await db.query("CREATE SCHEMA IF NOT EXISTS private");
  await db.query(readFileSync("../../supabase/migrations/20261228203000_strike_live_entry_source.sql","utf8"));
  const lookup=readFileSync("../../supabase/migrations/20261231234700_strike_zero_fill_source_lookup.sql","utf8");
  // Exercise both a fresh install and a replay on an already indexed database.
  for(let n=0;n<2;n++)await db.query("BEGIN;\n"+lookup+"\nCOMMIT;");
  const index=await db.query(`SELECT indisready,indisvalid FROM pg_catalog.pg_index
    WHERE indexrelid='public.strata_observation_zero_fill_source_lookup_v1'::regclass
      AND indrelid='public.v13_production_observation'::regclass`);
  assert.deepEqual(index.rows,[{indisready:true,indisvalid:true}]);
  const saved=process.env.STRATA_EXECUTION_RUNTIME_ROLE;
  t.after(()=>{if(saved===undefined)delete process.env.STRATA_EXECUTION_RUNTIME_ROLE;else process.env.STRATA_EXECUTION_RUNTIME_ROLE=saved;});
  for(const exit of [false,true])await t.test(exit?"zero-fill reducing EXIT":"zero-fill ENTRY",async()=>{
    process.env.STRATA_EXECUTION_RUNTIME_ROLE="WARREN";
    const {account,owner,id,snapshot,ledger}=await seed(exit);
    await ledger.reconcile(snapshot,"0",Date.now());
    const before=await ledger.readAccount();
    const opts={expiredExitOwnerId:owner};
    const history=await readNeverPostedReleaseHistory(db,account,false,opts);
    assert.equal(history.neverPosted.length,0);
    assert.equal(history.retainedZeroFillOrders,undefined);
    assert.equal(history.strikeZeroSources?.length,1);
    assert.equal(history.strikeZeroSources?.[0]?.intentId,id);
    assert.deepEqual(currentExpectedHistoryRequests(history,snapshot),history.expectedRequests);
    const absent={...snapshot,orders:snapshot.orders.slice(1)};
    assert.deepEqual(migrationFlatHistoryCheck(absent,history.expectedRequests),
      {ok:false,reason:"exchange_and_ledger_history_incomplete"});
    const expected=currentExpectedHistoryRequests(history,absent);
    assert.equal(expected.length,snapshot.orders.length-1);
    // An open holding still stops ARM. A historical zero never erases its parent.
    assert.deepEqual(migrationFlatHistoryCheck(absent,expected),
      exit?{ok:false,reason:"authenticated_exchange_not_flat"}:{ok:true});
    if(exit)assert.equal(migrationFlatHistoryCheck({...absent,orders:[]},expected).ok,false);
    const o=snapshot.orders[0]!;
    for(const altered of [{...o,terminal:false},{...o,filledHundredths:"100"},
      {...o,orderId:randomUUID()},{...o,request:{...o.request,limitMicros:1}}]){
      assert.throws(()=>currentExpectedHistoryRequests(history,{...absent,orders:[altered,...absent.orders]}));
    }
    for(const altered of [{authenticated:false},{complete:false},{cashExact:false},{unexplainedCashActivity:true},
      {historyFromMs:1},{observedAtMs:snapshot.observedAtMs-1},
      {identity:{...snapshot.identity,keyFingerprint:"e".repeat(64)}},{orders:[o,o]}]){
      assert.throws(()=>currentExpectedHistoryRequests(history,{...absent,...altered}));
    }
    const fill=zeroFillExitFixture().snapshot.fills[0]!;
    assert.throws(()=>currentExpectedHistoryRequests(history,{...absent,fills:[{...fill,orderId:o.orderId}]}));
    const [z]=await captures(account);
    // Instrument actual PostgreSQL reads. A subsequent read must hit the
    // original rows, and each new attempt must rediscover them independently.
    const fence={ownerId:owner,accountId:account,requestId:randomUUID(),epoch:"1",
      sha:"a".repeat(40),phase:"PREPARING" as const};
    const parameters:number[]=[];
    const read=(tamper?:"missing"|"changed")=>readStrikeZeroSources({
      async query(sql,args=[]){
        parameters.push(args.length);
        if(args.length===3)assert.deepEqual(args[2],[z.id]);
        const {rows}=await db.query(sql,args);
        if(tamper==="missing")return {rows:[]};
        if(tamper==="changed")return {rows:rows.map(r=>({...r,source_digest:digest("changed")}))};
        return {rows};
      }
    },account,owner,history.rows);
    await withOwnerArmFence(fence,async()=>{
      assert.deepEqual(await read(),history.strikeZeroSources);
      assert.deepEqual(await read(),history.strikeZeroSources);
      await assert.rejects(read("missing"),/strike_terminal_zero_evidence_unverified/);
      await assert.rejects(read("changed"),/strike_terminal_zero_evidence_unverified/);
    });
    await withOwnerArmFence({...fence,requestId:randomUUID()},async()=>{
      assert.deepEqual(await read(),history.strikeZeroSources);
    });
    assert.deepEqual(parameters,[2,3,3,3,2]);
    const s=(await db.query("SELECT * FROM v13_production_observation WHERE account_id=$1 AND id=$2",
      [account,z.payload.sourceObservationId])).rows[0];
    const joined={...z,owner_id:owner,co_written:true,source_kind:s.kind,source_id:s.id,source_digest:s.digest,
      source_payload:s.payload,source_observed_at:s.observed_at,conflicts:[]};
    const validate=(patch:Record<string,unknown>,intents=history.rows)=>
      verifyStrikeZeroSources([{...joined,...patch}],intents,account,owner);
    assert.deepEqual(validate({}),history.strikeZeroSources);
    for(const patch of [{conflicts:[id]},{co_written:false},{source_id:randomUUID()},{owner_id:randomUUID()},
      {digest:digest("changed")},{source_payload:{...s.payload,complete:false}}])assert.throws(()=>validate(patch));
    const payload={...z.payload,snapshot:{...snapshot,cashMicros:"0"}};
    assert.throws(()=>validate({payload,digest:digest(payload)}));
    for(const patch of [{account_id:randomUUID()},{state:"UNKNOWN"},{terminal:false},{reserved_micros:"1"},
      {capability_digest:"a".repeat(64)},{exchange_order_id:randomUUID()},{filled_hundredths:"1"}]){
      assert.throws(()=>validate({},history.rows.map(i=>i.id===id?{...i,...patch}:i)));
    }
    if(exit)assert.throws(()=>validate({},history.rows.filter(i=>i.id===id)));
    await assert.rejects(readNeverPostedReleaseHistory(db,account,false,{expiredExitOwnerId:randomUUID()}));
    const tx=await db.connect();
    try{
      await tx.query("BEGIN");
      await tx.query("SELECT id FROM v13_production_account WHERE id=$1 FOR UPDATE",[account]);
      const locked=await readNeverPostedReleaseHistory(tx,account,true,opts);
      assert.equal(locked.historyDigest,history.historyDigest);
    }finally{await tx.query("ROLLBACK");tx.release();}
    process.env.STRATA_EXECUTION_RUNTIME_ROLE="CHAMPION";
    const champion=await readNeverPostedReleaseHistory(db,account,false,opts);
    assert.equal(champion.strikeZeroSources,undefined);
    assert.equal(currentExpectedHistoryRequests(champion,absent).length,history.expectedRequests.length);
    assert.deepEqual(await ledger.readAccount(),before);
    assert.equal((await captures(account)).length,1);
  });
});
