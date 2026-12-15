import assert from "node:assert/strict";
import {createServer,request} from "node:http";
import {randomUUID,createPublicKey,constants,verify} from "node:crypto";
import {once} from "node:events";
import {encodeProductionOrder} from "../v13-production/transport";

type Body = ReturnType<typeof encodeProductionOrder>;
type LocalReceipt = {body:Body;orderId:string;accepted:boolean};
const path = "/trade-api/v2/portfolio/events/orders";

// Imported only by disposable PG tests. No DNS or forwarding to the URL
// selected by the adapter. The host launcher must enforce loopback as well.
export async function localSignedRecorder(key:{keyId:string;privateKey:string},
  receive:(body:Body,orderId:string,index:number)=>boolean) {
  assert.equal(process.env.NODE_ENV,"test");
  assert.equal(process.env.STRATA_OFFLINE_ORDERS_DISABLED,"true");
  assert.match(process.env.V13_DISPOSABLE_DATABASE_URL??"",/^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/);
  const publicKey=createPublicKey(key.privateKey);
  const records:LocalReceipt[]=[];
  let calls=0,rejected=0;
  const server=createServer(async(req,res)=>{
    try {
      const index=calls++;
      assert.equal(req.socket.remoteAddress,"127.0.0.1");
      assert.equal(req.method,"POST");assert.equal(req.url,path);
      const h=req.headers,ts=h["kalshi-access-timestamp"],signature=h["kalshi-access-signature"];
      assert.ok(h["kalshi-access-key"]===key.keyId.trim() && typeof ts==="string" &&
        /^\d{13}$/.test(ts) && Math.abs(Date.now()-Number(ts))<5000 && typeof signature==="string");
      assert.ok(verify("sha256",Buffer.from(ts+"POST"+path),{key:publicKey,padding:constants.RSA_PKCS1_PSS_PADDING,
        saltLength:32},Buffer.from(signature,"base64")));
      let bytes="";
      for await(const data of req){bytes+=data;assert.ok(bytes.length<4096);}
      const body:Body=JSON.parse(bytes);
      assert.match(body.client_order_id,/^v13p-[a-f0-9-]{36}$/);
      assert.ok(!records.some(r=>r.body.client_order_id===body.client_order_id));
      assert.equal(body.time_in_force,"immediate_or_cancel");
      assert.equal(body.reduce_only,false);assert.equal(body.subaccount,1);assert.equal(body.exchange_index,2);
      const orderId=randomUUID(),accepted=receive(body,orderId,index);
      records.push({body,orderId,accepted});
      res.writeHead(accepted?201:503,{"Content-Type":"application/json"});
      res.end(JSON.stringify(accepted?{order_id:orderId,client_order_id:body.client_order_id,
        fill_count:"0.00",remaining_count:"0.00",ts_ms:Date.now()}:{}));
    } catch { rejected++;res.writeHead(400);res.end(); }
  });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  const address=server.address();
  assert.ok(address&&typeof address==="object");
  return {records, send(u:URL,init:RequestInit):Promise<Response>{
    assert.equal(u.origin,"https://external-api.kalshi.com");
    assert.equal(u.pathname+u.search,path);assert.equal(init.method,"POST");assert.equal(typeof init.body,"string");
    const headers=Object.fromEntries(new Headers(init.headers).entries());
    return new Promise((resolve,reject)=>{
      const q=request({hostname:"127.0.0.1",port:address.port,method:"POST",path,headers,
        signal:init.signal??undefined,agent:false},res=>{
        let bytes="";
        res.on("data",chunk=>bytes+=chunk);
        res.on("end",()=>resolve(new Response(bytes,{status:res.statusCode,headers:{"Content-Type":"application/json"}})));
      });
      q.on("error",reject);q.end(String(init.body));
    });
  },async close(){
    await new Promise<void>(resolve=>server.close(()=>resolve()));
    assert.equal(rejected,0);assert.equal(records.length,calls);
  }};
}
