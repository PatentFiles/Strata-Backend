import assert from "node:assert/strict";
// Orders-disabled reference admission assessment; emits no order, permit or DB write.
// A caller must supply projections from separately verified policy/venue/ledger readers.
// This function cannot authenticate those projections or reserve a successor atomically.
export function assessTerminalZeroSuccessor(input) {
 const {scope, approval, prior, flat, crossing, nowMs, successorCount} = input;
 const fail=(reason)=>({outcome:"BLOCKED",reason});
 const clock=(n)=>Number.isSafeInteger(n)&&n>=0;
 const same=(o)=>o?.accountId===scope.accountId&&o?.market===scope.market&&o?.epoch===scope.epoch;
 const nonempty=(s)=>typeof s==='string'&&s.trim().length>0;
 if(!clock(nowMs)||![scope.accountId,scope.market,scope.epoch,scope.policyHash,scope.releaseSha].every(nonempty))
  return fail("invalid_scope");
 if(approval?.verified!==true||approval.revoked!==false||approval.mode!=="TERMINAL_ZERO_SUCCESSOR_V1"||
    approval.accountId!==scope.accountId||approval.policyHash!==scope.policyHash||approval.releaseSha!==scope.releaseSha||
    !clock(approval.issuedAtMs)||!clock(approval.expiresAtMs)||approval.issuedAtMs>nowMs||approval.expiresAtMs<=nowMs)
  return fail("separate_policy_not_verified");
 if(successorCount!==0) return fail("successor_unavailable");
 if(!same(prior)||prior.venueHistoryVerified!==true||prior.durablyReconciled!==true||
    prior.sourceGeneration!==1||prior.state!=="TERMINAL"||prior.terminalReason!=="IOC_CANCELED"||prior.unknown!==false||
    prior.filledHundredths!==0||prior.remainingHundredths!==0||!clock(prior.provenAtMs)||
    prior.provenAtMs>nowMs||![prior.exchangeOrderId,prior.clientOrderId,prior.crossingId,prior.receiptId].every(nonempty))
  return fail("original_not_proven_terminal_zero");
 if(!same(flat)||flat.verified!==true||flat.unresolvedRequests!==0||flat.openOrders!==0||
    flat.positionHundredths!==0||flat.reservedMicros!==0||!clock(flat.observedAtMs)||
    flat.observedAtMs<prior.provenAtMs||flat.observedAtMs>nowMs||nowMs-flat.observedAtMs>5000)
  return fail("fresh_flat_reconciliation_missing");
 if(!same(crossing)||crossing.qualified!==true||crossing.freshCross!==true||
    !nonempty(crossing.observationId)||crossing.observationId===prior.crossingId||
    crossing.previousDirection===crossing.direction||!["UP","DOWN"].includes(crossing.previousDirection)||
    !["UP","DOWN"].includes(crossing.direction)||!clock(crossing.previousAtMs)||
    !clock(crossing.observedAtMs)||!clock(crossing.oldestInputAtMs)||!clock(crossing.closeAtMs)||
    crossing.previousAtMs<=prior.provenAtMs||crossing.previousAtMs>=crossing.observedAtMs||
    crossing.oldestInputAtMs<=prior.provenAtMs||crossing.oldestInputAtMs>crossing.observedAtMs||
    nowMs<crossing.observedAtMs||nowMs>=crossing.closeAtMs||nowMs-crossing.oldestInputAtMs>5000)
  return fail("post_terminal_distinct_fresh_crossing_missing");
 return {outcome:"WOULD_EVALUATE_ORDERS_DISABLED",reason:"verified_projection_would_qualify"};
}
const scope={accountId:"synthetic-account",market:"SYNTHETIC-TICKER",epoch:"loopback-boot-1",policyHash:"test-policy",releaseSha:"test-sha"};
const base={scope,nowMs:7200,successorCount:0,
 approval:{...scope,verified:true,revoked:false,mode:"TERMINAL_ZERO_SUCCESSOR_V1",issuedAtMs:100,expiresAtMs:21000},
 prior:{...scope,sourceGeneration:1,venueHistoryVerified:true,durablyReconciled:true,state:"TERMINAL",terminalReason:"IOC_CANCELED",unknown:false,filledHundredths:0,remainingHundredths:0,provenAtMs:3000,exchangeOrderId:"test-venue",clientOrderId:"test-client",crossingId:"test-original",receiptId:"test-receipt"},
 flat:{...scope,verified:true,unresolvedRequests:0,openOrders:0,positionHundredths:0,reservedMicros:0,observedAtMs:6100},
 crossing:{...scope,qualified:true,freshCross:true,observationId:"test-distinct",previousDirection:"DOWN",direction:"UP",previousAtMs:6400,observedAtMs:7100,oldestInputAtMs:6400,closeAtMs:30000}};
const cases=[
 ["approved distinct verified terminal zero",{},true],
 ["missing separate approval",{approval:null}],
 ["not verified",{approval:{verified:false}}],
 ["nonliteral approval",{approval:{verified:"true"}}],
 ["pre-intent successor already consumed",{prior:{sourceGeneration:2}}],
 ["source generation missing",{prior:{sourceGeneration:undefined}}],
 ["revoked",{approval:{revoked:true}}],
 ["expired",{approval:{expiresAtMs:7200}}],
 ["different policy",{approval:{policyHash:"other"}}],
 ["different release",{approval:{releaseSha:"other"}}],
 ["successor already consumed",{successorCount:1}],
 ["invalid successor count",{successorCount:-1}],
 ["missing venue evidence",{prior:{venueHistoryVerified:false}}],
 ["not durably reconciled",{prior:{durablyReconciled:false}}],
 ["UNKNOWN",{prior:{unknown:true}}],
 ["partial fill",{prior:{filledHundredths:1}}],
 ["still outstanding",{prior:{remainingHundredths:1}}],
 ["wrong terminal cause",{prior:{terminalReason:"REJECTED"}}],
 ["missing receipt",{prior:{receiptId:""}}],
 ["other market",{prior:{market:"OTHER"}}],
 ["old reconciliation",{flat:{observedAtMs:2800}}],
 ["reserve present",{flat:{reservedMicros:1}}],
 ["outstanding requests",{flat:{unresolvedRequests:1}}],
 ["open orders",{flat:{openOrders:1}}],
 ["held position",{flat:{positionHundredths:1}}],
 ["same evaluation",{crossing:{observationId:"test-original"}}],
 ["same direction",{crossing:{previousDirection:"UP"}}],
 ["crossing prior segment predates proof",{crossing:{previousAtMs:2900}}],
 ["oldest input predates proof",{crossing:{oldestInputAtMs:2900}}],
 ["not qualified",{crossing:{qualified:false}}],
 ["older than five seconds",{nowMs:11401,flat:{observedAtMs:11200}}],
 ["market closed",{crossing:{closeAtMs:7200}}],
 ["another boot",{crossing:{epoch:"loopback-boot-2"}}],
 ["future observation",{crossing:{observedAtMs:7300}}]
];
let passed=0;
for(const [name,d,shouldPass=false] of cases) {
 const input={...base,...d};
 for(const k of ["approval","prior","flat","crossing"]) if(d[k])input[k]={...base[k],...d[k]};
 assert.equal(assessTerminalZeroSuccessor(input).outcome==="WOULD_EVALUATE_ORDERS_DISABLED",shouldPass,name);
 passed++;
}
console.log(JSON.stringify({passed,cases:cases.length,orders:0,network:false,productionIntegration:false}));
