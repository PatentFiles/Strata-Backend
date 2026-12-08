/**
 * ProductionWorker orders-OFF BRTI restart integration: exercises the REAL
 * worker scheduler and production BRTI reader, but with an inert ledger and
 * exchange. No database, account key, remote calls, order sender, or live
 * execution permission is present in the fixture.
 *
 * IMPORTANT: This proves worker orchestration with authenticated-frame
 * STRUCTURE, not a live provider signer or fee-mode qualification. The
 * protected hosted BRTI signer rehearsal is a distinct prerequisite.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { ProductionWorker } from "./worker";
import type { ProductionExecutor } from "./executor";
import {createDecisionBrtiReader} from "../strata/brtiDecisionFeed";
import {openDecisionBrtiConnection,isCurrentDecisionBrti} from "../brtiDecisionPublisher";
import {parseKalshiFastBrtiTick} from "../cfBenchmarksFastReference";
import {liveEmergencyPolicyBlockReason} from "./liveEmergencyPolicy";

const channel="cfbenchmarks_value_5hz";
const sid=17;
function frames(){
  const connection=openDecisionBrtiConnection();
  const at=Date.now();
  connection.observe({type:"subscribed",id:3,msg:{sid,channel}},at);
  connection.observe({type:channel+"_indexlist",id:4,sid,msg:{index_ids:["BRTI"]}},at);
  let seq=0;
  function emit(){
    const received=Date.now();
    const source=received-7;
    const value="100123";
    const row={type:channel,sid,seq:++seq,msg:{index_id:"BRTI",
      source_ts_ms:source,received_at:received-3,value_usd:value,
      data:JSON.stringify({type:"value",id:"BRTI",time:source,value})}};
    connection.observe(row,received,parseKalshiFastBrtiTick(row,received));
  }
  return {connection,emit};
}
type Observation={seq:number;sourceAt:number;generation:string};
async function workerBoot(feeMode:"HISTORICAL"|"REVIEWED"):Promise<Observation>{
  const session=frames();
  const btc=createDecisionBrtiReader();
  let entries=0,orders=0,finished=false,resolve!: (v:Observation)=>void;
  const consumed=new Promise<Observation>(r=>{resolve=r});
  const exchange={mode:"PAPER" as const,submit:()=>{orders++;throw Error("UNAUTHORIZED_EXCHANGE_SUBMIT")}};
  const fake={
    exchange,independentSourceBound:true,accountOwnerUserId:null,
    ledger:{accountId:"disposable-brti-"+feeMode,
      pool:{query:async()=>({rows:[]})},
      transaction:async (action:(tx:unknown,account:unknown)=>Promise<unknown>)=>action({}, {})},
    gate:async()=>{},
    reconcile:async()=>({technicalRenewal:"settled"}),
    captureIndependentEntry:async()=>{
      entries++;
      const read=btc();
      // Both ticks are published strictly after the worker requests a new
      // reading. Old cached frames can never satisfy the newly booted reader.
      const first=setTimeout(session.emit,18);
      const second=setTimeout(session.emit,45);
      try{
        const value=await read;
        assert.ok(value.brti && isCurrentDecisionBrti(value.brti));
        assert.equal(value.price,100123);
        assert.ok(value.brti.seq>=2);
        finished=true;
        resolve({seq:value.brti.seq,sourceAt:value.brti.sourceTimestampMs,
          generation:value.brti.generation});
        return null; // NEVER produce a source ID or prepare an entry
      }finally{clearTimeout(first);clearTimeout(second)}
    },
  };
  const worker=new ProductionWorker(fake as unknown as ProductionExecutor,
    60000,()=>{},()=>true,async()=>{},undefined,null,true);
  try{
    assert.equal(liveEmergencyPolicyBlockReason(true),"brti_live_emergency_policy_unset");
    await worker.start();
    let timer:ReturnType<typeof setTimeout>|undefined;
    const deadline=new Promise<never>((_,reject)=>{
      timer=setTimeout(()=>reject(Error("orders_off_worker_brti_timeout")),2500);
    });
    let record:Observation;
    try{record=await Promise.race([consumed,deadline]);}
    finally{if(timer)clearTimeout(timer);}
    assert.ok(finished);
    assert.equal(entries,1);
    assert.equal(orders,0);
    return record;
  }finally{
    worker.stop();
    session.connection.close();
    await worker.whenIdle();
  }
}
test("real ProductionWorker consumes fresh BRTI after replacement boot; no order path", async()=>{
  const first=await workerBoot("HISTORICAL");
  const second=await workerBoot("REVIEWED");
  assert.notEqual(first.generation,second.generation);
  assert.ok(second.sourceAt>first.sourceAt);
});

test("the actual LIVE worker cannot bypass the unapproved emergency policy",async()=>{
 let reconciliation=0,wire=0;
 const fake={exchange:{mode:"LIVE" as const,submit:()=>{wire++;}},
   reconcile:async()=>{reconciliation++;}};
 const worker=new ProductionWorker(fake as unknown as ProductionExecutor,
   60000,()=>{},()=>true,async()=>{},undefined,null,true);
 try{
  await assert.rejects(worker.start(),/brti_live_emergency_policy_unset/);
  assert.equal(reconciliation,0);
  assert.equal(wire,0);
  assert.equal(worker.isScheduled(),false);
 }finally{worker.stop();}
});

test("cached or lost BRTI cannot be reused by a worker decision reader",async()=>{
 const s=frames();
 const read=createDecisionBrtiReader();
 try{
  const pending=read();
  const a=setTimeout(s.emit,20);
  const b=setTimeout(s.emit,48);
  let event;
  try{event=(await pending).brti;}
  finally{clearTimeout(a);clearTimeout(b);}
  assert.ok(event && isCurrentDecisionBrti(event));
  const controller=new AbortController();
  const next=read(controller.signal);
  const cancel=setTimeout(()=>controller.abort(),22);
  try{await assert.rejects(next,/brti_decision_aborted/);}
  finally{clearTimeout(cancel);}
  s.connection.close();
  assert.equal(isCurrentDecisionBrti(event),false);
  await assert.rejects(read(),/brti_decision_unavailable/);
 }finally{s.connection.close();}
});
