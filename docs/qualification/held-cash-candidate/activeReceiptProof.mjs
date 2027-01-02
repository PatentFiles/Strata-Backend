// Offline PostgreSQL readback proposal. There is no connection, grant, write,
// consent, signer or install action in this module. All outputs carry NONE.
// This is a distinct query for the third signed receipt. It does not replace
// the two-receipt build-to-build handoff and accepts no prospective slot.
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {compareThree} from './activeReceiptVerify.mjs';
const dir = 'docs/qualification/held-cash-candidate/';
const pin = (p,sha) => {
 const src=readFileSync(dir+p,'utf8');
 assert.equal(createHash('sha256').update(src).digest('hex'),sha,p);
 return src;
};
const original=pin('technicalLink.precondition.sql','cea9ce3a8d03dc0425476864b36b55145420abda62c5dad0d03005ed5c618372');
const reconcile=pin('../renew-reconcile.review.ts','156665fd7c1f467bc815f8e25d579fe2954bd525d5a34a88d9af9ce75d0e39a4');
const preserved=reconcile.split('const protectedRows=`')[1].split('`;')[0];
const digest=sql=>"encode(sha256(convert_to(("+sql+")::text,'UTF8')),'hex')";
function once(s,x,y) {
 assert.equal(s.split(x).length,2,x);
 return s.replace(x,()=>y);
}
const projectionFrom=`FROM public.v13_production_account a
 JOIN private.kalshi_account_worker_lease w ON w.execution_account_id=a.id AND w.owner_user_id=a.owner_user_id
 JOIN public.v13_live_money_policy p ON p.id=a.policy_id AND p.execution_account_id=a.id
 JOIN public.strata_configured_stake st ON st.execution_account_id=a.id
 JOIN private.strata_class_review_v2 cr ON cr.account_id=a.id AND cr.owner_id=a.owner_user_id
    AND cr.policy_id=p.id AND cr.policy_hash=p.policy_hash`;
// These pins must come from a separately verified CONFIRMED_STOPPED receipt
// and paired build manifest. An SQL comparison alone can't verify a signature.
const added='signed_nonce signed_plan signed_scope deployment_pin key_pin signature_pin claim_pin parent_slot parent_digest';
function readback() {
 let sql=`-- READ ONLY. Projection and lineage comparison only. No issuer or execution authority.
-- Preserve #709 parameter types and order. $11..16 now identify the confirmed
-- active signed terminal, never a proposed replacement. $22 must match it.
-- $24..32 = ${added}
`+original.slice(original.indexOf('WITH input AS MATERIALIZED ('));
 sql=once(sql,'$23::text AS new_digest,statement_timestamp()',`$23::text AS new_digest,
        $24::uuid AS signed_nonce,$25::text AS signed_plan,$26::text AS signed_scope,
        $27::uuid AS deployment_pin,$28::text AS key_pin,$29::text AS signature_pin,
        $30::text AS claim_pin,$31::uuid AS parent_slot,$32::text AS parent_digest,statement_timestamp()`);
 sql=once(sql,'i.next_slot<>i.terminal AND i.next_slot<>i.renewal_slot',`i.next_slot=i.terminal AND i.next_slot=i.renewal_slot
   AND i.next_binding=t.service_binding AND i.next_sha=t.service_binding->>'issuerRevision'
   AND i.next_source=t.service_binding->>'issuerSourceDigest' AND i.old_digest=i.new_digest
   AND i.parent_slot<>i.terminal AND i.parent_digest<>i.new_digest`);
 sql=once(sql,'WHERE h.id=i.next_slot OR (h.account_id=i.account AND (',
                'WHERE h.id<>i.terminal AND (h.account_id=i.account AND (');
 sql=once(sql,'AND count(*) FILTER(WHERE step>1 AND NOT rebuild)=2 FROM links)',`AND count(*)=4 AND count(DISTINCT sha)=4 AND count(DISTINCT src)=4
            AND count(*) FILTER(WHERE step>1 AND NOT rebuild)=3 FROM links)
   AND (SELECT count(*)=1 FROM links h
     JOIN private.stopped_signer_request_v1 q ON q.nonce=h.nonce AND q.next_id=h.id
     JOIN private.stopped_signer_observation_v1 o ON o.nonce=q.nonce
     JOIN private.stopped_signer_claim_v1 k ON k.nonce=q.nonce
     JOIN private.stopped_signer_consumed_v1 z ON z.nonce=q.nonce
     JOIN (SELECT a.id,a.owner_user_id,${digest('to_jsonb(a)')} AS projection,
          ${digest(preserved)} AS protected_projection
      ${projectionFrom}
     ) current_rows ON current_rows.id=q.account AND current_rows.owner_user_id=q.owner_id
     WHERE h.step=4 AND h.id=s.terminal AND h.signed_link AND h.prev_id=s.parent_slot
       AND ${digest('h.prev_binding')}=s.parent_digest
       AND q.nonce=s.signed_nonce AND q.plan=s.signed_plan AND q.scope=s.signed_scope
       AND q.deployment=s.deployment_pin AND q.spki=s.key_pin
       AND o.signature=s.signature_pin AND k.claimant=s.claim_pin
       AND current_rows.projection=z.account_projection AND current_rows.protected_projection=z.preserved)
   AND (SELECT count(DISTINCT q.plan)=3 AND count(DISTINCT q.deployment)=3
      AND count(DISTINCT q.spki)=3 FROM links h
      JOIN private.stopped_signer_request_v1 q ON q.nonce=h.nonce WHERE h.step>1)`);
 sql=once(sql,'WHERE r.old_id=s.next_slot OR r.next_id=s.next_slot',
              'WHERE r.old_id=s.terminal OR (r.next_id=s.terminal AND r.nonce IS DISTINCT FROM s.signed_nonce)');
 sql=once(sql,'(r.revision=s.next_sha', '((r.revision=s.next_sha AND r.nonce IS DISTINCT FROM s.signed_nonce)');
 assert.equal(sql.split(';').length,2);
 assert(!/\b(insert|update|alter|grant|commit|delete|truncate|revoke|create|drop|call|execute)\b/i.test(sql.replace(/^\s*--.*$/gm,'')));
 return sql;
}
const base=readback();
assert.equal(createHash('sha256').update(base).digest('hex'),'36158f362d02a0f26c89dd4c9924cbc993d0dd45243eabd0606f6e5189d62409');
pin('activeReceiptVerify.mjs','b22d1054e87a217002c1caf91bf7dae87f850287e735b706542f7a45e2d9d9a0');
const sha=x=>"encode(sha256(convert_to("+x+"::text,'UTF8')),'hex')";
const ms=x=>"(extract(epoch FROM "+x+")*1000)::bigint::text";
const rows=`(SELECT jsonb_agg(jsonb_build_array(
  q.account,q.old_id,q.next_id,${sha('h.prev_binding')},${sha('h.service_binding')},
  ${ms('h.prev_deadline')},${ms('h.valid_until')},h.src,q.revision,q.deployment,q.spki,
  q.plan,q.scope,q.nonce,q.created_ms::text,o.observed_ms::text,o.history,o.snapshot,o.signature,
  k.claimant,k.claimed_ms::text,z.decided_ms::text,floor(extract(epoch FROM h.configured_at)*1000)::bigint::text
 ) ORDER BY h.step)
 FROM links h
 JOIN private.stopped_signer_request_v1 q ON q.nonce=h.nonce AND q.next_id=h.id
 JOIN private.stopped_signer_observation_v1 o ON o.nonce=q.nonce
 JOIN private.stopped_signer_claim_v1 k ON k.nonce=q.nonce
 JOIN private.stopped_signer_consumed_v1 z ON z.nonce=q.nonce
 WHERE h.step>1 AND h.signed_link
   AND h.prev_deadline=date_trunc('milliseconds',h.prev_deadline)
   AND h.valid_until=date_trunc('milliseconds',h.valid_until))`;
const marker='full_read AND renewals_ok AND suffix_ok AND';
if(base.split(marker).length!==2) throw Error('readback_scope');
const boundSql=base.replace(marker,()=>marker+' '+rows+' = $33::jsonb AND');
function verifiedParameter(input) {
 const x=structuredClone(input);
 const verified=compareThree(x);
 if(verified.result!=='MATCHED_READBACK_ONLY'||verified.execution!=='NONE'||verified.count!==3||
     verified.ownerApprovalIssued!==false||verified.ordersSubmitted!==false)
   throw Error('unexpected_operator_result');
 return JSON.stringify(x.records.map((r,i)=>[r.account,r.old,r.next,r.previous,r.bindingDigest,
  String(Date.parse(r.expired)),String(Date.parse(r.until)),r.source,r.revision,r.deployment,x.decisions[i].pin.spki,
  r.plan,r.scope,r.nonce,r.createdMs,r.observed,r.history,r.snapshot,r.signature,r.claimant,r.claimed,r.decided,r.configuredMs]));
}

const refuse=()=>{throw Error('independent_renewal_evidence_required')};
const text=(v,pattern)=>{if(typeof v!=='string'||!pattern.test(v))refuse();return v};
const scope=['subject','account','policy','cents','stake_rev','epoch','expected_decision',
 'prior_decision','acct_revision','lease_fence','exec_fp','verify_fp'];
// No independent deployment receipt can be inferred from a digest, config pin, or a database row.
// The operator verifies both deployments and the real public key out of band before this comparison.
export function privateParams(receipts, snapshot, releases) {
 const r=structuredClone(receipts),s=structuredClone(snapshot),v=structuredClone(releases);
 r.nowMs=Date.now();
 const json=verifiedParameter(r);
 const last=r.records[2],a=v.backend,b=v.issuer;
 const hash64=/^[0-9a-f]{64}$/;
 // The private operator compares independent provider metadata and both build
 // manifests to the enrolled observation. There is no source fallback or identity list.
 if(!a||!b||last.account!==s.account||a.deployment!==last.deployment||
   b.deployment!==r.releases[2].issuerDeployment||a.deployment===b.deployment||
   a.publicDigest!==r.releases[2].publicDigest||a.revision!==last.revision||
   b.revision!==last.revision||a.branch!=='main'||b.branch!=='main'||
   a.provenance!=='git-at-build'||b.provenance!=='git-at-build'||
   !/^[0-9a-f]{40}$/.test(a.tree)||b.tree!==a.tree||
   !hash64.test(a.source)||a.source===b.source||b.source!==last.source||
   a.authority!=='NONE'||b.authority!=='NONE'||a.dirty!==false||b.dirty!==false||
   a.ordersDisabled!==true||b.ordersDisabled!==true)refuse();
 const expected={};
 for(const k of scope)expected[k]=text(s[k],
   k==='subject'?/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/:
   k==='account'?/^strata-account-[a-f0-9]{24}$/:
   ['cents','stake_rev','epoch','acct_revision','lease_fence'].includes(k)?/^(?:0|[1-9][0-9]{0,18})$/:/^[a-f0-9]{64}$/);
 // Saved terms MUST come from the managed snapshot. Never pass a desired new stake.
 return [json,JSON.stringify(expected)];
}

// Map all 33 predicate parameters from two independently collected sets of evidence.
// Anchor each slot ID, source, claim and expiry in the verified observations.
// Read the complete JSONB binding from its locked row. Its hash is independently pinned.
const key=k=>"(ev.expected->>'"+k+"')";
const col=n=>"(ev.last_receipt->>"+n+")";
const fields=[key('subject'),key('account'),col(2),'ev.bound',key('policy'),key('cents'),
 key('stake_rev'),key('epoch'),key('expected_decision'),"ev.expires",col(2),"ev.expires",col(8),
 col(7),col(4),'ev.bound',key('prior_decision'),key('acct_revision'),key('lease_fence'),
 key('exec_fp'),key('verify_fp'),col(2),col(4),col(13),col(11),col(12),col(9),col(10),col(18),
 col(19),col(1),col(3),'ev.proofs'];
const used=new Set();
const predicate=boundSql.trim().slice(0,-1).replace(/\$(\d+)\b/g,(_,n)=>{
 assert(fields[n-1]);used.add(Number(n));return fields[n-1];
});
assert.equal(used.size,33);
assert(!predicate.includes(';')&&!/\$\d+/.test(predicate));
export const comparison=`WITH evidence AS MATERIALIZED (
 SELECT $1::jsonb AS proofs,$2::jsonb AS expected
), exact_terminal AS MATERIALIZED (
 SELECT e.*,e.proofs->2 AS last_receipt,c.service_binding AS bound,
   to_timestamp(((e.proofs->2->>6)::bigint / 1000)::double precision)
    + (((e.proofs->2->>6)::bigint % 1000)*interval '1 millisecond') AS expires
 FROM evidence e JOIN private.strata_direct_review_custody_v1 c
  ON c.id=(e.proofs->2->>2)::uuid AND c.account_id=e.expected->>'account'
   AND c.owner_user_id=(e.expected->>'subject')::uuid
 WHERE jsonb_array_length(e.proofs)=3 AND c.revoked_at IS NULL AND c.valid_until>clock_timestamp()
), checked AS MATERIALIZED (
 SELECT check_result.* FROM exact_terminal ev CROSS JOIN LATERAL (
${predicate}
 ) AS check_result
)
SELECT (count(*)=1 AND bool_and(historical_match AND authority='NONE') IS TRUE) AS matched,
 'NONE'::text AS authority FROM checked`;
assert(!/\b(?:INSERT|UPDATE|DELETE|SET|GRANT|DROP|COMMIT|CALL|EXECUTE)\b/i.test(comparison.replace(/^\s*--.*$/gm,'')));
