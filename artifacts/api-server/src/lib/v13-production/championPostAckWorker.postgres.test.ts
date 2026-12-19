import assert from "node:assert/strict";
import test, { after } from "node:test";
import { pool } from "@workspace/db";
import { randomUUID } from "node:crypto";
import { V13_CHAMPION_PARAMETER_HASH, V13_CHAMPION_PARAMETER_SET, V13_ENTRY_POLICY_VERSION } from "@workspace/v13-strategy";
import { computeV13LiveMoneyPolicyHash, type V13ApprovedLiveMoneyPolicy } from "../v13LiveMoneyRisk";
import { ProductionLedger } from "./ledger";
import { ProductionExecutor } from "./executor";
import { ProductionWorker } from "./worker";
import { digest, type Exchange, type Fill, type Identity, type MarketEvidence, type Request, type Snapshot } from "./types";
import { requestQuantityHundredths } from "./requestQuantity";
import { emptySnapshot, type OwnedKalshiRead } from "../strata/personalExchangeRead";
import { historyMappingDiagnostic } from "../strata/personalHistoryMappingDiagnostic";
import { retryChampionAcknowledgedSnapshot } from "../strata/championAcknowledgedSnapshotRetry";
const url = process.env.V13_DISPOSABLE_DATABASE_URL;
assert.ok(url && /^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/.test(url) && process.env.DATABASE_URL===url, "explicit disposable cluster required");
after(() => pool.end());
function policy(): V13ApprovedLiveMoneyPolicy {
  const p: V13ApprovedLiveMoneyPolicy = {
    id: "production-test", version: 1, supersedesPolicyId: null, state: "APPROVED",
    strategyVersion: "V1.3", strategyParameterSetId: V13_CHAMPION_PARAMETER_SET.id,
    strategyParameterHash: V13_CHAMPION_PARAMETER_HASH, championSelectionReviewId: "test-review",
    championSelectionEvidenceHash: "a".repeat(64), championSelectedBy: "simulated-owner",
    championSelectedAt: new Date(0), capitalLimitCents: 10_000, maxEntryStakeCents: 1323,
    maxEntryAllInCents: 1500, maxOpenPositions: 1, maxDailyLossCents: 4500, maxTotalLossCents: 2000,
    maxQuoteAgeMs: 15_000, maxFeeEvidenceAgeMs: 15_000,
    feePolicyVersion: "test-fees", feeSourceUrl: "https://invalid.test/fees", feeFormulaVersion: "test-v1",
    requireFullDepth: true, entryTimeInForce: "IOC", entryLimitSource: "SIGNAL_REFERENCE_OFFER",
    policyHash: null, createdBy: "simulated-owner", approvedBy: "simulated-owner", approvedAt: new Date(1),
  };
  p.policyHash = computeV13LiveMoneyPolicyHash(p);
  return p;
}
class SimulatedExchange implements Exchange {
  mode: "SIMULATION"|"LIVE" = "SIMULATION";
  posts: Request[] = []; cancels: string[] = [];
  throwPost = false; throwCancel = false; afterFinalBeforePost:(()=>Promise<void>)|null=null; beforePost: (() => Promise<void>) | null = null;
  now = Date.now();
  book: MarketEvidence = {
    observedAtMs: this.now, bestAskDollars: "0.4900", asks: [{ priceDollars: "0.4900", availableContracts: "27" }],
    bestBidDollars: "0.4500", bids: [{ priceDollars: "0.4500", availableContracts: "27" }],
    fee: { policyVersion: "test-fees", sourceUrl: "https://invalid.test/fees", formulaVersion: "test-v1",
      fingerprint: "test-fingerprint-0000001", verifiedAtMs: this.now, contracts: 27, limitPrice: 0.49,
      reservedEntryFeeCents: 2, reservedExitFeeCents: 3 },
  };
  evidence: Snapshot = {
    identity: { subaccount: 1, exchangeIndex: 2, keyFingerprint: "b".repeat(64) },
    observedAtMs: this.now, authenticated: true, complete: true, historyFromMs: 0,
    cashMicros: "100000000", cashExact: true, orders: [], fills: [], settlements: [], positions: [],
    unexplainedCashActivity: false,
  };
  async market() { return structuredClone(this.book); }
  async snapshot(_identity: Identity) { return structuredClone(this.evidence); }
  async submit(request: Request, finalCheck: () => Promise<void>) {
    if (this.beforePost) await this.beforePost();
    await finalCheck();
    if(this.afterFinalBeforePost)await this.afterFinalBeforePost();
    this.posts.push(structuredClone(request));
    if (this.throwPost) throw new Error("simulated_timeout_after_acceptance");
    return { orderId: `order-${request.clientOrderId}` };
  }
  async cancel(id: string, finalCheck: () => Promise<void>) {
    await finalCheck(); this.cancels.push(id);
    if (this.throwCancel) throw new Error("simulated_cancel_timeout");
  }
  fill(request: Request, quantity = "200", terminal = true, fee = "10000") {
    const orderId = `order-${request.clientOrderId}`;
    const gross = String(BigInt(quantity) * BigInt(request.limitMicros) / 100n);
    const fill: Fill = { id: randomUUID(), orderId, clientOrderId: request.clientOrderId,
      market: request.market, side: request.side, action: request.action, quantityHundredths: quantity,
      priceMicros: request.limitMicros, grossMicros: gross, feeMicros: fee, occurredAtMs: this.now };
    this.evidence.fills.push(fill);
    const old = this.evidence.orders.find(o => o.orderId === orderId);
    const filled = String(BigInt(old?.filledHundredths ?? "0") + BigInt(quantity));
    if (old) { old.filledHundredths = filled; old.terminal = terminal; }
    else this.evidence.orders.push({ orderId, request, filledHundredths: filled, terminal });
    this.evidence.cashMicros = String(BigInt(this.evidence.cashMicros) +
      (request.action === "BUY" ? -(BigInt(gross) + BigInt(fee)) : BigInt(gross) - BigInt(fee)));
    const pos = this.evidence.positions.find(p => p.market === request.market && p.side === request.side);
    const qty = BigInt(pos?.quantityHundredths ?? "0") + (request.action === "BUY" ? BigInt(quantity) : -BigInt(quantity));
    if (pos) pos.quantityHundredths = String(qty);
    else this.evidence.positions.push({ market: request.market, side: request.side, quantityHundredths: String(qty) });
    return fill;
  }
}

async function fixture(fault?: (stage: string) => void) {
  assert.equal((await pool.query("SHOW fsync")).rows[0].fsync, "on");
  assert.equal((await pool.query("SHOW synchronous_commit")).rows[0].synchronous_commit, "on");
  await pool.query("TRUNCATE v13_production_observation,v13_production_event,v13_production_position,v13_production_intent,v13_production_account,forward_test_evaluations,forward_test_windows,v13_live_money_policy,strata_configured_stake CASCADE");
  const p = policy(), keys = Object.keys(p);
  await pool.query(`INSERT INTO v13_live_money_policy(${keys.map(k => k.replace(/[A-Z]/g, c => `_${c.toLowerCase()}`)).join(",")})
    VALUES(${keys.map((_, i) => `$${i + 1}`).join(",")})`, Object.values(p));
  await pool.query(`INSERT INTO v13_production_account(id,policy_id,subaccount,exchange_index,key_fingerprint,
    commissioning_digest,minimum_exit_micros,fee_artifact_digest,cash_precision_verified,commissioned,
    kill_switch,execution_enabled,cash_micros,initial_cash_micros)
    VALUES('test-account',$1,1,2,$2,$3,400000,$3,true,true,false,true,100000000,100000000)`, [p.id, "b".repeat(64), "c".repeat(64)]);
  await pool.query(`INSERT INTO strata_configured_stake(id,configured_stake_cents,revision,updated_at)
    VALUES('production',$1,1,now())`, [p.maxEntryStakeCents]);
  const exchange = new SimulatedExchange();
  const ledger = new ProductionLedger(pool, "test-account");
  const executor = new ProductionExecutor(ledger, exchange, () => exchange.now, fault);
  await executor.reconcile();
  async function source(id = randomUUID(), crossing = "test-cross", market = "TEST-MARKET") {
    await pool.query(`INSERT INTO forward_test_evaluations(id,evaluated_at,market_ticker,btc_price,target,
      signed_buffer,absolute_buffer,velocity,feed_freshness,fresh_cross,crossing_consumed,crossing_key,signal,
      direction,qualifying_trigger,reason,entry_offer,position_was_open,previous_side,up_offer,down_offer,
      btc_provider_age_ms,btc_receive_age_ms,market_age_ms,strategy_parameter_set_id,strategy_parameter_hash)
      VALUES($1,$2,$6,100010,100000,10,10,1,'current',true,true,$3,'SCOUT','UP',true,'test',0.49,false,
        'DOWN',0.49,0.51,0,0,0,$4,$5)`,
    [id, new Date(exchange.now), crossing, V13_CHAMPION_PARAMETER_SET.id, V13_CHAMPION_PARAMETER_HASH, market]);
    return id;
  }
  async function exitFeed() {
    exchange.now++;
    exchange.book.observedAtMs = exchange.now; exchange.evidence.observedAtMs = exchange.now;
    const id = await source(randomUUID(), "owned-exit-cross");
    await pool.query(`UPDATE forward_test_evaluations SET btc_price=99999,signed_buffer=-1,absolute_buffer=1,
      velocity=-1,signal='EXIT',direction='UP',qualifying_trigger=false,fresh_cross=false WHERE id=$1`, [id]);
  }
  return { ledger, executor, exchange, source, exitFeed };
}
test("Champion post-ACK read retry reconciles exactly once in the native worker, without repost", async ()=>{
 const f=await fixture();
 const id=await f.executor.prepareEntry(await f.source());
 await f.executor.dispatch(id);
 const req=f.exchange.posts[0]!, oid='order-'+req.clientOrderId;
 const recorded=await pool.query("SELECT payload,digest FROM v13_production_observation WHERE account_id='test-account' AND kind='POST_ATTEMPT' AND payload->>'id'=$1",[id]);
 assert.equal(recorded.rows.length,1);
 const ackRow=recorded.rows[0];
 assert.equal(ackRow.payload.outcome,'GET_RECONCILIATION_REQUIRED');
 // Simulation records the native ACK digest and client ID but does not attach a live order ID.
 // The fixture binds the deterministic mock order ID; exact real ACK scope is covered separately.
 assert.equal(ackRow.payload.acknowledgedOrderId,undefined);
 assert.equal(ackRow.payload.clientOrderId,req.clientOrderId);
 assert.equal(digest(ackRow.payload),ackRow.digest);
 assert.equal(req.side,'YES');assert.equal(req.limitMicros,490000);assert.equal(String(requestQuantityHundredths(req)),'2700');
 const pair={subaccount_number:1,exchange_index:2}, since=f.exchange.now;
 const fill={...pair,order_id:oid,trade_id:'ack-gap-native-fixture-fill',ticker:req.market,count_fp:'27.00',yes_price_dollars:'0.490000',fee_cost:'0.010000',created_time:new Date(since).toISOString()};
 const venueOrder={...pair,order_id:oid,client_order_id:req.clientOrderId,ticker:req.market,status:"executed",book_side:"bid",yes_price_dollars:"0.490000",initial_count_fp:String(Number(requestQuantityHundredths(req))/100),fill_count_fp:"27.00"};
 const make=(visible:boolean):OwnedKalshiRead=>({ok:true,historicalCoverageComplete:true,observedAtMs:f.exchange.now,cashMicros:'86760000',
  orders:visible?[venueOrder]:[],fills:[fill],positions:[{...pair,ticker:req.market,position_fp:'27.00'}],settlements:[]});
 const initial=make(false);
 const early=emptySnapshot(f.exchange.evidence.identity,initial,[req]);assert.ok(!('identity' in early)&&historyMappingDiagnostic(early)?.stage==='fill_order');
 let reads=0,after=0,gate=0; let recovered:Snapshot|undefined;
 const authorizer=async()=>{const out=await pool.query("SELECT state,request FROM v13_production_intent WHERE id=$1",[id]);
  assert.equal(out.rows.length,1);assert.equal(out.rows[0].state,'UNKNOWN');return {request:out.rows[0].request as Request,orderId:oid};};
 f.exchange.snapshot=async identity=>{
  const retry=await retryChampionAcknowledgedSnapshot({initial,identity,requests:[req],now:()=>f.exchange.now,
   externalSignal:new AbortController().signal,authorize:authorizer,waitUntil:async ms=>{f.exchange.now+=ms;},
   read:async()=>{reads++;f.exchange.now+=380;return make(f.exchange.now-since>=3964);},map:emptySnapshot,
   isFillOrderError:r=>historyMappingDiagnostic(r)?.stage==='fill_order'});
  if(!retry.ok)assert.fail(retry.reason);
  return recovered=retry.snapshot;
 };
 f.executor.afterReconcile=async snapshot=>{
  const seen=await pool.query("SELECT count(*)::int n FROM v13_production_event WHERE kind='FILL' AND intent_id=$1",[id]);assert.equal(seen.rows[0].n,1);
  assert.equal((await pool.query("SELECT state FROM v13_production_intent WHERE id=$1",[id])).rows[0].state,'TERMINAL');
  assert.equal((await f.ledger.readAccount()).cash_micros,snapshot.cashMicros);after++;
  return undefined;
 };
 let next=false;
 const worker=new ProductionWorker(f.executor,2500,()=>{},()=>{gate++;assert.ok(after>=1);return next;});
 await worker.tick();
 assert.equal(reads,3);
 assert.equal(after,1);
 assert.equal((await pool.query("SELECT quantity_hundredths FROM v13_production_position WHERE id=$1",[id])).rows[0].quantity_hundredths,'2700');
 assert.equal((await pool.query("SELECT count(*)::int n FROM v13_production_intent WHERE account_id='test-account'")).rows[0].n,1);
 assert.equal(f.exchange.posts.length,1);
 assert.equal(f.exchange.cancels.length,0);
 assert.equal(gate,1);
 assert.ok(recovered);
 next=true;
 f.exchange.now+=100;
 const settled:Snapshot={...recovered,observedAtMs:f.exchange.now,positions:[],settlements:[{
  id:"ack-gap-settlement-no",market:req.market,side:"YES",result:"NO",quantityHundredths:"2700",
  payoutMicros:"0",feeMicros:"0",occurredAtMs:f.exchange.now,
 }]};
 f.exchange.snapshot=async()=>settled;
 const nextId=await f.source(randomUUID(),"next-cross","NEXT-MARKET");
 let evaluated=0;
 f.executor.prepareEntry=async(candidate)=>{
   assert.equal(candidate,nextId);
   assert.ok(after>=2);
   assert.equal((await pool.query("SELECT count(*)::int n FROM v13_production_event WHERE kind='SETTLEMENT' AND intent_id=$1",[id])).rows[0].n,1);
   evaluated++;
   throw new Error("fixture_stops_before_next_order");
 };
 await worker.tick();
 assert.equal(evaluated,1);
 assert.equal(f.exchange.posts.length,1);
 await f.executor.dispatch(id);
 assert.equal(f.exchange.posts.length,1);
});
