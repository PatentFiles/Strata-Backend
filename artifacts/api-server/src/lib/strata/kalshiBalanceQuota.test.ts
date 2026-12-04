import assert from "node:assert/strict";
import test from "node:test";
import { createHash,generateKeyPairSync } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { KalshiApiError } from "../kalshiAccountClient";
import { historyLaneCredentialKey,inBoundedHistoryReadLane } from "./boundedHistoryReadLane";
import { getOwnedProductionKalshiJson,readOwnedKalshiFeeds } from "./personalExchangeRead";
import { BALANCE_IDENTITY_RESERVATION_SQL,reserveKalshiBalanceReadSlot, safeBalanceFailureReason } from "./kalshiBalanceQuota";

test("balance calls from separate keys cannot avoid the shared request bucket",async()=>{
  const digests:string[]=[];
  const fake=async (_sql:string,params:unknown[])=>{
    digests.push(String(params[0]));
    return {rows:[{wait_ms:0}]};
  };
  await reserveKalshiBalanceReadSlot("different-key-A",undefined,fake as never);
  await reserveKalshiBalanceReadSlot("different-key-B",undefined,fake as never);
  assert.equal(digests.length,2);
  assert.equal(digests[0],digests[1]);
  assert.match(digests[0]!,/^[0-9a-f]{64}$/);
});

test("HTTP 429 and 403 remain distinguishable from malformed balance evidence",()=>{
  assert.equal(safeBalanceFailureReason(new KalshiApiError("HTTP_ERROR",429)),"shard_cash_http_429");
  assert.equal(safeBalanceFailureReason(new KalshiApiError("HTTP_ERROR",403)),"shard_cash_http_403");
  assert.equal(safeBalanceFailureReason(new Error("other")),"shard_cash_read_unavailable");
});

test("full or broken quota denies further calls without sending exchange request",async()=>{
  await assert.rejects(reserveKalshiBalanceReadSlot("key",undefined,
    (async()=>({rows:[{wait_ms:20_000}]})) as never),/kalshi_balance_quota_busy/);
  await assert.rejects(reserveKalshiBalanceReadSlot("key",undefined,
    (async()=>{throw new Error("database unavailable");}) as never),/database unavailable/);
});

test("identity-discovery path uses one bounded fused statement; explicit and missing fingerprints retain one original statement",async()=>{
 for(const [owner,fingerprint,fused] of [[undefined,"a".repeat(64),true],["11111111-1111-4111-8111-111111111111","a".repeat(64),false],[undefined,null,false],[undefined,"malformed",false]] as const){
  let calls=0;
  await reserveKalshiBalanceReadSlot("key",owner,(async(sql:string,args:unknown[])=>{
   calls++;assert.equal(sql.includes("WITH identities AS MATERIALIZED"),fused);
   if(fused){assert.deepEqual(args,[fingerprint]);assert.match(sql,/SELECT DISTINCT owner_user_id::text AS owner/);assert.match(sql,/LIMIT 2/);assert.match(sql,/member:unmapped-conservative/);}
   return {rows:[{wait_ms:0}]};
  }) as never,fingerprint);
  assert.equal(calls,1);
 }
});

test("pre-abort skips quota; abort during an in-flight debit leaves exactly one debit",async()=>{
  const before=new AbortController(), stop=new Error("synthetic_stop"); before.abort(stop);
  let calls=0;
  const query=(async()=>{calls++; return {rows:[{wait_ms:600}]};}) as never;
  await assert.rejects(reserveKalshiBalanceReadSlot("key",undefined,query,undefined,before.signal),e=>e===stop);
  assert.equal(calls,0);
  const during=new AbortController(); let committed!:()=>void;
  const debit=(async()=>{calls++;await new Promise<void>(done=>{committed=done;});return {rows:[{wait_ms:600}]};}) as never;
  const pending=reserveKalshiBalanceReadSlot("key",undefined,debit,undefined,during.signal);
  const reject=assert.rejects(pending,e=>e===stop); during.abort(stop);committed();await reject;
  assert.equal(calls,1,"in-flight debit is not retried or refunded");
});

test("canceled explicit and identity balance lanes join promptly without refund",async()=>{
  for(const [owner,fp] of [["11111111-1111-4111-8111-111111111111",undefined],[undefined,"a".repeat(64)]] as const){
    const ctl=new AbortController(), stop=new DOMException("synthetic interruption","AbortError");
    const calls:{fused:boolean;args:unknown[]}[]=[];
    const query=(async(sql:string,args:unknown[])=>{calls.push({fused:sql===BALANCE_IDENTITY_RESERVATION_SQL,args});return {rows:[{wait_ms:600}]};}) as never;
    const started=performance.now();let fetched=0;
    const signed=reserveKalshiBalanceReadSlot("key",owner,query,fp,ctl.signal).then(()=>{fetched++;});
    const settled=Promise.allSettled([signed,Promise.resolve("independent-read-done")]);setImmediate(()=>ctl.abort(stop));
    const [balance,peer]=await settled;
    assert.deepEqual(balance,{status:"rejected",reason:stop});
    assert.deepEqual(peer,{status:"fulfilled",value:"independent-read-done"});
    assert.ok(performance.now()-started<500,"joined lanes should not wait for the 615ms timer");
    assert.equal(fetched,0);assert.equal(calls.length,1);assert.equal(calls[0]!.fused,!!fp);
  }
});

test("still waits normal slot spacing and retains saturation rejection",async()=>{
  const t=performance.now(), normal=new AbortController();
  const query=(async()=>({rows:[{wait_ms:25}]})) as never;
  await reserveKalshiBalanceReadSlot("key",undefined,query,undefined,normal.signal);
  assert.ok(performance.now()-t>=35);
  await assert.rejects(reserveKalshiBalanceReadSlot("key",undefined,(async()=>({rows:[]})) as never,undefined,normal.signal),/kalshi_balance_quota_busy/);
});

// This test deliberately seeds the fused global fallback quota bucket. Do
// not use the full suite's shared fixture; require its own freshly made DB.
const nativeUrl=process.env.V13_BALANCE_QUOTA_NATIVE_FIXTURE_URL;
test("actual bounded signed reader releases its lane after native quota debit without refund or HTTP",
  {skip:!nativeUrl},async()=>{
  const url=new URL(nativeUrl!);
  assert.ok(["127.0.0.1","[::1]"].includes(url.hostname)&&
    /^\/v13_disposable_\d+$/.test(url.pathname)&&process.env.DATABASE_URL===nativeUrl&&
    process.env.V13_DISPOSABLE_DATABASE_URL===nativeUrl,"isolated fixture database required");
  const {pool}=await import("@workspace/db");
  await pool.query("CREATE SCHEMA IF NOT EXISTS private");
  await pool.query("CREATE TABLE IF NOT EXISTS private.strata_kalshi_balance_read_slots (budget_key text PRIMARY KEY,next_slot_at timestamptz NOT NULL)");
  await pool.query("CREATE TABLE IF NOT EXISTS private.kalshi_connection_credentials (owner_user_id uuid NOT NULL,key_fingerprint text NOT NULL,revoked_at timestamptz,verified_at timestamptz,verification_reason text)");
  const key=generateKeyPairSync("rsa",{modulusLength:2048});
  const privateKey=key.privateKey.export({format:"pem",type:"pkcs8"}).toString();
  const oldFetch=globalThis.fetch,oldEnv=process.env.NODE_ENV;
  let sent=0;
  const transport:typeof fetch=async()=>{sent++;throw new Error("unexpected mock HTTP");};
  globalThis.fetch=transport;
  process.env.NODE_ENV="production";
  try{
    for(const owner of ["11111111-1111-4111-8111-111111111111",undefined]){
      const digest=createHash("sha256").update(`strata:kalshi:balance:${owner?`member:${owner}`:"member:unmapped-conservative"}:v1`).digest("hex");
      const seeded=await pool.query("INSERT INTO private.strata_kalshi_balance_read_slots (budget_key,next_slot_at) VALUES ($1,clock_timestamp()+interval '8 seconds') RETURNING next_slot_at",[digest]);
      const original=(seeded.rows[0]!.next_slot_at as Date).getTime();
      const controller=new AbortController(), reason=new DOMException("synthetic signed peer stop","AbortError");
      const creds={keyId:owner?"fixture-explicit":"fixture-fused",privateKey};
      const held=new AbortController();
      let releaseHeld!:()=>void,heldStarted!:()=>void;
      const running=new Promise<void>(resolve=>{heldStarted=resolve;});
      const blocker=inBoundedHistoryReadLane(historyLaneCredentialKey("fixture-unrelated"),held.signal,
        async()=>{heldStarted();await new Promise<void>(resolve=>{releaseHeld=resolve;});});
      await running;
      const get:typeof getOwnedProductionKalshiJson=(material,path,query,fetchImpl,_host,_owner,signal)=>
        getOwnedProductionKalshiJson(material,path,query,fetchImpl,undefined,owner,signal);
      const outcome=readOwnedKalshiFeeds(creds,Date.now(),get,{mode:"bounded_history_reads_v1",signal:controller.signal});
      const readDebit=async()=>(await pool.query("SELECT next_slot_at FROM private.strata_kalshi_balance_read_slots WHERE budget_key=$1",[digest])).rows[0]!.next_slot_at.getTime() as number;
      let sentinel:Promise<string>|undefined;
      try{
        const end=performance.now()+2_000;
        let debit=await readDebit();
        while(debit===original&&performance.now()<end){await delay(10);debit=await readDebit();}
        assert.equal(debit,original+1200,"durable debit committed once before abort");
        let sentinelStarted=false;
        sentinel=inBoundedHistoryReadLane(historyLaneCredentialKey(creds.keyId),new AbortController().signal,
          async()=>{sentinelStarted=true;return "same_credential_lane_available";});
        await delay(20);
        assert.equal(sentinelStarted,false,"a queued read cannot start while both real lanes are occupied");
        const started=performance.now();
        controller.abort(reason);
        const timedOut=Symbol("late_signed_read");
        const result=await Promise.race([Promise.all([outcome,sentinel]),delay(1000,timedOut,{ref:false})]);
        assert.deepEqual(result,[{ok:false,reason:"kalshi_read_canceled"},"same_credential_lane_available"],
          "both the GET and actual lane must settle before the booked quota wait elapses");
        assert.ok(performance.now()-started<1000);
        assert.equal(await readDebit(),debit,"aborted read must not credit quota back");
        assert.equal(sent,0,"no HTTP after aborted quota wait");
      }finally{
        controller.abort(reason);
        releaseHeld();
        await Promise.allSettled([outcome,blocker,...(sentinel?[sentinel]:[])]);
      }
    }
  }finally{
    globalThis.fetch=oldFetch;
    if(oldEnv===undefined)delete process.env.NODE_ENV;else process.env.NODE_ENV=oldEnv;
    await pool.end();
  }
});
