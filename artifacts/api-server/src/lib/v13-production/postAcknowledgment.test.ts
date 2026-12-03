import assert from "node:assert/strict";
import test from "node:test";
import { readKalshiV2OrderAcknowledgment } from "./postAcknowledgment";
const client="v13p-cli-fixture";
const id="3b23c1c7-f4ef-4f0d-8b9a-9e53c61f1a0d";
const reply=(value:unknown,status=201)=>Response.json(value,{ status });
test("retains a V2 acknowledgment for the exact client order", async()=>{
  assert.deepEqual(await readKalshiV2OrderAcknowledgment(reply({
    order_id:id,client_order_id:client,fill_count:"0",ts_ms:1715793600123,
  }),client),{orderId:id,venueAckTimestampMs:1715793600123});
});
test("invalid or absent provider timestamp preserves the exact acknowledged order only", async()=>{
  for (const ts_ms of [undefined,"1715793600123",0,-1,1715793600123.5,10000000000000]){
    assert.deepEqual(await readKalshiV2OrderAcknowledgment(reply({order_id:id,client_order_id:client,ts_ms}),client),{orderId:id});
  }
});
test("does not retain not-201, wrong-client, invalid ID, or malformed bodies",async()=>{
  for(const r of [reply({order_id:id,client_order_id:client},200),reply({order_id:id,client_order_id:"other"}),reply({order_id:"x\ny",client_order_id:client}),new Response("{",{status:201})]){
    assert.equal(await readKalshiV2OrderAcknowledgment(r,client),undefined);
  }
});
test("does not retain an over-limit body",async()=>{
  assert.equal(await readKalshiV2OrderAcknowledgment(reply({order_id:id,client_order_id:client,extra:"x".repeat(4096)}),client),undefined);
});
test("caps read duration even if stream cancel never settles",async()=>{
  let canceled=false;
  const r=new Response(new ReadableStream({cancel(){canceled=true;return new Promise(()=>{});}}),{status:201});
  assert.equal(await readKalshiV2OrderAcknowledgment(r,client),undefined);
  assert.equal(canceled,true);
});
