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
