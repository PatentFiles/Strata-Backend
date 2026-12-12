# Exact passing venue boundary fixture

This is a fixture only. Test results: reviewed / terminal_zero_recross; native Mac PostgreSQL; valid actual signed-read adapter output from fake venue, persisted digest and full snapshot matched; 10 negative cases rejected, existing recross guard blocked, zero venue orders. This is not a live authorization, proof of a real Kalshi account, nor lease integration. Helper relative target is artifacts/api-server/src/lib/v13-production/terminalZeroVenueBoundary.fixture.ts.

```diff
index 11e1502..9da6d83 100644
--- a/artifacts/api-server/src/lib/strata/heldSupervisorDispatch.postgres.fixture.ts
+++ b/artifacts/api-server/src/lib/strata/heldSupervisorDispatch.postgres.fixture.ts
@@ -26,7 +26,9 @@ import {generateKeyPairSync,createPublicKey,verify,constants,randomUUID} from 'n
 import {pool,type Pool} from '@workspace/db';
 import {installRestrictedProtectiveRuntime,assertRestrictedAuthority,assertRestrictedOutcome,restrictedRuntimeDiagnostics,beginRestrictedRuntimeDiagnostics} from './restrictedProtectiveRuntime.fixture';
 import {V13_CHAMPION_PARAMETER_SET,V13_CHAMPION_PARAMETER_HASH} from '@workspace/v13-strategy';
-import {digest,type Request} from '../v13-production/types';
+import {digest,type Request,type Snapshot} from '../v13-production/types';
+import {inspectFreshCommittedTerminalZero} from '../v13-production/terminalZeroVenueBoundary.fixture';
+import {reconciliationObservation} from '../v13-production/reconciliationObservation';
 import {conservativeExitFeeMicros} from '../v13-production/fractionalExitFee';
 import {maximumExitFeePerContractMicros} from '../microLiveEntryFees';
 import {decodePolicy} from '../v13-production/ledger';
@@ -784,10 +786,13 @@ export async function runEconomicDischargeFullCycle(priceRetry=false,replay?: "s
  const originalHeldCapture=DirectEntrySource.prototype.captureHeld, originalSnapshot=AccountScopedExchange.prototype.snapshot;
  const prepareEconomicClock=new AsyncLocalStorage<{observedAtMs?:number}>();
  const preparedEconomic=new Map<string,number>();
- if(incident)AccountScopedExchange.prototype.snapshot=async function(...args){
+ const signedWorkerSnapshots=new Map<string,Snapshot>();
+ const inspectTerminalZero=bufferReplay==='terminal_zero_recross';
+ if(incident||inspectTerminalZero)AccountScopedExchange.prototype.snapshot=async function(...args){
   const result=await originalSnapshot.apply(this,args);
   const scope=prepareEconomicClock.getStore();
   if(scope)scope.observedAtMs=result.observedAtMs;
+  if(inspectTerminalZero){signedWorkerSnapshots.set(digest(result),structuredClone(result));if(signedWorkerSnapshots.size>16)signedWorkerSnapshots.delete(signedWorkerSnapshots.keys().next().value!);}
   return result;
  };
  const scopedHeldCapture=new AsyncLocalStorage<boolean>();
@@ -1012,7 +1017,7 @@ export async function runEconomicDischargeFullCycle(priceRetry=false,replay?: "s
   return c;
  }) as typeof db.connect;
  const zeroRecross=bufferReplay==='terminal_zero_recross', priceBufferReplay=Boolean(bufferReplay);
- let signedZeroHistoryReads=0, recrossOffer=false;
+ let signedZeroHistoryReads=0, recrossOffer=false; const signedPostIocReadKinds=new Set<string>();
  let bufferMockTransportAt=0;
  const at=Date.now();let btc=priceBufferReplay?99990:(quoteSwing||noIncident)?100010:profiled&&!second?100010:99990,cash=0,qty=0,reads=0;
  let priceRefusal=priceRetry,entryBookReads=0;
@@ -1217,14 +1222,15 @@ export async function runEconomicDischargeFullCycle(priceRetry=false,replay?: "s
    const o=held.snapshot.orders[0]!,f=held.snapshot.fills[0]!;
    if(incident&&interruptOutcome&&path==='/trade-api/v2/portfolio/balance'){interruptOutcome=false;interruptedReads++;return respond({},503);}
    if(refuseExitHistory&&submitted.length===2&&path==='/trade-api/v2/portfolio/balance'){blockedExitReads++;return respond({},503);}
-   if(path==='/trade-api/v2/portfolio/balance')return respond({balance_dollars:(cash/1000000).toFixed(6),subaccount:1,exchange_index:2});
    if(path.includes('/historical/'))return respond({orders:[],fills:[],cursor:''});
-   if(zeroRecross&&orders.length&&method==='GET'&&path==='/trade-api/v2/portfolio/orders'){
+   if(zeroRecross&&orders.length&&method==='GET'&&/^\/trade-api\/v2\/portfolio\/(balance|orders|fills|positions)$/.test(path)){
     const h=new Headers(init?.headers), ts=h.get('KALSHI-ACCESS-TIMESTAMP');
     assert.equal(h.get('KALSHI-ACCESS-KEY'),material.keyId);
     assert(verify('sha256',Buffer.from(ts+'GET'+path),{key:createPublicKey(material.privateKey),padding:constants.RSA_PKCS1_PSS_PADDING,saltLength:32},Buffer.from(h.get('KALSHI-ACCESS-SIGNATURE')!,'base64')));
-    signedZeroHistoryReads++;
+    signedPostIocReadKinds.add(path.split('/').at(-1)!);
+    if(path.endsWith('/orders'))signedZeroHistoryReads++;
    }
+   if(path==='/trade-api/v2/portfolio/balance')return respond({balance_dollars:(cash/1000000).toFixed(6),subaccount:1,exchange_index:2});
    if(path==='/trade-api/v2/portfolio/orders')return respond({orders:[{
     client_order_id:o.request.clientOrderId,ticker:o.request.market,order_id:o.orderId,status:'executed',
     book_side:'ask',yes_price_dollars:'0.49',initial_count_fp:'3.00',fill_count_fp:'3.00',
@@ -1461,6 +1467,42 @@ export async function runEconomicDischargeFullCycle(priceRetry=false,replay?: "s
     const first=await state();
     assert.equal(first.length,1);assert.equal(first[0].terminal,true);assert.equal(Number(first[0].filled_hundredths),0);
     assert.ok(first[0].exchange_order_id);assert.equal(Number(first[0].reserved_micros),0);assert.equal(first[0].blocked_reason,null);
+    await until(async()=>signedPostIocReadKinds.size===4,async()=>({postIocSignedKinds:[...signedPostIocReadKinds],worker:await describe()}),8500);
+    const evidenceRow=(await setup.query(`SELECT to_jsonb(a) account,to_jsonb(i) intent,
+     (SELECT to_jsonb(o) FROM public.v13_production_observation o WHERE o.account_id=a.id AND o.kind='RECONCILIATION'
+       AND o.payload->>'fullSnapshotDigest'=a.evidence_digest ORDER BY o.observed_at DESC LIMIT 1) observation,
+     (SELECT count(*)::int FROM public.v13_production_intent j WHERE j.account_id=a.id
+       AND NOT j.terminal AND NOT (j.kind='EXIT' AND private.strata_has_economic_exit_discharge(j.account_id,j.client_order_id))) unresolved,
+     (SELECT count(*)::int FROM public.v13_production_position p WHERE p.account_id=a.id AND p.quantity_hundredths<>0) positions
+     FROM public.v13_production_account a JOIN public.v13_production_intent i ON i.account_id=a.id
+     WHERE a.id=$1 AND i.id=$2`,[account,first[0].id])).rows[0];
+    const snap=signedWorkerSnapshots.get(evidenceRow.account.evidence_digest);
+    assert.ok(snap,'signed worker snapshot must match current committed digest; no synthetic success projection');
+    const proof={accountId:account,ownerId:owner,intentId:first[0].id,account:evidenceRow.account,intent:evidenceRow.intent,
+     observation:evidenceRow.observation,snapshot:snap,nowMs:Date.now(),localNonterminalCount:evidenceRow.unresolved,localPositionCount:evidenceRow.positions};
+    assert.deepEqual([...signedPostIocReadKinds].sort(),['balance','fills','orders','positions']);
+    const verified=inspectFreshCommittedTerminalZero(proof);
+    assert.ok(verified.ok,JSON.stringify(verified));
+    const bound=(snapshot:Snapshot)=>{
+     const summary=reconciliationObservation(snapshot);
+     return {...proof,snapshot,account:{...proof.account,evidence_digest:summary.fullSnapshotDigest},
+      observation:{...proof.observation,payload:summary,digest:digest(summary)}};
+    };
+    const negatives=[
+      ['wrong owner',{...proof,ownerId:'foreign'}],
+      ['wrong venue ID',{...proof,intent:{...proof.intent,exchange_order_id:'wrong-id'}}],
+      ['wrong account fingerprint',bound({...snap,identity:{...snap.identity,keyFingerprint:'wrong'}})],
+      ['stale',{...proof,nowMs:snap.observedAtMs+5001}],
+      ['UNKNOWN',{...proof,intent:{...proof.intent,state:'UNKNOWN',terminal:false}}],
+      ['missing signed flat',bound({...snap,authenticated:false})],
+      ['missing durable observation',{...proof,observation:{}}],
+      ['current unresolved',{...proof,localNonterminalCount:1}],
+      ['live exposure',bound({...snap,positions:[{market:successor,side:'YES',quantityHundredths:'1'}]})],
+      ['partial fill',bound({...snap,orders:snap.orders.map(o=>o.orderId===first[0].exchange_order_id?{...o,filledHundredths:'1'}:o)})]
+    ] as const;
+    for(const [name,input] of negatives)assert.equal(inspectFreshCommittedTerminalZero(input).ok,false,name);
+    assert.equal(verified.executionAuthority,'NONE');
+    console.log('STRATA_CURRENT_TERMINAL_ZERO_BOUNDARY_PASS',JSON.stringify({authenticWorkerSnapshot:true,nativeCommit:true,negativeCases:negatives.length,authority:'NONE',orders:0}));
     recrossOffer=true;btc=99990;
     const priorReads=reads;
     await until(async()=>reads>=priorReads+2,describe);btc=100010;

```
