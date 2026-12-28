// Prospective observer. Uses a different identifier from the preparation-only
// matrix. No CLI argument, saved stake or policy hash can promote this observation.
import {createHash} from 'node:crypto';
import {asRecorded,opposite,policy,select,signalOnly} from './policy';
import {switchBeforeSubmission} from '../champion-side-replay/afterGate';

const definition=Object.freeze({
 version:'CHAMPION_OPPOSITE_AFTER_LOCAL_PASS_RESEARCH_V1',
 sourceDefinition:policy(asRecorded).id,
 comparisonDefinition:policy(opposite).id,
 originalGate:'BOTH_CLOCKS_SAME_ATTEMPT',
 purchase:'OTHER_CONTRACT',quantity:'UNCHANGED',
 evidence:'BOUND_BOTH_LADDERS_BEFORE_RESPONSE',
 pricing:'MARGINAL_LIMIT_ESTIMATED_FEE',
 reuseExistingApproval:false,executionAuthority:'NONE'
});
export const reviewTerms=Object.freeze({...definition,
 digest:createHash('sha256').update(JSON.stringify(definition)).digest('hex')});

export function reviewBatch(input:unknown) {
 if(!input||typeof input!=='object'||Array.isArray(input)||
    Object.keys(input).sort().join(',')!=='checks,rows,termsDigest')throw Error('schema');
 const {checks,rows,termsDigest}=input as {checks:unknown;rows:unknown;termsDigest:unknown};
 if(termsDigest!==reviewTerms.digest)throw Error('separate_terms_required');
 if(!Array.isArray(rows)||!rows.length||rows.length>1000)throw Error('batch');
 // Freeze the proposed side before consulting even the local check. No ACK,
 // prior submit, original fill, settlement or realized P&L enters this call.
 const choices=rows.map(r=>select(opposite,signalOnly(Array.isArray(r)?r:r?.values)));
 const evaluations=switchBeforeSubmission(rows,checks);
 return Object.freeze(evaluations.map((evaluation,i)=>{
   const c=choices[i]!;
   if(evaluation.ticker!==c.ticker||evaluation.evaluatedMs!==c.at||
      evaluation.observed!==c.observed||evaluation.comparisonSide!==c.side||
      evaluation.executionAuthority!=='NONE'||evaluation.executionVerified!==false||
      evaluation.oppositeFill!=='UNKNOWN')throw Error('comparison_scope');
   if(evaluation.selectedSide!==null&&
      (evaluation.selectedSide!==c.side||evaluation.gate!=='ORIGINAL_PASS'||
       evaluation.reason!=='paper_depth_only'||!evaluation.finalDebitMicros))
     throw Error('comparison_side');
   return Object.freeze({termsDigest,observed:c.observed,ticker:c.ticker,at:c.at,
    signal:c.signal,hypothesis:c.side,paperSide:evaluation.selectedSide,
    limitDebitMicros:evaluation.finalDebitMicros,reason:evaluation.reason,
    executionAuthority:'NONE',actualOppositeFill:'UNKNOWN'});
 }));
}
