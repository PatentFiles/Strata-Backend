import {readFileSync,statSync} from 'node:fs';
import {WARREN_VALUE_V3,WARREN_VALUE_SPEC_HASH,NO_AUTHORITY,hash} from './spec';
import {verifyQualification,isVerifiedQualification,type QualifiedEvidence} from './qualification';
/** Global operator-provisioned recorded-data artifact. Never a browser upload,
 * owner token, invented fee proof, synthetic dataset or per-customer env key. */
export function loadIndependentQualification(env:NodeJS.ProcessEnv=process.env,now=Date.now()):QualifiedEvidence|null{
 const path=env.STRATA_WARREN_VALUE_V3_EVIDENCE_FILE,expected=env.STRATA_WARREN_VALUE_V3_EVIDENCE_DIGEST;
 if(!path||!hash(expected))return null;
 try{const st=statSync(path);if(!st.isFile()||st.size>64*1024*1024||st.size<2)return null;
  return verifyQualification(JSON.parse(readFileSync(path,'utf8')),expected,now);
 }catch{return null;}
}
/** Do not equate a tested strategy library with a qualified production wire.
 * Existing live transport/SQL admit IOC and a single first-source generation.
 * Until native bindings for this version are separately qualified, this is a
 * complete no-send evaluation surface, not a false live-selectable setting. */
export function independentRuntimeStatus(proof:QualifiedEvidence|null=loadIndependentQualification()){
 if(!isVerifiedQualification(proof))proof=null;
 return {version:'WARREN_INDEPENDENT_STATUS_V3' as const,specId:WARREN_VALUE_V3.id,versionId:WARREN_VALUE_V3.version,specHash:WARREN_VALUE_SPEC_HASH,
  implementation:'INDEPENDENT_VALUE_AND_LIFECYCLE',mode:'RECORDED_DATA_EVALUATION_ONLY',selectedForLiveTrading:false,liveActivationReady:false,
  economicsInheritedFromC52:false,baselineWarrenChanged:false,championChanged:false,
  features:{settlementAware:true,afterCostEntries:true,valueConsistentExits:true,adaptiveDownwardSizing:true,oneContractInitialCap:true,
   passiveOrderLifecycle:true,reconciledReentry:true,latencyAndMarkouts:true,chronologicalQualification:true},
  nativeBindings:{productionMoneyLedger:'NOT_BOUND_FOR_V3',postOnlyGtc:'NOT_QUALIFIED',sameMarketReentry:'NOT_QUALIFIED'},
  qualification:{available:!!proof,qualified:proof?.report.qualified??false,digest:proof?.artifactDigest??null,
   validationMarkets:proof?.report.validationMarkets??0,testMarkets:proof?.report.testMarkets??0,
   supportedExecutionModes:proof?.report.execution.filter(e=>e.qualified).map(e=>e.mode)??[]},
  blockers:[...(!proof?['recorded_strategy_specific_qualification_required']:[]),'native_v3_financial_and_transport_binding_required'],
  testCommand:'node research/warren-value-v3/run.mjs test',...NO_AUTHORITY};
}
