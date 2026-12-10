import test from "node:test";
import assert from "node:assert/strict";
import {inspectOwnerAccountOnboardingReadiness,publicOwnerAccountOnboardingReadiness,OWNER_ONBOARDING_READ_SQL} from "./ownerAccountOnboardingReadiness";
const owner="11111111-1111-4111-8111-111111111111";
const roles=["account_setup_execution","provisioning","restricted_execution","verification"];
const base={
 email_verified:true,account_exists:true,commissioned:true,kill_switch:true,
 blocked_reason:"awaiting_account_commissioning",policy_state:"APPROVED",
 configured_stake_cents:500,active_roles:roles,funding_recorded:true,
};
function read(rows:Record<string,unknown>[]){
 let calls=0;let lastQuery="";
 const db={async query(sql:string,params?:unknown[]){
  calls++;lastQuery=sql;
  assert.deepEqual(params,[owner]);
  return {rows};
 }};
 return {run:()=>inspectOwnerAccountOnboardingReadiness(owner,{db}),
  count:()=>calls,query:()=>lastQuery};
}
test("a commissioned account with provisional hold gets migration guidance, not duplicate commissioning",async()=>{
 const q=read([base]);const r=await q.run();
 assert.equal(r.ok,true);assert.equal(r.phase,"commissioned_provisional_hold");
 assert.equal(r.credentials.allFourRecorded,true);
 assert.equal(r.funding.historicalOrCompletedTransferRecorded,true);
 assert.equal(r.policy.configuredStakeCents,500);
 assert.equal(r.account.killSwitchOn,true);
 assert.equal(r.tradingAuthorized,false);assert.equal(r.ordersSubmitted,false);
 assert.equal(r.signedKalshiEvidenceRefreshed,false);
 assert.ok(r.nextActions.includes("owner_approved_versioned_migration_repairs_provisional_hold_after_signed_flatness"));
 assert.equal(q.count(),1);
 assert.match(q.query(),/WHERE u.id=\$1::uuid/);
});
test("missing funding AND policy remain separate owner setup blockers",async()=>{
 const q=read([{...base,commissioned:false,policy_state:null,configured_stake_cents:null,
  funding_recorded:false}]);const r=await q.run();
 assert.equal(r.phase,"funding_or_policy_incomplete");
 assert.ok(r.nextActions.includes("verify_owned_index2_funding_without_repeating_transfer"));
 assert.ok(r.nextActions.includes("review_and_approve_owner_policy_and_stake"));
 assert.equal(r.account.commissioned,false);
 assert.equal(r.tradingAuthorized,false);
});
test("complete funding and policy with commissioning false directs owner Step 11",async()=>{
 const r=await read([{...base,commissioned:false}]).run();
 assert.equal(r.phase,"commissioning_required");
 assert.ok(r.nextActions.includes("owner_mfa_commission_own_account"));
});
test("non-provisional freeze cannot be misreported as eligible",async()=>{
 const r=await read([{...base,blocked_reason:"production_uncertain_order"}]).run();
 assert.equal(r.phase,"commissioned_other_risk_freeze");
 assert.ok(r.nextActions.includes("engineering_reconcile_non_provisional_financial_freeze"));
});
test("duplicate active role never appears complete; unknown and malformed identities fail closed",async()=>{
 const r=await read([{...base,active_roles:[...roles,"verification"]}]).run();
 assert.equal(r.phase,"credentials_incomplete");
 assert.equal(r.credentials.allFourRecorded,false);
 assert.equal((await read([base,base]).run()).ok,false);
 assert.equal((await read([]).run()).ok,false);
 assert.equal((await inspectOwnerAccountOnboardingReadiness("bad-uuid",{db:{
  async query(){throw Error("should not run");}
 }})).ok,false);
});
test("SQL reads the owner's exact execution pair and credential metadata but no secrets or mutating verbs",()=>{
 assert.match(OWNER_ONBOARDING_READ_SQL,/WHERE u.id=\$1::uuid LIMIT 2/);
 assert.match(OWNER_ONBOARDING_READ_SQL,/subaccount=1 AND a.exchange_index=2/);
 assert.match(OWNER_ONBOARDING_READ_SQL,/c.revoked_at IS NULL/);
 assert.match(OWNER_ONBOARDING_READ_SQL,/c.vault_secret_id IS NOT NULL/);
 assert.doesNotMatch(OWNER_ONBOARDING_READ_SQL,/SELECT\s+(?:\*|c\.vault_secret_id)/i);
 assert.doesNotMatch(OWNER_ONBOARDING_READ_SQL,/\b(?:UPDATE|INSERT|DELETE|CALL)\b/i);
});

test("owner onboarding response retains only allowlisted non-secret role readiness",async()=>{
 const original=await read([base]).run();
 const malicious={...original,credentials:{
  ...original.credentials,privateKey:"MUST_NEVER_APPEAR",apiKey:"MUST_NEVER_APPEAR",
  verifiedRoles:[...original.credentials.verifiedRoles,"untrusted_role"],
 }} as typeof original;
 const safe=publicOwnerAccountOnboardingReadiness(malicious);
 assert.equal(safe.ok,true);
 assert.equal(safe.credentials.allFourRecorded,true);
 assert.deepEqual([...safe.credentials.verifiedRoles].sort(),[...roles].sort());
 assert.equal(safe.account.commissioned,true);
 assert.equal(safe.tradingAuthorized,false);
 assert.equal(safe.ordersSubmitted,false);
 assert.doesNotMatch(JSON.stringify(safe),/MUST_NEVER_APPEAR|untrusted_role|privateKey|apiKey/);
});
test("onboarding response never manufactures missing role approval",async()=>{
 const original=await read([{...base,active_roles:["verification"]}]).run();
 const safe=publicOwnerAccountOnboardingReadiness(original);
 assert.equal(safe.credentials.allFourRecorded,false);
 assert.deepEqual(safe.credentials.verifiedRoles,["verification"]);
 assert.equal(safe.tradingAuthorized,false);
});


test("pre-account onboarding retains verified setup roles without implying commissioning",async()=>{
 const r=await read([{...base,account_exists:false,commissioned:null,kill_switch:null,
  blocked_reason:null,policy_state:null,configured_stake_cents:null,funding_recorded:false,
  active_roles:["provisioning","verification","account_setup_execution"]}]).run();
 assert.equal(r.ok,true);
 assert.equal(r.phase,"account_missing");
 assert.equal(r.account.commissioned,false);
 assert.equal(r.ownedAccountUnique,false);
 assert.equal(r.credentials.allFourRecorded,false);
 assert.deepEqual(r.credentials.verifiedRoles,["provisioning","verification","account_setup_execution"]);
 assert.equal(r.tradingAuthorized,false);
 assert.match(OWNER_ONBOARDING_READ_SQL,/fa\.user_id=u\.id AND fa\.provider='kalshi'/);
 assert.match(OWNER_ONBOARDING_READ_SQL,/a\.id IS NULL OR c\.financial_account_id=a\.kalshi_connection_id/);
 assert.match(OWNER_ONBOARDING_READ_SQL,/WHERE owned\.user_id=u\.id AND owned\.provider='kalshi'\)=1/);
});

// Incident regression: funds deposited after initial commissioning are not P&L.
test('net funding is an explicit public conservation term, never a new opening-basis repair',async()=>{
 const result=publicOwnerAccountOnboardingReadiness(await read([{...base,blocked_reason:null,
  cash_micros:'100107100',initial_cash_micros:'27720000',cash_movement_micros:'-2612900',net_funding_micros:'75000000'}]).run());
 assert.deepEqual(result.openingBasis,{cashMicros:'100107100',initialCashMicros:'27720000',cashMovementMicros:'-2612900',netFundingMicros:'75000000',differenceMicros:'0',repairCandidate:false});
 assert.equal(result.tradingAuthorized,false);assert.equal(result.ordersSubmitted,false);
 assert.equal(result.nextActions.includes('verify_registered_opening_capital_before_release'),false);
 const funded=await read([{...base,cash_micros:'75000000',initial_cash_micros:'0',cash_movement_micros:'0',net_funding_micros:'75000000'}]).run();
 assert.equal(funded.openingBasis?.repairCandidate,false);assert.equal(funded.openingBasis?.differenceMicros,'0');
});
test('onboarding retains signed withdrawals and genuine accounting differences',async()=>{
 for(const [funding,cash,difference] of [['-5000000','20000000','0'],['75000000','99999999','-1']]){
  const r=await read([{...base,cash_micros:cash,initial_cash_micros:'25000000',cash_movement_micros:'0',net_funding_micros:funding}]).run();
  assert.equal(r.openingBasis?.netFundingMicros,funding);assert.equal(r.openingBasis?.differenceMicros,difference);
  assert.equal(r.nextActions.includes('verify_registered_opening_capital_before_release'),difference!=='0');
 }
});
