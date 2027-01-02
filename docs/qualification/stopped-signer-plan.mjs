// Offline managed-operator SQL. The signer has no permission to call the
// binder. The operator verifies the signature before claiming the receipt and
// again after independent readback. No network, login or approval in this file.
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

const check=ok=>{if(!ok)throw Error('stopped_signer_plan_refused')};
const hash=s=>createHash('sha256').update(s).digest('hex');
const sqlHash=s=>"encode(sha256(convert_to(("+s+")::text,'UTF8')),'hex')";
const path=p=>fileURLToPath(new URL(p,import.meta.url));
const pin=(p,digest)=>{
 const contents=readFileSync(path(p),'utf8');
 check(hash(contents)===digest);
 return contents;
};
// Read only exact reviewed SQL literals, never evaluate TypeScript or accept
// SQL from operator input. A source change requires review of these pins.
const sourceText=pin('renew-reconcile.review.ts','156665fd7c1f467bc815f8e25d579fe2954bd525d5a34a88d9af9ce75d0e39a4');
function fragment(name){
 const parts=sourceText.split('const '+name+'=`');
 check(parts.length===2);
 const end=parts[1].indexOf('`;');
 check(end>0);
 return parts[1].slice(0,end);
}
const relations=fragment('relations'),protectedRows=fragment('protectedRows');
// The offline generator is a deterministic function of seven arguments and
// the six pinned files below. Hold at most one template for the same reviewed
// request. No observations, credentials, SQL results or decisions are cached.
let preparedTemplate;
function binder(p){
 const script='../../artifacts/api-server/scripts/direct-review-plan.mjs';
 pin(script,'00110b222313255e341900ad2bd08af3a904168f488b5b5d8aab450d5c17062c');
 pin('direct-review-bind.sql','72e294d150e0f6f6d3f4c12c55be2ce9b8e052395faff1c2e4954e019d28c09a');
 pin('direct-review-renew.sql','c0bcce71909dd47db7ea23342e6508381b9419b74130f2cf975f025b20ec6914');
 pin('direct-review-install.sql','ec0195ebbb1911fd4b67482430c553cc1c6ab0fe969568e553a55895dd09588f');
 pin('direct-rounding-custody.sql','ba264a5cfcca6e18347d033d851350c3f305eee2d9476486f5b9ffeb26a1e078');
 pin('direct-rounding-review-audit.sql','4bd25a82e0ef683e02356d65c117082206726e10e22a539813b8939a7c48529d');
 const args=[p.revision,p.source,p.next,p.until,p.old,p.previous,p.expired];
 const key=hash(JSON.stringify([args,p.account,p.deployment,p.spki,p.plan,p.scope,
   p.issuerDeployment,p.issuerRevision,p.issuerSource,p.publicDigest]));
 // Always check every source pin above, even when the template was prepared.
 // A consume can reuse the preceding request. Only its immediate, matching
 // readback may reuse the template once more. Never persist it on disk.
 const prior=preparedTemplate;
 preparedTemplate=undefined;
 if(prior&&prior.key===key&&prior.forAction===p.action){
   check(hash(prior.body)===prior.digest);
   if(p.action==='consume')preparedTemplate={...prior,forAction:'readback'};
   return prior.body;
 }
 const sql=execFileSync(process.execPath,[path(script),'renew',...args],
   {encoding:'utf8',env:{},timeout:2000,stdio:['ignore','pipe','ignore']});
 check(sql.match(/^BEGIN;$/gm)?.length===1&&sql.match(/^COMMIT;$/gm)?.length===1&&
   sql.includes('custody_renewal_not_stopped')&&sql.includes('custody_replacement_unverified'));
 const body=sql.replace(/^BEGIN;$/m,'').replace(/^COMMIT;$/m,'');
 if(p.action==='request')preparedTemplate={key,body,digest:hash(body),forAction:'consume'};
 return body;
}

// Additional ABA guard, not a substitute for signed history. Bind all rows
// feeding the account's history, including client-ID joins and cancellations.
// The final pass runs under the original nonwaiting table locks.
const clients='client_order_id IN (SELECT i.client_order_id FROM public.v13_production_intent i WHERE i.account_id=a.id)';
const archives="kind IN ('TERMINAL_ZERO_FILL_ARCHIVE_V1','TERMINAL_ZERO_FILL_EXIT_ARCHIVE_V1')";
const history=[
 ['private.strata_direct_review_custody_v1','account_id=a.id'],
 ...['intent','event','position'].map(n=>['public.v13_production_'+n,'account_id=a.id']),
 // Mirror readNeverPostedReleaseHistory and readRetainedZeroFillOrders.
 // Avoid aggregating every periodic reconciliation or market sample.
 ['public.v13_production_observation',`account_id=a.id
   AND kind IN ('PROVEN_NOT_POSTED','POST_ATTEMPT','POST_UNCERTAIN','CANCEL_ATTEMPT')
   AND payload->>'id' IN (SELECT i.id FROM public.v13_production_intent i
     WHERE i.account_id=a.id AND i.state='BLOCKED' AND i.kind IN ('ENTRY','EXIT'))`],
 ['public.v13_production_observation','account_id=a.id AND '+archives],
 ['public.v13_production_observation',`account_id=a.id AND id IN
   (SELECT r.payload->>'sourceObservationId' FROM public.v13_production_observation r
    WHERE r.account_id=a.id AND r.${archives})`],
 ['private.strata_emergency_exit_reservations','execution_account_id=a.id OR '+clients],
 ['private.strata_protective_exit_local_no_send',clients+` OR reservation_id IN
   (SELECT r.reservation_id FROM private.strata_emergency_exit_reservations r WHERE r.execution_account_id=a.id)`],
 ...['exit_discharge','settlement_receipt'].map(n=>['private.strata_economic_'+n,'execution_account_id=a.id']),
 ...['exit_discharge_cancel','settlement_cancel'].map(n=>['private.strata_economic_'+n,'owner_user_id=a.owner_user_id']),
 ['private.strata_owner_arm_attempt','execution_account_id=a.id'],
 ['private.strata_direct_rounding_authority','account_id=a.id']
].map(([table,where])=>`(SELECT ${sqlHash("coalesce(string_agg(tableoid::text||'/'||xmin::text||'/'||ctid::text,',' ORDER BY tableoid,ctid),'')")}
 FROM ${table} WHERE ${where})`).join(',\n');

// Validate the complete, pinned consent expression exactly once against its
// original slot. The outer inventory still requires the exact expired target.
// A distinct origin is eligible only through completed, immutable handoffs.
// The consumed rows record prior operator decisions. They cannot authorize
// the new handoff, which still requires fresh proof and explicit confirmation.
function linkedTerms(p){
 const terms=fragment('renewalTerms');
 return `/* begin stopped consent */
EXISTS (
 WITH target AS (SELECT c.*),
 chain AS (
   SELECT h.*, lag(h.id) OVER seq AS prev_id, lag(h.revoked_at) OVER seq AS prev_end,
     lag(h.valid_until) OVER seq AS prev_deadline,
     lag(h.service_binding) OVER seq AS prev_binding,
     row_number() OVER seq AS step, count(*) OVER () AS total,
     count(*) OVER (PARTITION BY h.configured_at) AS ties
   FROM target t JOIN private.strata_direct_review_custody_v1 h ON h.account_id=t.account_id
   WHERE h.configured_at >= (SELECT first_slot.configured_at
     FROM private.strata_direct_review_custody_v1 first_slot
     WHERE first_slot.id::text=cr.evidence->>'custody' AND first_slot.account_id=t.account_id)
   WINDOW seq AS (ORDER BY h.configured_at,h.id)
 ), proven AS (
   SELECT h.*, q.epoch AS link_epoch, lag(q.epoch) OVER (ORDER BY h.step) AS prev_epoch,
     (q.account=h.account_id AND q.owner_id=h.owner_user_id AND q.old_id=h.prev_id
       AND q.next_id=h.id AND q.valid_until=h.valid_until
       AND q.revision=h.service_binding->>'issuerRevision' AND q.policy=p.policy_hash
       AND q.stake_revision=st.revision AND q.stake_cents=st.configured_stake_cents
       AND q.epoch>0 AND q.epoch<a.owner_control_epoch
       AND floor(extract(epoch FROM b.created_at)*1000)<=pr.created_ms
       AND pr.account=q.account AND pr.owner_id=q.owner_id AND pr.epoch=q.epoch
       AND pr.policy=q.policy AND pr.stake_revision=q.stake_revision AND pr.stake_cents=q.stake_cents
       AND pr.plan=q.plan AND pr.scope=q.scope
       AND rd.ready_ms BETWEEN pr.created_ms AND q.created_ms
       AND q.created_ms-pr.created_ms BETWEEN 0 AND 20000
       AND q.created_ms>=floor(extract(epoch FROM h.prev_deadline)*1000)
       AND o.observed_ms BETWEEN q.created_ms AND k.claimed_ms
       AND o.signature ~ '^[a-f0-9]{128}$'
       AND z.decided_ms BETWEEN k.claimed_ms AND q.created_ms+5000
       AND floor(extract(epoch FROM h.configured_at)*1000) BETWEEN z.decided_ms AND q.created_ms+5000
       AND (h.prev_binding->>'issuerRevision'<>q.revision OR
            h.prev_binding->>'issuerSourceDigest'=h.service_binding->>'issuerSourceDigest')) IS TRUE AS linked
   FROM chain h
   LEFT JOIN private.stopped_signer_request_v1 q ON h.step>1 AND q.next_id=h.id AND q.deployment<>'${p.deployment}'::uuid
   LEFT JOIN private.stopped_signer_boot_v1 b USING(deployment,revision,spki)
   LEFT JOIN private.stopped_prepare_v1 pr USING(deployment,revision,spki)
   LEFT JOIN private.stopped_prepare_ready_v1 rd ON rd.deployment=q.deployment AND rd.plan=q.plan AND rd.scope=q.scope
   LEFT JOIN private.stopped_signer_observation_v1 o ON o.nonce=q.nonce
   LEFT JOIN private.stopped_signer_claim_v1 k ON k.nonce=q.nonce
   LEFT JOIN private.stopped_signer_consumed_v1 z ON z.nonce=q.nonce
 )
 SELECT 1 FROM target t JOIN private.strata_direct_review_custody_v1 c ON c.account_id=t.account_id
 WHERE t.revoked_at IS NULL AND t.valid_until<=clock_timestamp()
   AND (c.id=t.id OR (cr.evidence?'stakeRevision' AND c.id::text=cr.evidence->>'custody'
   AND EXISTS(SELECT FROM proven start_slot WHERE start_slot.step=1 AND start_slot.id=c.id)
   AND NOT EXISTS(SELECT FROM proven h WHERE (
     h.ties=1 AND h.owner_user_id=t.owner_user_id
     AND h.financial_account_id=t.financial_account_id AND h.provider_connection_id=t.provider_connection_id
     AND h.execution_fingerprint=t.execution_fingerprint AND h.verification_fingerprint=t.verification_fingerprint
     AND h.service_binding-ARRAY['issuerRevision','issuerSourceDigest']=
          t.service_binding-ARRAY['issuerRevision','issuerSourceDigest']
     AND h.service_binding->>'issuerRevision' ~ '^[0-9a-f]{40}$'
     AND h.service_binding->>'issuerSourceDigest' ~ '^[0-9a-f]{64}$'
     AND h.valid_until>h.configured_at
     AND ((h.step=h.total AND h.id=t.id AND h.revoked_at IS NULL)
       OR (h.step<h.total AND h.revoked_at>=h.valid_until))
     AND (h.step=1 OR (h.linked AND h.prev_end=h.configured_at
       AND (h.step=2 OR h.link_epoch>h.prev_epoch)))
   ) IS NOT TRUE)))
   AND (${terms})
)
/* end stopped consent */`;
}

// Only the managed stopped signer may recognize a terminal peer. The older
// observer keeps its original all-released rule. Reuse the held installer's
// complete, pinned idle checks (including economic discharge), never just a
// state label. The separate target predicate still demands a released lease.
const allReleased=`NOT EXISTS(SELECT FROM private.kalshi_account_worker_lease
    WHERE state IS DISTINCT FROM 'released' OR arm_requested IS DISTINCT FROM false OR account_kill IS DISTINCT FROM false)`;
const held=pin('held-cash-candidate/heldTarget.fragment.sql','c154fccbae81177d6701f6eff308bb0dc3d0cbb7bcb5363a98bcc0694f90c21d');
const idle=held.split('FROM (select clock_timestamp() as checked, ')[1]?.split(') readiness)')[0];
check(idle?.startsWith('NOT EXISTS (SELECT FROM private.kalshi_account_worker_lease') &&
 idle.endsWith(' AS withdrawals_idle')&&!idle.includes(';'));
const terminalPeers=`(
  (SELECT workers_idle AND starts_idle AND capital_idle AND intents_idle
       AND protective_idle AND withdrawals_idle FROM (SELECT ${idle}) ready) IS TRUE
  AND NOT EXISTS(SELECT FROM public.v13_production_account f
    WHERE f.execution_enabled IS DISTINCT FROM false OR f.kill_switch IS DISTINCT FROM true)
  AND NOT EXISTS(SELECT FROM private.kalshi_account_worker_lease l
    LEFT JOIN public.v13_production_account f ON f.id=l.execution_account_id AND f.owner_user_id=l.owner_user_id
    WHERE f.id IS NULL OR l.fencing_token IS NULL OR l.fencing_token<=0
      OR l.released_at IS NULL OR NOT isfinite(l.released_at) OR l.released_at>statement_timestamp()
      OR (l.state='killed' AND (f.id=a.id OR f.owner_user_id=a.owner_user_id)))
  AND NOT EXISTS(SELECT FROM private.kalshi_owner_topups WHERE state='active')
  AND NOT EXISTS(SELECT FROM private.kalshi_owner_shard_allocations WHERE state IN ('prepared','attempted','uncertain'))
  AND NOT EXISTS(SELECT FROM private.kalshi_owner_pilot_transfers WHERE state IN ('prepared','attempted','uncertain'))
)`;
const stoppedFleet=`(${allReleased} OR ${terminalPeers})`;

// Bind every lease, including the target, and the full independent account
// roster even when a disabled account has never acquired a lease. A missing,
// replaced or restored row changes the scope. No peer identifiers leave SQL.
// The target account itself has its own before and expected-after projection.
const roster=sqlHash(`jsonb_build_array('STOPPED_ROSTER_V1',
 (SELECT jsonb_agg(jsonb_build_array(f.tableoid::text,f.xmin::text,f.ctid::text,to_jsonb(f)) ORDER BY f.id)
  FROM public.v13_production_account f WHERE f.id<>a.id),
 (SELECT jsonb_agg(jsonb_build_array(l.tableoid::text,l.xmin::text,l.ctid::text,to_jsonb(l)) ORDER BY l.execution_account_id)
  FROM private.kalshi_account_worker_lease l))`);

function inventory(p){
 const raw=fragment('inventory');
 // Retain the original credential, policy, flatness, role and expiry checks.
 const parts=raw.split('${relations}');
 check(parts.length===2 && parts[1].split(allReleased).length===2);
 const predicates=parts[1].replace(allReleased,()=>stoppedFleet)
   .replace('${renewalTerms}',()=>linkedTerms(p))
   .replace(/\$\{digestSql\('([^']+)'\)\}/g,(_,s)=>sqlHash(s))
   .replace('$1::uuid',"'"+p.old+"'::uuid").replace('$2::timestamptz',"'"+p.expired+"'::timestamptz")
   .replace('$3',"'"+p.previous+"'");
 check(!predicates.includes('${')&&!/\$[0-9]/.test(predicates));
 const scope=`jsonb_build_array(to_jsonb(a),a.xmin::text,a.ctid::text,w.xmin::text,w.ctid::text,p.xmin::text,
 st.xmin::text,cr.xmin::text,c.xmin::text,e.xmin::text,v.xmin::text,fa.xmin::text,pc.xmin::text,
 u.email_confirmed_at,u.banned_until,to_jsonb(c),${protectedRows},${history},${roster})`;
 const expected="to_jsonb(a)||jsonb_build_object('execution_enabled',false,'kill_switch',true,'owner_control_epoch',a.owner_control_epoch+1,'revision',a.revision+1)";
 return `SELECT a.id AS account,a.owner_user_id AS owner_id,a.owner_control_epoch AS epoch,p.policy_hash AS policy,
 st.revision AS stake_revision,st.configured_stake_cents AS stake_cents,
 a.execution_enabled AS prior_enabled,a.kill_switch AS prior_kill,${sqlHash(scope)} AS scope,
 ${sqlHash(protectedRows)} AS preserved,${sqlHash(expected)} AS expected,${roster} AS roster
 ${relations}${predicates}`;
}

const matches=re=>value=>typeof value==='string'&&re.test(value);
const uuid=matches(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);
const digest=matches(/^[a-f0-9]{64}$/);
const time=v=>matches(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/)(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
const now='floor(extract(epoch FROM clock_timestamp())*1000)::bigint';
export function planSql(input){
 const p=Object.freeze({...input});
 const {action,account,revision,source,deployment,spki,old,previous,expired,next,until,plan,nonce,signature,claimant}=p;
 const preview=action==='preview',request=action==='request',consume=action==='consume',readback=action==='readback';
 check(preview||request||consume||readback);
 check(matches(/^strata-account-[a-f0-9]{24}$/)(account)&&matches(/^[a-f0-9]{40}$/)(revision)&&
   digest(source)&&uuid(deployment)&&matches(/^302a300506032b6570032100[a-f0-9]{64}$/)(spki)&&
   uuid(old)&&digest(previous)&&time(expired)&&uuid(next)&&old!==next&&time(until)&&expired<until);
 if(!preview)check(digest(plan));
 if(consume||readback)check(uuid(nonce)&&matches(/^[a-f0-9]{128}$/)(signature)&&digest(claimant));
 const body=binder(p);
 const binding=hash(JSON.stringify(['STRATA_STOPPED_SIGNER_PLAN_V1',account,revision,source,deployment,spki,old,previous,expired,next,until,hash(body)]));
 const boot=`SELECT 1 FROM private.stopped_signer_boot_v1 b WHERE b.deployment='${deployment}' AND b.revision='${revision}'
   AND b.spki='${spki}' AND b.created_at<=clock_timestamp()
   ${readback?'':"AND b.created_at>=clock_timestamp()-interval '30 minutes'"}`;
 const header=`BEGIN ISOLATION LEVEL READ COMMITTED, READ ${preview||readback?'ONLY':'WRITE'};
 SET LOCAL search_path=pg_catalog;
 SET LOCAL row_security=off;
 SET LOCAL timezone='UTC';
 SET LOCAL lock_timeout='250ms';
 SET LOCAL statement_timeout='1100ms';
 SET LOCAL transaction_timeout='1800ms';
 SET LOCAL strata.direct_review_account='${account}';
 DO $operator$ BEGIN
   IF ((${fragment('authorized')}) AND NOT pg_is_in_recovery() AND EXISTS(${boot})
      AND '${until}'::timestamptz>clock_timestamp()) IS NOT TRUE
   THEN RAISE EXCEPTION 'managed_review_required'; END IF;
   ${preview||readback?'':`IF NOT pg_try_advisory_xact_lock(72521347) OR
     NOT pg_try_advisory_xact_lock(hashtextextended('strata:owner-review-install:v1',0))
    THEN RAISE EXCEPTION 'concurrent_renewal'; END IF;`}
 END $operator$;`;
 const selected=`SELECT s.*, ${sqlHash("s.scope||'"+binding+"'")} AS plan FROM (${inventory(p)}) s`;
 if(preview)return `${header}
 SELECT account,'${revision}' AS revision,'${deployment}' AS deployment,plan,scope,epoch::text,policy,
 stake_revision::text AS "stakeRevision",stake_cents::text AS "stakeCents",'${until}' AS "validUntil"
 FROM (${selected}) t;
 ROLLBACK;`;
 if(request)return `${header}
 INSERT INTO private.stopped_signer_request_v1
   (plan,revision,deployment,spki,account,owner_id,epoch,policy,stake_revision,stake_cents,scope,old_id,next_id,valid_until)
 SELECT plan,'${revision}','${deployment}','${spki}',account,owner_id,epoch,policy,stake_revision,stake_cents,
   scope,'${old}','${next}','${until}' FROM (${selected}) t WHERE plan='${plan}'
 RETURNING nonce::text,plan,revision,deployment::text,scope,created_ms::text AS "createdMs";
 COMMIT;`;
 // Match the exact evidence independently verified at claim time, including
 // the durable claimant. A failed consumption never frees a claim.
 const joined=`FROM private.stopped_signer_request_v1 q
 JOIN private.stopped_signer_observation_v1 o ON o.nonce=q.nonce
 JOIN private.stopped_signer_claim_v1 k ON k.nonce=q.nonce`;
 const match=`q.nonce='${nonce}' AND q.deployment='${deployment}' AND q.revision='${revision}'
   AND q.account='${account}' AND q.old_id='${old}' AND q.next_id='${next}' AND q.valid_until='${until}'
   AND q.spki='${spki}' AND q.plan='${plan}' AND ${sqlHash("q.scope||'"+binding+"'")}=q.plan
   AND k.claimant='${claimant}' AND o.signature='${signature}'
   AND o.observed_ms BETWEEN q.created_ms AND k.claimed_ms AND k.claimed_ms-q.created_ms BETWEEN 0 AND 5000`;
 const confirmed=`SELECT q.nonce::text,q.plan,q.revision,q.deployment::text,q.scope,q.created_ms::text AS "createdMs",
 o.observed_ms::text AS observed,o.history,o.snapshot,o.signature,k.claimant
 ${joined}
 JOIN private.stopped_signer_consumed_v1 z ON z.nonce=q.nonce
 JOIN private.strata_direct_review_custody_v1 old_slot ON old_slot.id=q.old_id
 JOIN private.strata_direct_review_custody_v1 new_slot ON new_slot.id=q.next_id
 JOIN (SELECT a.id,a.owner_user_id,${sqlHash('to_jsonb(a)')} AS projection,${sqlHash(protectedRows)} AS preserved
       ${relations} WHERE a.kill_switch AND NOT a.execution_enabled AND w.state='released'
       AND NOT w.arm_requested AND NOT w.account_kill) live ON live.id=q.account AND live.owner_user_id=q.owner_id
 WHERE ${match} AND z.decided_ms BETWEEN k.claimed_ms AND q.created_ms+5000
   AND old_slot.revoked_at=new_slot.configured_at AND old_slot.account_id=q.account AND new_slot.account_id=q.account
   AND old_slot.owner_user_id=q.owner_id AND new_slot.owner_user_id=q.owner_id AND new_slot.revoked_at IS NULL
   AND old_slot.valid_until='${expired}' AND ${sqlHash('old_slot.service_binding')}='${previous}'
   AND new_slot.valid_until=q.valid_until AND new_slot.valid_until>clock_timestamp()
   AND new_slot.service_binding->>'issuerRevision'=q.revision AND new_slot.service_binding->>'issuerSourceDigest'='${source}'
   AND live.projection=z.account_projection AND live.preserved=z.preserved`;
 if(readback)return `${header}
 SELECT 'CONFIRMED_STOPPED' AS kind,r.* FROM (${confirmed}) r;
 ROLLBACK;`;
 return `${header}
 ${fragment('locks')};
 LOCK TABLE private.stopped_prepare_v1,private.stopped_prepare_ready_v1,
   private.stopped_signer_boot_v1,private.stopped_signer_request_v1,private.stopped_signer_observation_v1,
   private.stopped_signer_claim_v1,private.stopped_signer_consumed_v1 IN SHARE ROW EXCLUSIVE MODE NOWAIT;
 DO $apply$ DECLARE candidate record; BEGIN
   PERFORM 1 FROM private.strata_runtime_auth_user_v1 u JOIN private.stopped_signer_request_v1 q ON u.id=q.owner_id
     WHERE q.nonce='${nonce}' FOR SHARE OF u NOWAIT;
   IF NOT FOUND THEN RAISE EXCEPTION 'owner_lock_failed'; END IF;
   SELECT s.*,q.created_ms INTO STRICT candidate
     ${joined} JOIN (${selected}) s ON s.plan=q.plan AND s.scope=q.scope AND s.account=q.account
      AND s.owner_id=q.owner_id AND s.epoch=q.epoch AND s.policy=q.policy
      AND s.stake_revision=q.stake_revision AND s.stake_cents=q.stake_cents
     WHERE ${match} AND ${now}-q.created_ms BETWEEN 0 AND 5000 AND k.claimed_ms<=${now};
   PERFORM set_config('strata.stopped_roster',candidate.roster,true);
   INSERT INTO private.stopped_signer_consumed_v1(nonce,account_projection,preserved)
     VALUES ('${nonce}',candidate.expected,candidate.preserved);
   UPDATE public.v13_production_account
      SET execution_enabled=false,kill_switch=true,revision=revision+1,owner_control_epoch=owner_control_epoch+1
     WHERE id=candidate.account AND owner_user_id=candidate.owner_id AND execution_enabled=candidate.prior_enabled
       AND kill_switch=candidate.prior_kill AND ${now}-candidate.created_ms BETWEEN 0 AND 5000;
   IF NOT FOUND THEN RAISE EXCEPTION 'stopped_scope_changed'; END IF;
 END $apply$;
 ${body}
 SET CONSTRAINTS ALL IMMEDIATE;
 DO $final$ DECLARE started bigint; BEGIN
   SELECT r."createdMs"::bigint INTO STRICT started FROM (${confirmed}) r;
   IF NOT EXISTS(SELECT FROM public.v13_production_account a WHERE a.id='${account}'
       AND ${roster}=current_setting('strata.stopped_roster')
       AND ${stoppedFleet})
   THEN RAISE EXCEPTION 'stopped_roster_changed'; END IF;
   IF (${now}-started BETWEEN 0 AND 5000) IS NOT TRUE THEN RAISE EXCEPTION 'signed_scope_expired'; END IF;
 END $final$;
 COMMIT;`;
}
