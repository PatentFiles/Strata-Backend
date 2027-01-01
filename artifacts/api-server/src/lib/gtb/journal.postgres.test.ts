import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {Pool} from "pg";
import {GtbJournal,type Decision,type Custody} from "./journal";
import {flat} from "./engine";
import type {V5AuthenticatedSnapshot} from "../strike/v5/orderLifecycle";
import {digestV5OrderState} from "../strike/v5/orderLifecycle";
import {encodeV5Order} from "../strike/v5/venueOrders";

// Dedicated loopback-only cluster. Never inherit application DATABASE_URL or credentials.
test("GTB native journal isolation, competing claims, late fills and replay",
  {skip:process.env.GTB_LOCAL_POSTGRES_TEST!=="1"},async()=>{
 const db=new Pool({host:"127.0.0.1",port:55921,user:"gtb_local",database:"strata_gtb_isolated",
   ssl:false,max:5,connectionTimeoutMillis:2000});
 const closeMs=Date.UTC(2027,0,1,18,45),now=closeMs-300000;
 const market="KXBTC15M-27JAN011345-45";
 const first:Decision={ownerId:"user-a",accountId:"acct-a",accountBinding:"a".repeat(64),policyHash:"b".repeat(64),
   tape:{market,closeMs,bookMs:now-100,sourceMs:now-100,yesBid:480000,noBid:480000,
     yesDepth:50,noDepth:50,fairYes:500000,uncertainty:5000,adverseYes:0,moveBps:1},
   inventory:flat(market),budget:{stake:5000000n,cash:5000000n,portfolioRoom:5000000n},
   feeCeiling:10000,sequence:1,side:"YES"};
 const second={...first,ownerId:"user-b",accountId:"acct-b",accountBinding:"c".repeat(64)};
 const custody:Custody={
  async reserve(tx,d,bill){
   await tx.query("INSERT INTO private.test_reserves VALUES($1,$2,$3)",[d.accountId,bill.clientId,bill.reservationMicros]);
  },
  async account(tx,e,r){
   if(r.state.phase!=="TERMINAL_UNRECONCILED")return null;
   await tx.query("DELETE FROM private.test_reserves WHERE account_ref=$1 AND client_id=$2",[r.state.accountId,r.state.clientOrderId]);
   return {ownerId:e.ownerId,accountId:e.accountId,accountBinding:e.accountBinding,policyHash:first.policyHash,
     availableCashMicros:e.cashMicros,reservedMicros:"0",openExposureHundredths:String(r.state.filledHundredths),
     signedNetHundredths:String(r.state.filledHundredths),orderReservationRemainingMicros:"0",
     fillHistoryDigest:digestV5OrderState(r.state),observedAtMs:e.observedAtMs,ledgerRevision:2,complete:true};
  }
 };
 try{
  const identity=(await db.query("SELECT current_database() AS db,current_user AS who,inet_server_addr()::text AS host")).rows[0];
  assert.deepEqual(identity,{db:"strata_gtb_isolated",who:"gtb_local",host:"127.0.0.1/32"});
  await db.query("CREATE SCHEMA IF NOT EXISTS private");
  await db.query("DROP TABLE IF EXISTS private.gtb_fill_journal, private.gtb_order_journal, private.test_reserves");
  await db.query(readFileSync("src/lib/gtb/journal.sql","utf8"));
  await db.query("CREATE TABLE private.test_reserves(account_ref text,client_id text PRIMARY KEY,amount bigint CHECK(amount>0))");
  const controller=()=>new GtbJournal(db,custody,()=>now);
  const calls=await Promise.allSettled(Array.from({length:8},()=>controller().claim(first)));
  const successes=calls.filter(c=>c.status==="fulfilled");
  assert.equal(successes.length,1);
  const request=successes[0]!.value;
  const wire=encodeV5Order(request,now);
  assert.equal(wire.post_only,true);assert.equal(wire.side,"bid");
  const id=request.clientOrderId;
  const j=controller(); // new process-equivalent instance after unknown submit
  await assert.rejects(j.claim({...first,sequence:2}),/reconcile/);
  const other=await j.claim({...second,side:"NO"});
  assert.equal(encodeV5Order(other,now).side,"ask");
  await assert.rejects(j.cancel(second,id),/unavailable/);
  const snapshot:V5AuthenticatedSnapshot={ownerId:first.ownerId,accountId:first.accountId,accountBinding:first.accountBinding,
    complete:true,authenticated:true,historyExhaustiveFromMs:now-3000,observedAtMs:now,cashExact:true,cashMicros:"5000000",order:null,fills:[]};
  assert.equal(await j.reconcile(first,id,snapshot),"MISSING_ORDER_UNKNOWN");
  const order={clientOrderId:id,orderId:"ex-1",market,priceMicros:480000,initialHundredths:500,
    filledHundredths:0,remainingHundredths:500,side:"YES" as const,action:"BUY" as const,status:"RESTING" as const};
  await j.reconcile(first,id,{...snapshot,order});
  const fill={clientOrderId:id,orderId:"ex-1",market,side:"YES" as const,action:"BUY" as const,
    occurredAtMs:now,id:"f1",quantityHundredths:125,priceMicros:480000,grossMicros:"600000",feeMicros:"1100"};
  const partial={...snapshot,order:{...order,filledHundredths:125,remainingHundredths:375},fills:[fill,fill]};
  await j.reconcile(first,id,partial);
  await assert.rejects(j.reconcile(first,id,{...partial,fills:[]}),/gap/);
  await assert.rejects(j.reconcile(first,id,{...partial,fills:[{...fill,feeMicros:"1"}]}),/changed/);
  const cancels=await Promise.allSettled([j.cancel(first,id),controller().cancel(first,id)]);
  assert.equal(cancels.filter(c=>c.status==="fulfilled").length,1);
  const count=async(table:string)=>(await db.query("SELECT count(*)::int AS n FROM private."+table)).rows[0].n;
  assert.equal(await count("test_reserves"),2);
  const done={...snapshot,order:{...order,status:"CANCELED" as const,filledHundredths:250,remainingHundredths:0},
    fills:[fill,{...fill,id:"f2"}]};
  assert.equal(await controller().reconcile(first,id,done),"TERMINAL_WITH_POSITION");
  await controller().reconcile(first,id,done);
  assert.equal(await count("test_reserves"),1);
  assert.equal(await count("gtb_fill_journal"),2);
  await assert.rejects(j.claim(first),/inventory_mismatch/);
  const adjusted={...first,side:"NO" as const,inventory:{...first.inventory,yes100:250,netCost:1202200n}};
  await assert.rejects(j.claim(adjusted),/sequence/);
  const broken=new GtbJournal(db,{...custody,async reserve(tx,d,bill){
    await custody.reserve(tx,d,bill);throw Error("interrupted");
  }},()=>now);
  await assert.rejects(broken.claim({...adjusted,sequence:2}),/interrupted/);
  assert.equal(await count("gtb_order_journal"),2);
  assert.equal(await count("test_reserves"),1);
  const hedge=await controller().claim({...adjusted,sequence:2});
  assert.equal(hedge.side,"NO");assert.equal(hedge.quantityHundredths,200);
 }finally{await db.end();}
});
