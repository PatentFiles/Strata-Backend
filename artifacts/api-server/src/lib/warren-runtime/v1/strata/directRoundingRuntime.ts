import {composeDirectAccountRoundingEvidence,type DirectRoundingOwnedDependencies} from "./directAccountRoundingComposer";
import {currentDirectAccountRoundingEvidence,type DirectAccountRoundingEvidence,type DirectAccountRoundingIdentity} from "./directAccountRoundingEvidence";
/** Session-owned cache. Refresh only in ordinary reconciliation, never final
 * transactional reads. No receipt, stale receipt or changed authority blocks
 * entry; there is no optimistic fallback once this mode is selected. */
export function createDirectRoundingRuntime(accountId:string,executionFingerprint:string,deps:DirectRoundingOwnedDependencies){
 let evidence:Readonly<DirectAccountRoundingEvidence>|null=null;
 let validated:{evidence:Readonly<DirectAccountRoundingEvidence>;currentScope:DirectAccountRoundingIdentity}|null=null;
 let refresh:Promise<boolean>|null=null;
 let nextRefreshAt=0;
 let generation=0;let validatedToken:object|undefined;
 // A renew can keep an already validated transaction only while BOTH
 // observations are current under the same reviewed identity. Never rebase
 // that transaction onto the new receipt or extend its original deadline.
 const compatible=(pinned:Readonly<DirectAccountRoundingEvidence>,current:Readonly<DirectAccountRoundingEvidence>|null,at:number)=>
   !!current&&currentDirectAccountRoundingEvidence(pinned,current,at)&&currentDirectAccountRoundingEvidence(current,pinned,at);
 const matches=(e:DirectAccountRoundingEvidence)=>e.accountId===accountId&&e.executionCredentialFingerprint===executionFingerprint;
 return {
  refresh():Promise<boolean>{
   if(refresh)return refresh;
   if(deps.now()<nextRefreshAt)return Promise.resolve(!!evidence&&currentDirectAccountRoundingEvidence(evidence,evidence,deps.now()));
   nextRefreshAt=deps.now()+10000;
   refresh=(async()=>{const result=await composeDirectAccountRoundingEvidence(accountId,deps);
    const next=result.ok&&matches(result.evidence)?result.evidence:null;
    if(!evidence||!compatible(evidence,next,deps.now())){
     generation++;validated=null;validatedToken=undefined;
    }
    evidence=next;return !!evidence;
   })().finally(()=>{refresh=null;});return refresh;
  },
  async read(scopeToken?:object){
   const attempt=++generation;validated=null;validatedToken=undefined;const pinned=evidence;
   if(!pinned)throw Error('direct_rounding_receipt_unavailable');
   const scope=await deps.readCurrentAuthority(accountId);
   if(attempt!==generation||!scope||!compatible(pinned,evidence,deps.now())||!matches(pinned)||!currentDirectAccountRoundingEvidence(pinned,scope,deps.now()))throw Error('direct_rounding_authority_changed_or_expired');
   validatedToken=scopeToken;validated=Object.freeze({evidence:pinned,currentScope:Object.freeze({...scope})});return validated;
  },
  assertWire(scopeToken?:object){
   if(!scopeToken||scopeToken!==validatedToken||!validated||!compatible(validated.evidence,evidence,deps.now())||!currentDirectAccountRoundingEvidence(validated.evidence,validated.currentScope,deps.now()))throw Error('direct_rounding_wire_authority_unverified');
  },
 };
}
