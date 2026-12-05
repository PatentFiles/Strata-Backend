import assert from "node:assert/strict";
import test from "node:test";
import {ProductionWorker} from "./worker";
import {liveEmergencyPolicyBlockReason} from "./liveEmergencyPolicy";

import {createProductionPersonalSession} from "../strata/personalExecutionSupervisor";

test("shipping personal start refuses before signer lookup, signed reads or scheduling", async () => {
  const touched: string[] = [];
  const unexpected = (stage: string): never => { touched.push(stage); throw Error(stage); };
  const session = createProductionPersonalSession({query:async()=>unexpected("database")}, {
    kalshiGet:async()=>unexpected("signed read"), verifyFee:async()=>unexpected("fee lookup"),
  });
  const refused = {ok:false, reason:"brti_live_emergency_policy_unset", workerStarted:false};
  assert.deepEqual(await session.start({userId:"fixture-owner",accountId:"fixture-account",action:"START"}), refused);
  assert.deepEqual(await session.startTransferredHeld({} as Parameters<typeof session.startTransferredHeld>[0]), refused);
  assert.equal(session.isScheduled("fixture-owner","fixture-account"), false);
  assert.deepEqual(touched, []);
});

const unset = /brti_live_emergency_policy_unset/;
test("orders-off modes do not grant live admission", () => {
  assert.equal(liveEmergencyPolicyBlockReason(false), null);
  assert.match(liveEmergencyPolicyBlockReason(true)!, unset);
});

for (const feeMode of ["reviewed", "durable"]) {
  for (const independentSourceBound of [true, false]) {
    test(`${feeMode}, independent=${independentSourceBound}: normal and held start refuse while read-only recovery remains available`, async () => {
      const calls: string[]=[];
      const worker=new ProductionWorker({
        independentSourceBound,
        exchange: {mode:"LIVE", feeMode},
        ledger: {
          accountId:"test-account",
          readAccount:async()=>{calls.push("account");},
          pool:{query:async()=>{assert.fail("no decision query");}},
        },
        reconcile:async()=>{calls.push("reconcile");},
      } as unknown as ConstructorParameters<typeof ProductionWorker>[0], 100_000,
      () => {}, () => true, async()=>{calls.push("recover");},
      async()=>{assert.fail("must not dispatch");}, null, false);
      const noCustody=async()=>{assert.fail("must not acquire held custody");};
      try {
        await assert.rejects(worker.start(),unset);
        await assert.rejects(worker.startHeldOnly({
          accountId:"test-account",positionId:"held",market:"KXBTC15M-TEST",
          side:"YES",initialQuantityHundredths:"100", admitScheduling:noCustody,
          beginWork:noCustody,assertCurrentLease:noCustody,reconcileFlatAndRetire:noCustody,
        }),unset);
        assert.deepEqual(calls,[]);
        await assert.rejects(worker.tick(),unset);
        assert.deepEqual(calls,["recover","reconcile"]);
        await worker.startRecovery();
        await worker.tick();
        assert.deepEqual(calls,["recover","reconcile","account","recover","reconcile","recover","reconcile"]);
      } finally {
        worker.stop();
      }
    });
  }
}

import {classifyDirectHeldAction,DirectEntrySource} from "./directEntrySource";
import {evaluateV13Strategy,type V13Input} from "@workspace/v13-strategy";

test("ordinary YES and NO recross and momentum exits classify as HOLD for live sources",()=>{
 for(const up of [true,false]){
  for(const recross of [true,false]){
   const input:V13Input={marketTicker:"KXBTC15M-TEST",btcPrice:100000+(up===recross?-50:50),
    target:100000,previousBuffer:null,velocity:recross?null:(up?-300:300),upOffer:.5,downOffer:.5,
    freshness:"current",position:{status:"open",direction:up?"up":"down"}};
   assert.equal(evaluateV13Strategy(input).positionExitReason,recross?"Wrong-side recross":"Momentum invalidated");
   assert.equal(classifyDirectHeldAction("LIVE_OBSERVATION",undefined,input),"HOLD");
  }
 }
});

test("ordinary and transferred sources refuse production held receipt creation, prior IDs and final verification",async t=>{
 const sha="a".repeat(40),positionId="10000000-0000-4000-8000-000000000001";
 const previous=process.env.RAILWAY_GIT_COMMIT_SHA;process.env.RAILWAY_GIT_COMMIT_SHA=sha;
 t.after(()=>{if(previous)process.env.RAILWAY_GIT_COMMIT_SHA=previous;else delete process.env.RAILWAY_GIT_COMMIT_SHA;});
 const scope={accountId:"fixture",ownerId:positionId,worker:{holderId:"fixture",fencingToken:"1",releaseSha:sha,credentialFingerprint:"a".repeat(64)}};
 const db={query:()=>assert.fail("shipping refusal must precede any database or intent access")};
 const id="20000000-0000-4000-8000-000000000002";
 for(const source of [DirectEntrySource.marketObservation(scope),DirectEntrySource.heldMarketObservation(scope,{
  positionId,credentialId:"fixture",financialAccountId:"fixture",providerConnectionId:"fixture",vaultSecretId:"fixture",
  feeDigest:"a".repeat(64),policyHash:"b".repeat(64),assertRelease:()=>{}})]){
  assert.equal(await source.captureHeld(db,positionId),null);
  assert.equal(await source.readHeldExact(db,id,positionId,Date.now()),null);
  assert.equal(await source.verifyHeldForFinalFence(db,id,positionId,Date.now(),{}),false);
 }
});
