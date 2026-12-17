import {createHash} from 'node:crypto';
/** Immutable Warren-only versions. These are experiment assumptions, never a
 * profitability claim. No profile expands the owner's monetary limits. */
export type WarrenProfile={version:'WARREN_EXPERIMENT_PROFILE_V1';id:string;label:string;
 entry:'CROSSING'|'SETTLEMENT_VALUE';exit:'LEGACY'|'PERSISTENT_REVERSAL'|'SETTLEMENT_VALUE';
 persistenceMs:number;minimumSamples:number;maximumGapMs:number;hardAdverseUsd:number;hardAdverseSigma:number;
 minimumNetEdgeMicros:number;maximumPriceMicros:number;maximumSpreadMicros:number;
 probabilityHaircutMicros:number;exitAdvantageMicros:number;minimumRemainingMs:number;};
const base={version:'WARREN_EXPERIMENT_PROFILE_V1' as const,entry:'CROSSING' as const,exit:'LEGACY' as const,
 persistenceMs:2000,minimumSamples:3,maximumGapMs:5000,hardAdverseUsd:24,hardAdverseSigma:3,
 minimumNetEdgeMicros:40000,maximumPriceMicros:850000,maximumSpreadMicros:60000,
 probabilityHaircutMicros:50000,exitAdvantageMicros:20000,minimumRemainingMs:5000};
export const WARREN_PROFILES:Readonly<Record<string,Readonly<WarrenProfile>>>=Object.freeze({
 baseline_v1:Object.freeze({...base,id:'baseline_v1',label:'Current Warren baseline',maximumPriceMicros:530000}),
 persistent_exit_v1:Object.freeze({...base,id:'persistent_exit_v1',label:'Persistent reversal exits',exit:'PERSISTENT_REVERSAL'}),
 settlement_value_v1:Object.freeze({...base,id:'settlement_value_v1',label:'Calibrated settlement value',entry:'SETTLEMENT_VALUE',exit:'SETTLEMENT_VALUE'}),
});
export const BASELINE=WARREN_PROFILES.baseline_v1!;
export function canonicalExperiment(value:unknown):string{
 if(value===null||typeof value!=='object')return JSON.stringify(value);
 if(Array.isArray(value))return '['+value.map(canonicalExperiment).join(',')+']';
 return '{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+canonicalExperiment((value as Record<string,unknown>)[k])).join(',')+'}';
}
export const experimentDigest=(v:unknown)=>createHash('sha256').update(canonicalExperiment(v)).digest('hex');
export type WarrenExperiment={version:'WARREN_EXPERIMENT_SELECTION_V1';profile:Readonly<WarrenProfile>;profileHash:string;
 revision:number;selectionId:string;policyHash:string;calibrationDigest:string|null};
export function verifiedExperiment(v:unknown):WarrenExperiment|null{
 if(!v||typeof v!=='object'||Array.isArray(v))return null;const x=v as WarrenExperiment;
 const known=x.profile&&WARREN_PROFILES[x.profile.id];
 if(x.version!=='WARREN_EXPERIMENT_SELECTION_V1'||!known||canonicalExperiment(x.profile)!==canonicalExperiment(known)||
  x.profileHash!==experimentDigest(known)||!Number.isSafeInteger(x.revision)||x.revision<1||
  !/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(x.selectionId)||!/^[a-f0-9]{64}$/.test(x.policyHash)||
  !(x.calibrationDigest===null||/^[a-f0-9]{64}$/.test(x.calibrationDigest)))return null;
 return Object.freeze({...x,profile:known});
}
export function experimentFromParent(parent:unknown):WarrenExperiment|null{
 if(!parent||typeof parent!=='object'||Array.isArray(parent))throw Error('warren_parent_decision_missing');
 const raw=(parent as Record<string,unknown>).warrenExperiment;
 if(raw===undefined||raw===null)return null; // Historical entries retain their original exits.
 const verified=verifiedExperiment(raw);if(!verified)throw Error('warren_parent_profile_unrecognized');return verified;
}
