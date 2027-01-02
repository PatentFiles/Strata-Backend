// Offline only. Never call an issuer, sign, or submit a request.
// Assemble the successor from the immutable installed body and the
// reviewed digest expression shared with the locked operator.
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
export const read=name=>readFileSync(new URL(name,import.meta.url),'utf8');
export const hash=text=>createHash('sha256').update(text).digest('hex');
export const prior='e03636fbe2a8f07344040820f09af2531dd5ef3b14cfddb59c6f7e01a1b09d9d';
export const once=(s,find,replace)=>{
 if(!find||s.split(find).length!==2)throw Error('unexpected_technical_template');
 return s.replace(find,()=>replace);
};
export function seal(slot,account,owner,binding){
 const sql=read('technicalLink.fragment.sql')
  .replace('@@SLOT@@',slot).replace('@@ACCOUNT@@',account)
  .replace('@@OWNER@@',owner).replace('@@BINDING@@',binding);
 if(sql.includes('@@')||sql.includes(';'))throw Error('unexpected_link_value');
 return sql;
}
export function successor(){
 const original=read('heldStakeIssue.fragment.sql');
 if(hash(original)!==prior)throw Error('unexpected_origin');
 // Only the retired interval comparison changes. A shorter expired
 // interval must be part of the exact re-verified history. All current
 // scope, class, fee, consent, signing and deadline checks remain in place.
 const same='AND hop.valid_until=c.valid_until';
 const checked=seal('p_custody','p_account','p_subject','p_binding');
 const out=once(original,same,`AND (hop.valid_until=c.valid_until OR (
          hop.valid_until<c.valid_until AND hop.valid_until>hop.configured_at
          AND hop.revoked_at>=hop.valid_until
          AND EXISTS(SELECT FROM private.strata_held_renewal_link_v1 retained
           WHERE retained.digest=(
${checked}
           ))
        ))`);
 if(out.includes('$pinned_body$'))throw Error('invalid_body');
 return out;
}
