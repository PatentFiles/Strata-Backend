import test from "node:test";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {resolve} from "node:path";
import {HISTORICAL_BASELINE_ID,HISTORICAL_BASELINE_SHA256,HISTORICAL_MODEL_CONFIRM,HISTORICAL_SOURCE_KIND} from "./historicalOwnerFeeBaseline";
import assert from "node:assert/strict";
import {computeV13LiveMoneyPolicyHash,type V13ApprovedLiveMoneyPolicy} from "../v13LiveMoneyRisk";
import {V13_CHAMPION_PARAMETER_HASH,V13_CHAMPION_PARAMETER_SET,V13_ENTRY_POLICY_VERSION} from "@workspace/v13-strategy";
import {CLASS_HASH,CLASS_IOC_V2,CLASS_SET} from "../v13ClassIocTerms";
import {approvedFromRow} from "./approvedPolicyRow";
import {amendOwnedStakePolicy,fixedStakeExposureFilter,OWNER_STAKE_POLICY_CONFIRM} from "./ownerStakePolicyAmendment";
import {FULL_BALANCE_ALL_IN_PRESET,STANDARD_PROPORTIONAL_PRESET,TEST_TWENTY_PERCENT_PRESET,FIXED_FIFTEEN_DOLLAR_PRESET,FIXED_FIFTEEN_NO_LOSS_CAP_PRESET,PROPORTIONAL_TWENTY_NO_LOSS_CAP_PRESET,CASH_ALL_IN_NO_LOSS_CAP_PRESET,makeCashAllInAllocationPreset} from "./sharedPresets";
import {DYNAMIC_FEE_POLICY_VERSION_V4} from "./dynamicFeeOrderRiskV4";
import {API_POLICY_SIGNED_REVIEW_V1} from "./apiFeeGrantEligibility";
// Run the fee-source migration transaction regressions in the existing
// CI safety test entrypoint, not typecheck alone.
import "./ownerApiFeePolicyMigration.test";

const OWNER="11111111-1111-4111-8111-111111111111";
const ACCOUNT="owned-funded-account";
const old:V13ApprovedLiveMoneyPolicy={
 id:"approved-policy-1",version:1,supersedesPolicyId:null,state:"APPROVED",
 strategyVersion:"V1.3",strategyParameterSetId:V13_CHAMPION_PARAMETER_SET.id,
 strategyParameterHash:V13_CHAMPION_PARAMETER_HASH,entryPolicyVersion:V13_ENTRY_POLICY_VERSION,
 championSelectionReviewId:"independent-champion",championSelectionEvidenceHash:"b".repeat(64),
 championSelectedBy:OWNER,championSelectedAt:new Date("2026-10-01T00:00:00Z"),
 capitalLimitCents:1000,maxEntryStakeCents:150,maxEntryAllInCents:250,maxOpenPositions:1,
 maxDailyLossCents:300,maxTotalLossCents:500,maxQuoteAgeMs:1000,maxFeeEvidenceAgeMs:1000,
 feePolicyVersion:"standing-fee-v1",feeSourceUrl:"https://example.com/official-schedule",
 feeFormulaVersion:"standard-quadratic-0.07-v1",requireFullDepth:true,
 entryTimeInForce:"IOC",entryLimitSource:"SIGNAL_REFERENCE_OFFER",
 policyHash:null,createdBy:OWNER,approvedBy:OWNER,approvedAt:new Date("2026-10-01T01:00:00Z"),
};
old.policyHash=computeV13LiveMoneyPolicyHash(old);
const policyRow={
 id:old.id,version:old.version,state:old.state,supersedes_policy_id:old.supersedesPolicyId,
 strategy_version:old.strategyVersion,strategy_parameter_set_id:old.strategyParameterSetId,
 strategy_parameter_hash:old.strategyParameterHash,entry_policy_version:old.entryPolicyVersion,
 champion_selection_review_id:old.championSelectionReviewId,
 champion_selection_evidence_hash:old.championSelectionEvidenceHash,
 champion_selected_by:old.championSelectedBy,champion_selected_at:old.championSelectedAt,
 capital_limit_cents:old.capitalLimitCents,max_entry_stake_cents:old.maxEntryStakeCents,
 max_entry_all_in_cents:old.maxEntryAllInCents,max_open_positions:old.maxOpenPositions,
 max_daily_loss_cents:old.maxDailyLossCents,max_total_loss_cents:old.maxTotalLossCents,
 max_quote_age_ms:old.maxQuoteAgeMs,max_fee_evidence_age_ms:old.maxFeeEvidenceAgeMs,
 fee_policy_version:old.feePolicyVersion,fee_source_url:old.feeSourceUrl,fee_formula_version:old.feeFormulaVersion,
 require_full_depth:old.requireFullDepth,entry_time_in_force:old.entryTimeInForce,
 entry_limit_source:old.entryLimitSource,policy_hash:old.policyHash,created_by:old.createdBy,
 approved_by:old.approvedBy,approved_at:old.approvedAt,
};
type Scenario={legacyOperatorFee?:"legacy"|"version_only"|"v4_alias";durableFee?:boolean;historicalSourceUrl?:string;validDurable?:boolean;reviewedV2?:boolean;storedStakeCents?:number;leaseAccountKill?:boolean};
function mock(availableMicros="5000000",leaseState:"released"|"owned"|"killed"="released",armRequested=false,accountKill=leaseState==="killed",previousStakePresent=true,reconciledAt=new Date().toISOString(),scenario:Scenario={}) {
 const sqls:string[]=[];
 const policyInsertArgs:unknown[][]=[];
 const linkedArgs:unknown[][]=[];
 let durableHash="";
 const oldModelId="22222222-2222-4222-8222-222222222222";
 const sourcePdf=scenario.validDurable?readFileSync(resolve(process.cwd(),"../../attached_assets/0_kalshi-fee-schedule_1790474920034.pdf")):Buffer.alloc(0);
 const query=async(sql:string,args:unknown[]=[])=> {
  sqls.push(sql);
  if(sql.startsWith("BEGIN")||sql.startsWith("SET LOCAL")||sql==="ROLLBACK"||sql==="COMMIT")return {rows:[]};
  if(sql.includes("SELECT * FROM public.v13_production_account"))
   return {rows:[{id:ACCOUNT,owner_user_id:OWNER,commissioned:true,cash_precision_verified:true,
    policy_id:old.id,key_fingerprint:scenario.validDurable?"d".repeat(64):null,
    cash_micros:availableMicros,reserved_micros:"0",
    reconciled_at:reconciledAt,fee_artifact_digest:scenario.validDurable?HISTORICAL_BASELINE_SHA256:"a".repeat(64),commissioning_digest:"b".repeat(64),
    minimum_exit_micros:10000,execution_enabled:true,kill_switch:accountKill}]};
  if(sql.includes("SELECT configured_stake_cents,revision,"))
    return {rows:previousStakePresent?[{
      configured_stake_cents:scenario.storedStakeCents??150,
      revision:1,risk_preset_id:scenario.storedStakeCents===500?TEST_TWENTY_PERCENT_PRESET.id:STANDARD_PROPORTIONAL_PRESET.id,
      risk_preset_revision:1,risk_capital_cents:2500
    }]:[]};
  if(sql.includes("FROM private.kalshi_account_worker_lease")&&sql.includes("FOR UPDATE"))
    return {rows:[{state:leaseState,arm_requested:armRequested,account_kill:scenario.leaseAccountKill??accountKill}]};
  if(sql.includes("SELECT\n      (SELECT count(*)::int FROM public.v13_production_position"))
   return {rows:[{positions:0,unresolved:0,running:0}]};
  if(sql.includes("SELECT revision FROM public.strata_configured_stake"))return {rows:previousStakePresent?[{revision:1}]:[]};
  if(sql.includes("SELECT * FROM public.v13_live_money_policy")) {
    if(!scenario.reviewedV2&&!scenario.durableFee&&!scenario.legacyOperatorFee)return {rows:[policyRow]};
    const current:V13ApprovedLiveMoneyPolicy={...old,
      feePolicyVersion:scenario.legacyOperatorFee==="legacy"||scenario.legacyOperatorFee==="version_only"?"operator_attested_fee_source_v1":scenario.legacyOperatorFee==="v4_alias"?DYNAMIC_FEE_POLICY_VERSION_V4:scenario.durableFee?"owner_attested_historical_terms_v1":API_POLICY_SIGNED_REVIEW_V1,
      feeSourceUrl:scenario.legacyOperatorFee==="legacy"?"strata-operator-attested://kxbtc15m/legacy":scenario.legacyOperatorFee==="v4_alias"?"  STRATA-OPERATOR-ATTESTED://kxbtc15m/legacy":scenario.durableFee?(scenario.historicalSourceUrl??(scenario.validDurable?"strata-durable-owner-fee://"+oldModelId:"strata-durable-owner-fee://test-model")):old.feeSourceUrl,
      capitalLimitCents:2500,maxEntryStakeCents:500,maxEntryAllInCents:625,
      maxDailyLossCents:1000,maxTotalLossCents:1500,
      policyHash:null};
    current.policyHash=computeV13LiveMoneyPolicyHash(current);durableHash=current.policyHash;
    return {rows:[{...policyRow,
      fee_policy_version:current.feePolicyVersion,
      fee_source_url:current.feeSourceUrl,
      capital_limit_cents:current.capitalLimitCents,
      max_entry_stake_cents:current.maxEntryStakeCents,
      max_entry_all_in_cents:current.maxEntryAllInCents,
      max_daily_loss_cents:current.maxDailyLossCents,
      max_total_loss_cents:current.maxTotalLossCents,
      policy_hash:current.policyHash}]};
  }
  if(sql.includes("SELECT m.*")&&scenario.validDurable){
    return {rows:[{model_id:oldModelId,owner_user_id:OWNER,execution_account_id:ACCOUNT,
      approved_policy_hash:durableHash,release_commit_sha:"a".repeat(40),source_capture_id:null,
      official_source_digest:HISTORICAL_BASELINE_SHA256,
      policy_version:"owner_attested_historical_terms_v1",formula_version:"standard-quadratic-0.07-v1",
      source_kind:HISTORICAL_SOURCE_KIND,historical_baseline_id:HISTORICAL_BASELINE_ID,
      genuine_source_verified:false,confirmation:HISTORICAL_MODEL_CONFIRM,
      baseline_digest:HISTORICAL_BASELINE_SHA256,baseline_date:"2026-07-07",
      baseline_formula:"standard-quadratic-0.07-v1",original_bytes:sourcePdf,
      entry_revoked:false,known_publication_change:false}]};
  }
  if(sql.includes("INSERT INTO private.strata_durable_owner_fee_model"))return {rows:[{id:args[0]}]};
  if(sql.includes("INSERT INTO private.strata_durable_owner_fee_state"))return {rows:[{id:args[0]}]};
  if(sql.includes("UPDATE private.strata_durable_owner_fee_state"))return {rows:[{id:args[0]}]};
  if(sql.includes("SELECT COALESCE(MAX(version)"))return {rows:[{last_version:1}]};
  if(sql.includes("UPDATE public.v13_live_money_policy SET state='REVOKED'"))return {rows:[{id:old.id}]};
  if(sql.includes("INSERT INTO public.v13_live_money_policy")){policyInsertArgs.push(args);return {rows:[{id:"new-policy"}]};}
  if(sql.includes("UPDATE public.v13_production_account SET policy_id")){linkedArgs.push(args);return {rows:[{id:ACCOUNT}]};}
  if(sql.includes("INSERT INTO public.strata_configured_stake"))return {rows:[{revision:2}]};
  if(sql.includes("UPDATE private.strata_owner_sha_approvals"))return {rows:[{approval_id:"revoked-owner-release"}]};
  if(sql.includes("SELECT EXISTS(SELECT 1 FROM public.v13_production_observation"))return {rows:[{requested:false}]};
  if(sql.includes("INSERT INTO public.v13_production_observation"))return {rows:[]};
  throw Error("unrecognized query");
 };
 const db={connect:async()=>({query,release(){}})};
 return {db,sqls,policyInsertArgs,linkedArgs};
}

test("a risk-policy increase cannot be authorized by stake amount alone",async()=>{
 const h=mock();
 const no=await amendOwnedStakePolicy(h.db,OWNER,ACCOUNT,500,1);
 assert.equal(no.ok,false);
 assert.equal(no.reason,"named_risk_preset_required_for_increase");
 assert.equal(h.sqls.includes("ROLLBACK"),true);
 assert.equal(h.sqls.some(s=>s.includes("UPDATE public.v13_live_money_policy")),false);
 assert.equal(h.sqls.some(s=>s.includes("INSERT INTO public.strata_configured_stake")),false);
});
test("explicit named risk preset and owner consent atomically version and save without START",async()=>{
 const h=mock("25000000");
 const ok=await amendOwnedStakePolicy(h.db,OWNER,ACCOUNT,500,1,OWNER_STAKE_POLICY_CONFIRM,
  {presetId:TEST_TWENTY_PERCENT_PRESET.id,
   presetRevision:TEST_TWENTY_PERCENT_PRESET.revision,capitalBudgetCents:2500});
 assert.equal(ok.ok,true,JSON.stringify(ok));
 assert.equal(h.sqls.some(s=>s.includes("OWNER_STAKE_POLICY_AMENDMENT")),true);
 assert.equal(h.sqls.includes("COMMIT"),true);
 assert.equal(h.sqls.some(s=>/kalshiPost|submitOrder|workerStarted|UPDATE public.live_execution_config/.test(s)),false);
});
test("owner can choose the explicit 100% all-in $50 allocation with exactly $50 cash",async()=>{
 const h=mock("50000000");
 const approved=await amendOwnedStakePolicy(h.db,OWNER,ACCOUNT,5000,1,OWNER_STAKE_POLICY_CONFIRM,
  {presetId:"strata-full-cash-all-in-v1",presetRevision:1,capitalBudgetCents:5000});
 assert.equal(approved.ok,true,JSON.stringify(approved));
 assert.ok(h.sqls.includes("COMMIT"));
 assert.ok(h.sqls.some(q=>q.includes("OWNER_STAKE_POLICY_AMENDMENT")));
 assert.ok(!h.sqls.some(q=>/submitOrder|workerStarted|UPDATE public.live_execution_config/.test(q)));
 const inserted=h.policyInsertArgs[0];
 assert.ok(inserted);
 assert.equal(inserted[3],5000);
 assert.equal(inserted[4],5000);
 assert.equal(inserted[5],5000);
});
test("full cash $25k respects same 25k absolute ceiling and refuses $24,999 available",async()=>{
 const preset={presetId:"strata-full-cash-all-in-v1",presetRevision:1,capitalBudgetCents:2500000};
 const ok=mock("25000000000");
 assert.equal((await amendOwnedStakePolicy(ok.db,OWNER,ACCOUNT,2500000,1,OWNER_STAKE_POLICY_CONFIRM,preset)).ok,true);
 const short=mock("24999000000");
 const declined=await amendOwnedStakePolicy(short.db,OWNER,ACCOUNT,2500000,1,OWNER_STAKE_POLICY_CONFIRM,preset);
 assert.equal(declined.ok,false);
 assert.ok(!short.sqls.some(x=>x.includes("UPDATE public.v13_live_money_policy")));
});
test("stake beyond $25,000 is rejected before any DB side effect",async()=>{
 const h=mock();
 const bad=await amendOwnedStakePolicy(h.db,OWNER,ACCOUNT,2_500_001,1,OWNER_STAKE_POLICY_CONFIRM);
 assert.equal(bad.ok,false);
 assert.equal(h.sqls.length,0);
});

test("historical $1.50 standard preset cannot be newly saved below the owner's $5 live minimum",async()=>{
 const h=mock("25000000");
 const preset=STANDARD_PROPORTIONAL_PRESET;
 const chosen={presetId:preset.id,presetRevision:preset.revision,capitalBudgetCents:2500};
 const result=await amendOwnedStakePolicy(h.db,OWNER,ACCOUNT,150,1,
   OWNER_STAKE_POLICY_CONFIRM,chosen);
 assert.equal(result.ok,false);
 assert.equal(result.reason,"stake_outside_permitted_range");
 assert.equal(h.sqls.length,0);
});

test("a spoofed stale preset amount is rejected before risk-policy mutation",async()=>{
 const h=mock("25000000");
 const preset=STANDARD_PROPORTIONAL_PRESET;
 const chosen={presetId:preset.id,presetRevision:preset.revision,capitalBudgetCents:2500};
 const bad=await amendOwnedStakePolicy(h.db,OWNER,ACCOUNT,2000,1,
   OWNER_STAKE_POLICY_CONFIRM,chosen);
 assert.deepEqual(bad,{ok:false,reason:"stake_must_match_selected_proportional_preset"});
 assert.ok(h.sqls.includes("ROLLBACK"));
 assert.equal(h.sqls.some(s=>s.includes("UPDATE public.v13_live_money_policy")),false);
 assert.equal(h.sqls.some(s=>s.includes("INSERT INTO public.strata_configured_stake")),false);
});

test("20% $5 owner-approved test preset versions the live policy without arming",async()=>{
 const h=mock("25000000"),preset=TEST_TWENTY_PERCENT_PRESET;
 const result=await amendOwnedStakePolicy(h.db,OWNER,ACCOUNT,500,1,
  OWNER_STAKE_POLICY_CONFIRM,
  {presetId:preset.id,presetRevision:preset.revision,capitalBudgetCents:2500});
 assert.equal(result.ok,true,JSON.stringify(result));
 assert.ok(h.sqls.some(x=>x.includes("UPDATE public.v13_live_money_policy SET state='REVOKED'")));
 assert.ok(h.sqls.some(x=>x.includes("risk_preset_id,risk_preset_revision,risk_capital_cents")));
 assert.ok(!h.sqls.some(x=>x.includes("UPDATE public.live_execution_config")));
 assert.ok(h.sqls.some(x=>x.includes("UPDATE private.strata_owner_sha_approvals") &&
   x.includes("SET revoked_at=now()")));
 assert.ok(h.sqls.some(x=>x.includes("'OWNER_STAKE_RELEASE_INVALIDATED'")));
 assert.ok(h.sqls.includes("COMMIT"));
});
test("20% preset cannot be used to exceed the verified capital or silently replace 6%",async()=>{
 const h=mock("25000000");
 const p=TEST_TWENTY_PERCENT_PRESET;
 const excessive=await amendOwnedStakePolicy(h.db,OWNER,ACCOUNT,5_000,1,
  OWNER_STAKE_POLICY_CONFIRM,
  {presetId:p.id,presetRevision:p.revision,capitalBudgetCents:25_000});
 assert.equal(excessive.ok,false);
 assert.equal(h.sqls.some(x=>x.includes("UPDATE public.v13_live_money_policy")),false);
});

test("preset-less attempts to raise $1.50 approval to $5 fail even with owner confirmation",async()=>{
 const h=mock("25000000");
 const result=await amendOwnedStakePolicy(h.db,OWNER,ACCOUNT,500,1,OWNER_STAKE_POLICY_CONFIRM);
 assert.deepEqual(result,{ok:false,reason:"named_risk_preset_required_for_increase"});
 assert.ok(!h.sqls.some(x=>x.includes("UPDATE public.v13_live_money_policy")));
 assert.ok(!h.sqls.some(x=>x.includes("UPDATE private.strata_owner_sha_approvals")));
});

test("real DISARM permits a $5 policy save even when execution eligibility remains enabled",async()=>{
 const h=mock("25000000","released",false);
 const p=TEST_TWENTY_PERCENT_PRESET;
 const result=await amendOwnedStakePolicy(h.db,OWNER,ACCOUNT,500,1,
   OWNER_STAKE_POLICY_CONFIRM,
   {presetId:p.id,presetRevision:p.revision,capitalBudgetCents:2500});
 assert.equal(result.ok,true,JSON.stringify(result));
 assert.ok(h.sqls.some(s=>s.includes("FROM private.kalshi_account_worker_lease")&&s.includes("FOR UPDATE")));
 assert.ok(h.sqls.includes("COMMIT"));
});

test("killed lease and owner kill switch ON permit ONLY a safe $5 policy SAVE, never ARM or START",async()=>{
 const h=mock("25000000","killed",false,true),p=TEST_TWENTY_PERCENT_PRESET;
 const result=await amendOwnedStakePolicy(h.db,OWNER,ACCOUNT,500,1,
  OWNER_STAKE_POLICY_CONFIRM,
  {presetId:p.id,presetRevision:p.revision,capitalBudgetCents:2500});
 assert.equal(result.ok,true,JSON.stringify(result));
 assert.equal(h.sqls.includes("COMMIT"),true);
 assert.equal(h.sqls.some(q=>/UPDATE private\\.kalshi_account_worker_lease|SET kill_switch=false|submitOrder|kalshiPost|productionStart|productionArm/.test(q)),false);
 assert.equal(h.sqls.some(q=>q.includes("INSERT INTO public.strata_configured_stake")),true);
});
test("killed lease without both stop kill interlocks may NEVER edit owner policy",async()=>{
 const h=mock("25000000","killed",false,false),p=TEST_TWENTY_PERCENT_PRESET;
 const result=await amendOwnedStakePolicy(h.db,OWNER,ACCOUNT,500,1,
  OWNER_STAKE_POLICY_CONFIRM,
  {presetId:p.id,presetRevision:p.revision,capitalBudgetCents:2500});
 assert.deepEqual(result,{ok:false,reason:"worker_lease_state_not_editable"});
 assert.equal(h.sqls.includes("COMMIT"),false);
});
test("killed lease with pending ARM cannot edit even while account kill is ON",async()=>{
 const h=mock("25000000","killed",true,true),p=TEST_TWENTY_PERCENT_PRESET;
 const result=await amendOwnedStakePolicy(h.db,OWNER,ACCOUNT,500,1,
  OWNER_STAKE_POLICY_CONFIRM,
  {presetId:p.id,presetRevision:p.revision,capitalBudgetCents:2500});
 assert.deepEqual(result,{ok:false,reason:"disarm_account_before_risk_preset_change"});
 assert.equal(h.sqls.some(q=>q.includes("INSERT INTO public.strata_configured_stake")),false);
});
test("disarmed but stale OWNED lease cannot silently allow a $5 policy change",async()=>{
 const h=mock("25000000","owned",false),p=TEST_TWENTY_PERCENT_PRESET;
 const result=await amendOwnedStakePolicy(h.db,OWNER,ACCOUNT,500,1,
   OWNER_STAKE_POLICY_CONFIRM,
   {presetId:p.id,presetRevision:p.revision,capitalBudgetCents:2500});
 assert.deepEqual(result,{ok:false,reason:"worker_lease_recovery_required"});
 assert.equal(h.sqls.some(s=>s.includes("INSERT INTO public.strata_configured_stake")),false);
 assert.equal(h.sqls.includes("COMMIT"),false);
});
test("live requested ARM still refuses owner risk-policy changes",async()=>{
 const h=mock("25000000","released",true),p=TEST_TWENTY_PERCENT_PRESET;
 const result=await amendOwnedStakePolicy(h.db,OWNER,ACCOUNT,500,1,
   OWNER_STAKE_POLICY_CONFIRM,
   {presetId:p.id,presetRevision:p.revision,capitalBudgetCents:2500});
 assert.deepEqual(result,{ok:false,reason:"disarm_account_before_risk_preset_change"});
 assert.equal(h.sqls.some(s=>s.includes("INSERT INTO public.strata_configured_stake")),false);
});

test("preset risk-policy SQL persists quote-age/fee-age matching signed hash fields",async()=>{
 const h=mock("25000000");
 const result=await amendOwnedStakePolicy(h.db,OWNER,ACCOUNT,500,1,
  OWNER_STAKE_POLICY_CONFIRM,{presetId:TEST_TWENTY_PERCENT_PRESET.id,
  presetRevision:TEST_TWENTY_PERCENT_PRESET.revision,capitalBudgetCents:2500});
 assert.equal(result.ok,true,JSON.stringify(result));
 assert.equal(h.policyInsertArgs.length,1);
 assert.equal(h.policyInsertArgs[0]?.[12],TEST_TWENTY_PERCENT_PRESET.maxQuoteAgeMs);
 assert.equal(h.policyInsertArgs[0]?.[13],TEST_TWENTY_PERCENT_PRESET.maxFeeEvidenceAgeMs);
 const insert=h.sqls.find(x=>x.includes("INSERT INTO public.v13_live_money_policy"))??"";
 assert.match(insert,/\$13,\$14/);
 assert.equal(insert.includes("p.max_quote_age_ms,p.max_fee_evidence_age_ms"),false);
});

test("owner-confirmed stake amendment retires old V1 policy and persists current V4 policy",async()=>{
 const h=mock("25000000");
 const result=await amendOwnedStakePolicy(h.db,OWNER,ACCOUNT,500,1,OWNER_STAKE_POLICY_CONFIRM,{
   presetId:TEST_TWENTY_PERCENT_PRESET.id,
   presetRevision:TEST_TWENTY_PERCENT_PRESET.revision,capitalBudgetCents:2500
 });
 assert.equal(result.ok,true,JSON.stringify(result));
 assert.equal(h.policyInsertArgs.length,1);
 const args=h.policyInsertArgs[0]!;
 assert.equal(args[14],DYNAMIC_FEE_POLICY_VERSION_V4);
 assert.equal(args[15],old.feeSourceUrl);
 assert.equal(args[16],DYNAMIC_FEE_POLICY_VERSION_V4);
 const migrationSql=h.sqls.find(sql=>sql.includes("INSERT INTO public.v13_live_money_policy"))??"";
 assert.match(migrationSql,/\$15,\$16,\$17,p\.require_full_depth/);
 assert.ok(h.sqls.some(sql=>sql.includes("UPDATE public.v13_live_money_policy SET state='REVOKED'")));
 assert.ok(h.sqls.includes("COMMIT"));
 assert.equal(h.sqls.some(sql=>/SET kill_switch=false|productionArm|productionStart|submitOrder|kalshiPost/.test(sql)),false);
});

test("owner can save approved $5 V4 allocation after old stake row was removed",async()=>{
 const h=mock("25000000","released",false,false,false);
 const preset=TEST_TWENTY_PERCENT_PRESET;
 const result=await amendOwnedStakePolicy(h.db,OWNER,ACCOUNT,500,null,OWNER_STAKE_POLICY_CONFIRM,{
   presetId:preset.id,presetRevision:preset.revision,capitalBudgetCents:2500
 });
 assert.equal(result.ok,true,JSON.stringify(result));
 assert.equal(h.policyInsertArgs.length,1);
 assert.equal(h.policyInsertArgs[0]?.[14],DYNAMIC_FEE_POLICY_VERSION_V4);
 const stakeInsert=h.sqls.find(x=>x.includes("INSERT INTO public.strata_configured_stake"))??"";
 assert.match(stakeInsert,/ON CONFLICT \(execution_account_id\)/);
 assert.ok(h.sqls.includes("COMMIT"));
});

test("owner V1-to-V4 upgrade rejects expired or future signed cash even with correct $5/20% owner approval",async()=>{
 const preset=TEST_TWENTY_PERCENT_PRESET;
 for(const staleTimestamp of [
   new Date(Date.now()-16*60_000).toISOString(),
   new Date(Date.now()+60_000).toISOString(),
   'not-a-timestamp',
 ]){
  const h=mock("25000000","killed",false,true,false,staleTimestamp);
  const result=await amendOwnedStakePolicy(h.db,OWNER,ACCOUNT,500,null,
    OWNER_STAKE_POLICY_CONFIRM,{presetId:preset.id,
      presetRevision:preset.revision,capitalBudgetCents:2500});
  assert.deepEqual(result,{ok:false,reason:"fresh_spendable_cash_unverified"});
  assert.equal(h.sqls.includes("COMMIT"),false);
  assert.equal(h.sqls.some(q=>/UPDATE public\.v13_live_money_policy|INSERT INTO public\.v13_live_money_policy|INSERT INTO public\.strata_configured_stake|UPDATE private\.strata_owner_sha_approvals/.test(q)),false);
 }
});


test("same $5 reviewed V2 preset is a strict no-op across stale killed lease and expired cash",async()=>{
 const h=mock("25000000","killed",false,false,true,
   new Date(Date.now()-35*60_000).toISOString(),
   {reviewedV2:true,storedStakeCents:500,leaseAccountKill:true});
 const p=TEST_TWENTY_PERCENT_PRESET;
 const result=await amendOwnedStakePolicy(h.db,OWNER,ACCOUNT,500,1,
   OWNER_STAKE_POLICY_CONFIRM,
   {presetId:p.id,presetRevision:p.revision,capitalBudgetCents:2500});
 assert.deepEqual(result,{ok:true,policyId:old.id,policyVersion:1,
   stakeRevision:1,unchanged:true});
 assert.ok(h.sqls.includes("COMMIT"));
 assert.equal(h.sqls.some(q=>/UPDATE |INSERT INTO |DELETE FROM |kalshiPost|productionStart|productionArm/.test(q)),false);
 assert.equal(h.sqls.some(q=>q.includes("FROM private.kalshi_account_worker_lease")),false);
 assert.equal(h.sqls.some(q=>q.includes("OWNER_STAKE_RELEASE_INVALIDATED")),false);
});
test("stale owner revision is not silently accepted as an idempotent $5 save",async()=>{
 const h=mock("25000000","killed",false,false,true,
   new Date().toISOString(),{reviewedV2:true,storedStakeCents:500,leaseAccountKill:true});
 const p=TEST_TWENTY_PERCENT_PRESET;
 const result=await amendOwnedStakePolicy(h.db,OWNER,ACCOUNT,500,2,
   OWNER_STAKE_POLICY_CONFIRM,{presetId:p.id,presetRevision:p.revision,capitalBudgetCents:2500});
 assert.deepEqual(result,{ok:false,reason:"stake_revision_conflict"});
 assert.ok(!h.sqls.includes("COMMIT"));
});
test("real reviewed V2 stake increase is refused instead of silently migrating fees back to V4",async()=>{
 const h=mock("50000000","released",false,false,true,
   new Date().toISOString(),{reviewedV2:true,storedStakeCents:500});
 const p=TEST_TWENTY_PERCENT_PRESET;
 const result=await amendOwnedStakePolicy(h.db,OWNER,ACCOUNT,1000,1,
   OWNER_STAKE_POLICY_CONFIRM,{presetId:p.id,presetRevision:p.revision,capitalBudgetCents:5000});
 assert.deepEqual(result,{ok:false,reason:"reviewed_api_v2_stake_change_requires_versioned_review"});
 assert.ok(!h.sqls.includes("COMMIT"));
 assert.equal(h.sqls.some(q=>/UPDATE public.v13_live_money_policy|INSERT INTO public.v13_live_money_policy|UPDATE private.strata_owner_sha_approvals/.test(q)),false);
});


test("historical fee owner can atomically version immutable source alongside a $50 full-cash stake",async()=>{
 const saved=process.env.STRATA_DURABLE_HISTORICAL_BASELINE_ENABLED;
 process.env.STRATA_DURABLE_HISTORICAL_BASELINE_ENABLED="true";
 try{
  const h=mock("50000000","released",false,false,true,new Date().toISOString(),
    {durableFee:true,validDurable:true,storedStakeCents:500});
  const outcome=await amendOwnedStakePolicy(h.db,OWNER,ACCOUNT,5000,1,OWNER_STAKE_POLICY_CONFIRM,
    {presetId:"strata-full-cash-all-in-v1",presetRevision:1,capitalBudgetCents:5000});
  assert.equal(outcome.ok,true,JSON.stringify(outcome));
  assert.ok(h.sqls.includes("COMMIT"));
  assert.equal(h.sqls.filter(q=>q.includes("INSERT INTO private.strata_durable_owner_fee_model")).length,1);
  assert.equal(h.sqls.filter(q=>q.includes("INSERT INTO private.strata_durable_owner_fee_state")).length,1);
  assert.equal(h.sqls.filter(q=>q.includes("UPDATE private.strata_durable_owner_fee_state")).length,1);
  assert.ok(h.sqls.some(q=>q.includes("OWNER_STAKE_RELEASE_INVALIDATED")));
  assert.ok(h.sqls.some(q=>q.includes("UPDATE private.strata_owner_sha_approvals")));
  const values=h.policyInsertArgs[0];
  assert.equal(values?.[3],5000);assert.equal(values?.[4],5000);assert.equal(values?.[5],5000);
  assert.equal(values?.[14],"owner_attested_historical_terms_v1");
  assert.match(String(values?.[15]),/^strata-durable-owner-fee:\/\/[a-f0-9-]{36}$/);
  assert.equal(values?.[16],"standard-quadratic-0.07-v1");
  const expectedDigest=createHash("sha256").update(JSON.stringify({
    accountId:ACCOUNT,fingerprint:"d".repeat(64),
    fee:HISTORICAL_BASELINE_SHA256,policyId:outcome.policyId
  })).digest("hex");
  assert.equal(h.linkedArgs.length,1);
  assert.equal(h.linkedArgs[0]?.[4],expectedDigest);

  assert.ok(!h.sqls.some(q=>/kalshiPost|submitOrder|workerStarted|UPDATE public.live_execution_config/.test(q)));
 }finally{
  if(saved===undefined)delete process.env.STRATA_DURABLE_HISTORICAL_BASELINE_ENABLED;
  else process.env.STRATA_DURABLE_HISTORICAL_BASELINE_ENABLED=saved;
 }
});
test("durable fee policy cannot be downgraded by the legacy stake amendment",async()=>{
 const h=mock("50000000","released",false,false,true,new Date().toISOString(),{durableFee:true,storedStakeCents:500});
 const p=TEST_TWENTY_PERCENT_PRESET;
 const result=await amendOwnedStakePolicy(h.db,OWNER,ACCOUNT,1000,1,OWNER_STAKE_POLICY_CONFIRM,
   {presetId:p.id,presetRevision:p.revision,capitalBudgetCents:5000});
 assert.deepEqual(result,{ok:false,reason:"historical_fee_model_identity_invalid"});
 assert.ok(h.sqls.includes("ROLLBACK"));
 assert.ok(!h.sqls.some(q=>/^\s*(UPDATE|INSERT|DELETE)\b/i.test(q)));
});

for(const historicalSourceUrl of ["","https://kalshi.com/docs/kalshi-fee-schedule.pdf"]){
 test("historical fee amendment fails closed with "+(historicalSourceUrl?"non-model URL":"missing model URL"),async()=>{
   const h=mock("50000000","released",false,false,true,new Date().toISOString(),
     {durableFee:true,historicalSourceUrl,storedStakeCents:500});
   const p=TEST_TWENTY_PERCENT_PRESET;
   const result=await amendOwnedStakePolicy(h.db,OWNER,ACCOUNT,1000,1,OWNER_STAKE_POLICY_CONFIRM,
     {presetId:p.id,presetRevision:p.revision,capitalBudgetCents:5000});
   assert.deepEqual(result,{ok:false,reason:"historical_fee_model_source_reference_invalid"});
   assert.ok(h.sqls.includes("ROLLBACK"));
   assert.ok(!h.sqls.some(q=>/^\s*(UPDATE|INSERT|DELETE)\b/i.test(q)));
 });
}

for(const legacyOperatorFee of ["legacy","version_only","v4_alias"] as const){
 test("new preset cannot carry the retired legacy mode into a V4 policy ("+legacyOperatorFee+")",async()=>{
   const h=mock("50000000","released",false,false,true,new Date().toISOString(),{legacyOperatorFee,storedStakeCents:500});
   const p=FULL_BALANCE_ALL_IN_PRESET;
   const result=await amendOwnedStakePolicy(h.db,OWNER,ACCOUNT,5000,1,OWNER_STAKE_POLICY_CONFIRM,
     {presetId:p.id,presetRevision:p.revision,capitalBudgetCents:5000});
   assert.deepEqual(result,{ok:false,reason:"legacy_operator_fee_activation_retired"});
   assert.ok(h.sqls.includes("ROLLBACK"));
   assert.ok(!h.sqls.some(q=>/^\s*(UPDATE|INSERT|DELETE)\b/i.test(q)));
 });
}

test("fixed-dollar policy must never silently reset a mismatched cumulative limit",async()=>{
 const h=mock("1001071000");
 const p=FIXED_FIFTEEN_DOLLAR_PRESET;
 const result=await amendOwnedStakePolicy(h.db,OWNER,ACCOUNT,1500,1,OWNER_STAKE_POLICY_CONFIRM,
  {presetId:p.id,presetRevision:p.revision,capitalBudgetCents:10000});
 assert.deepEqual(result,{ok:false,reason:"fixed_dollar_cumulative_limit_requires_explicit_review"});
 assert.ok(h.sqls.includes("ROLLBACK"));
 assert.equal(h.policyInsertArgs.length,0);
 assert.ok(!h.sqls.some(q=>/submitOrder|workerStarted|UPDATE public.live_execution_config/.test(q)));
});
test("fixed-dollar policy rejects absent owner authorization without changing approved policy",async()=>{
 const h=mock("1001071000", "released",false,false,true,new Date().toISOString(),
  {storedStakeCents:500,reviewedV2:true});
 const p=FIXED_FIFTEEN_DOLLAR_PRESET;
 const result=await amendOwnedStakePolicy(h.db,OWNER,ACCOUNT,1500,1,undefined,
  {presetId:p.id,presetRevision:p.revision,capitalBudgetCents:10000});
 assert.equal(result.ok,false);
 assert.equal(h.policyInsertArgs.length,0);
 assert.ok(h.sqls.includes("ROLLBACK"));
});

test("approved historical $15 fixed-dollar policy versions without crediting transfers or clearing prior losses",async()=>{
 const prev=process.env.STRATA_DURABLE_HISTORICAL_BASELINE_ENABLED;
 process.env.STRATA_DURABLE_HISTORICAL_BASELINE_ENABLED="true";
 try{
  const h=mock("100107100","released",false,false,true,new Date().toISOString(),
   {durableFee:true,validDurable:true,storedStakeCents:500});
  const p=FIXED_FIFTEEN_DOLLAR_PRESET;
  const result=await amendOwnedStakePolicy(h.db,OWNER,ACCOUNT,1500,1,OWNER_STAKE_POLICY_CONFIRM,
   {presetId:p.id,presetRevision:p.revision,capitalBudgetCents:10000});
  assert.equal(result.ok,true,JSON.stringify(result));
  const values=h.policyInsertArgs[0];
  assert.ok(values);
  assert.deepEqual([values[3],values[4],values[5],values[6],values[7]],
   [10000,1500,1500,4500,1500]);
  assert.equal(values[14],"owner_attested_historical_terms_v1");
  assert.ok(h.sqls.includes("COMMIT"));
  assert.ok(!h.sqls.some(q=>/TRANSFER|submitOrder|workerStarted|UPDATE public.live_execution_config/.test(q)));
 }finally{
  if(prev===undefined)delete process.env.STRATA_DURABLE_HISTORICAL_BASELINE_ENABLED;
  else process.env.STRATA_DURABLE_HISTORICAL_BASELINE_ENABLED=prev;
 }
});

test("explicit no-loss owner policy preserves historical fee authority",async()=>{
 const before=process.env.STRATA_DURABLE_HISTORICAL_BASELINE_ENABLED;
 process.env.STRATA_DURABLE_HISTORICAL_BASELINE_ENABLED="true";
 try{
  const h=mock("25000000","released",false,false,true,new Date().toISOString(),{durableFee:true,validDurable:true,storedStakeCents:500});
  const p=FIXED_FIFTEEN_NO_LOSS_CAP_PRESET;
  const r=await amendOwnedStakePolicy(h.db,OWNER,ACCOUNT,1500,1,OWNER_STAKE_POLICY_CONFIRM,{presetId:p.id,presetRevision:p.revision,capitalBudgetCents:2500});
  assert.equal(r.ok,true,JSON.stringify(r));
  const row=h.policyInsertArgs[0];assert.ok(row);
  assert.deepEqual(row.slice(3,8),[2500,1500,1500,2500,2500]);
  assert.equal(row[14],"owner_attested_historical_terms_v1");
  assert.ok(h.sqls.includes("COMMIT"));
  assert.ok(!h.sqls.some(q=>/TRANSFER|submitOrder|workerStarted/.test(q)));
 }finally{if(before===undefined)delete process.env.STRATA_DURABLE_HISTORICAL_BASELINE_ENABLED;else process.env.STRATA_DURABLE_HISTORICAL_BASELINE_ENABLED=before;}
});

test("no-loss fixed preset retains canonical discharged-exit scope but proportional presets cannot bypass",()=>{
 const prior=process.env.STRATA_ECONOMIC_EXIT_FINALITY_ENABLED;
 try{
  process.env.STRATA_ECONOMIC_EXIT_FINALITY_ENABLED="true";
  const select=(presetId:string)=>({presetId,presetRevision:1,capitalBudgetCents:2500});
  const fixed=fixedStakeExposureFilter(select(FIXED_FIFTEEN_DOLLAR_PRESET.id));
  const uncapped=fixedStakeExposureFilter(select(FIXED_FIFTEEN_NO_LOSS_CAP_PRESET.id));
  assert.ok(fixed.length>20);
  assert.equal(uncapped,fixed);
  assert.equal(fixedStakeExposureFilter(select(STANDARD_PROPORTIONAL_PRESET.id)),"");
  process.env.STRATA_ECONOMIC_EXIT_FINALITY_ENABLED="false";
  assert.equal(fixedStakeExposureFilter(select(FIXED_FIFTEEN_NO_LOSS_CAP_PRESET.id)),"");
 }finally{
  if(prior===undefined)delete process.env.STRATA_ECONOMIC_EXIT_FINALITY_ENABLED;
  else process.env.STRATA_ECONOMIC_EXIT_FINALITY_ENABLED=prior;
 }
});


test("owner-approved $100 proportional no-loss stake versions historical fees without changing cash",async()=>{
 const original=process.env.STRATA_DURABLE_HISTORICAL_BASELINE_ENABLED;
 process.env.STRATA_DURABLE_HISTORICAL_BASELINE_ENABLED="true";
 try{
  const h=mock("1001071000","released",false,false,true,new Date().toISOString(),
   {durableFee:true,validDurable:true,storedStakeCents:500});
  const p=PROPORTIONAL_TWENTY_NO_LOSS_CAP_PRESET;
  const result=await amendOwnedStakePolicy(h.db,OWNER,ACCOUNT,10000,1,OWNER_STAKE_POLICY_CONFIRM,
    {presetId:p.id,presetRevision:1,capitalBudgetCents:50000});
  assert.equal(result.ok,true,JSON.stringify(result));
  const limits=h.policyInsertArgs[0];
  assert.ok(limits);
  assert.deepEqual(limits.slice(3,8),[50000,10000,12500,50000,50000]);
  assert.equal(limits[14],"owner_attested_historical_terms_v1");
  assert.ok(h.sqls.includes("COMMIT"));
  assert.ok(!h.sqls.some(q=>/TRANSFER|submitOrder|workerStarted|UPDATE public.live_execution_config/.test(q)));
 }finally{
  if(original===undefined)delete process.env.STRATA_DURABLE_HISTORICAL_BASELINE_ENABLED;
  else process.env.STRATA_DURABLE_HISTORICAL_BASELINE_ENABLED=original;
 }
});

test("an explicit $5 all-in owner amendment stores only the $5 max without lifetime loss rewriting",async()=>{
 const prev=process.env.STRATA_DURABLE_HISTORICAL_BASELINE_ENABLED;
 process.env.STRATA_DURABLE_HISTORICAL_BASELINE_ENABLED="true";
 try{
  const h=mock("5000000","released",false,false,true,new Date().toISOString(),
    {durableFee:true,validDurable:true,storedStakeCents:500});
  const result=await amendOwnedStakePolicy(h.db,OWNER,ACCOUNT,500,1,OWNER_STAKE_POLICY_CONFIRM,
    {presetId:CASH_ALL_IN_NO_LOSS_CAP_PRESET.id,presetRevision:1,capitalBudgetCents:500});
  assert.equal(result.ok,true,JSON.stringify(result));
  const values=h.policyInsertArgs[0];
  assert.ok(values);
  assert.deepEqual(values.slice(3,8),[500,500,500,500,500]);
  assert.ok(h.sqls.includes("COMMIT"));
  assert.ok(!h.sqls.some(q=>/submitOrder|workerStarted|transferFromPrimary/i.test(q)));
 }finally{if(prev===undefined)delete process.env.STRATA_DURABLE_HISTORICAL_BASELINE_ENABLED;
   else process.env.STRATA_DURABLE_HISTORICAL_BASELINE_ENABLED=prev;}
});

test("owner amends $100 selected stake at 6%: fee-inclusive max $6, not $100 or $125",async()=>{
 const prior=process.env.STRATA_DURABLE_HISTORICAL_BASELINE_ENABLED;
 process.env.STRATA_DURABLE_HISTORICAL_BASELINE_ENABLED="true";
 try{
  const h=mock("1001071000","released",false,false,true,new Date().toISOString(),
    {durableFee:true,validDurable:true,storedStakeCents:500});
  const preset=makeCashAllInAllocationPreset(6);
  const result=await amendOwnedStakePolicy(h.db,OWNER,ACCOUNT,600,1,OWNER_STAKE_POLICY_CONFIRM,
    {presetId:preset.id,presetRevision:1,capitalBudgetCents:10000});
  assert.equal(result.ok,true,JSON.stringify(result));
  assert.deepEqual(h.policyInsertArgs[0]?.slice(3,8),[10000,600,600,10000,10000]);
  assert.ok(h.sqls.includes("COMMIT"));
  assert.equal(h.policyInsertArgs[0]?.[14],"owner_attested_historical_terms_v1");
  assert.ok(!h.sqls.some(sql=>/submitOrder|workerStarted|transferFromPrimary/i.test(sql)));
 }finally{
  if(prior===undefined)delete process.env.STRATA_DURABLE_HISTORICAL_BASELINE_ENABLED;
  else process.env.STRATA_DURABLE_HISTORICAL_BASELINE_ENABLED=prior;
 }
});

test("held Champion changes require private owner review before any public writes",async()=>{
 const prev=process.env.STRATA_DURABLE_HISTORICAL_BASELINE_ENABLED;
 process.env.STRATA_DURABLE_HISTORICAL_BASELINE_ENABLED="true";
 try{
  const id="class-v2-"+"b".repeat(40)+"-"+"c".repeat(64);
  const feeSourceUrl="strata-durable-owner-fee://22222222-2222-4222-8222-222222222222";
  const row={...policyRow,id,entry_limit_source:CLASS_IOC_V2,strategy_parameter_set_id:CLASS_SET,
    strategy_parameter_hash:CLASS_HASH,fee_policy_version:"owner_attested_historical_terms_v1",fee_source_url:feeSourceUrl,
    capital_limit_cents:4500,max_entry_stake_cents:1500,max_entry_all_in_cents:1500,
    max_daily_loss_cents:4500,max_total_loss_cents:4500};
  row.policy_hash=computeV13LiveMoneyPolicyHash(approvedFromRow(row)!);
  const binding={name:"HOLD_TO_SETTLEMENT_V1",ownerId:OWNER,accountId:ACCOUNT,policyId:id,policyHash:row.policy_hash};
  async function run(amount:number,bot:string=CLASS_SET,hold=binding,revision=1){
   const h=mock("50000000","released",false,false,true,new Date().toISOString(),
     {durableFee:true,validDurable:true,storedStakeCents:1500});
   const base=await h.db.connect();
   const db={connect:async()=>({release(){},async query(sql:string,args:unknown[]=[]){
    if(sql.includes("SELECT a.id,s.bot_id")){
     assert.deepEqual(args,[ACCOUNT,OWNER]);
     return {rows:[{id:ACCOUNT,bot_id:bot,position_bots:[]}]};
    }
    const q=await base.query(sql,args);
    if(sql.includes("SELECT * FROM public.v13_production_account"))
      return {rows:[{...q.rows[0],owner_held_policy:hold,policy_id:id}]};
    if(sql.includes("SELECT configured_stake_cents,revision,"))return {rows:[{
      configured_stake_cents:1500,revision:1,risk_preset_id:CASH_ALL_IN_NO_LOSS_CAP_PRESET.id,
      risk_preset_revision:1,risk_capital_cents:1500}]};
    if(sql.includes("SELECT * FROM public.v13_live_money_policy"))return {rows:[row]};
    if(sql.includes("SELECT m.*"))return {rows:[{...q.rows[0],approved_policy_hash:row.policy_hash}]};
    return q;
   }})};
   const result=await amendOwnedStakePolicy(db,OWNER,ACCOUNT,amount,revision,OWNER_STAKE_POLICY_CONFIRM,
      {presetId:CASH_ALL_IN_NO_LOSS_CAP_PRESET.id,presetRevision:1,capitalBudgetCents:amount});
   return {result,sqls:h.sqls};
  }
  for(const amount of [2000,2500,3000,3333]){
   const {result,sqls}=await run(amount);
   assert.deepEqual(result,{ok:false,reason:"c52_53_owner_stake_review_required"});
   assert.ok(sqls.includes("ROLLBACK"));assert.ok(!sqls.some(s=>/^\s*(?:INSERT|UPDATE|DELETE|COMMIT)/i.test(s)));
  }
  const replay=await run(1500);
  assert.ok(replay.result.ok&&replay.result.unchanged);
  assert.deepEqual((await run(2000,CLASS_SET,binding,2)).result,{ok:false,reason:"stake_revision_conflict"});
  assert.deepEqual((await run(2000,CLASS_SET,{...binding,ownerId:"other"})).result,{ok:false,reason:"held_policy_binding_invalid"});
  assert.deepEqual((await run(2000,"ambiguous")).result,{ok:false,reason:"stake_bot_selection_unverified"});
  const warren=await run(2000,"warren-buffett-delayed-cross-v1");
  assert.ok(warren.sqls.some(s=>s.includes("INSERT INTO public.v13_live_money_policy")));
 }finally{
  if(prev===undefined)delete process.env.STRATA_DURABLE_HISTORICAL_BASELINE_ENABLED;
  else process.env.STRATA_DURABLE_HISTORICAL_BASELINE_ENABLED=prev;
 }
});
