import type {Pool} from '@workspace/db';
import {selectDirectPrecisionSizing,type DirectPrecisionScope} from '../strata/directPrecisionRollout';
import {createDirectRoundingRegistry} from '../strata/directRoundingRegistry';
import {readWarrenExperiment} from './selection';
/** Read-only eligibility. No row claiming direct membership is fabricated and
 * no legacy conservative reservation is removed. The existing signed account
 * identity, exact fee grid and locked wire check still prove the cash bound. */
export async function warrenValueSizingEligible(db:Pool,scope:DirectPrecisionScope):Promise<boolean>{
 if(process.env.STRATA_EXECUTION_RUNTIME_ROLE!=='WARREN'||process.env.STRATA_WARREN_DIRECT_PRECISION_ENABLED!=='true')return false;
 return selectDirectPrecisionSizing(scope,(owner,account)=>createDirectRoundingRegistry(db,owner,Date.now,true)(account));
}
export async function selectWarrenPrecision(db:Pool,scope:DirectPrecisionScope):Promise<boolean>{
 const e=await readWarrenExperiment(db,scope.ownerId,scope.accountId);
 if(e?.profile.entry!=='SETTLEMENT_VALUE')return false;
 return warrenValueSizingEligible(db,scope);
}
