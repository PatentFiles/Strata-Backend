import type { Pool } from 'pg';
import { readerDb } from './probeConnection';

// Pinned to readerGapRecovery.review-only.sql. An absent or edited contract
// must fail closed before the private host can enable the optional operation.
const bodyPin = '9e30b6c553c1557bcacede4755ae95ac4dcda335e62fbde9a99322a96af407fc';
const stampPin = '5ba312634c8617bf0a94fa53d15180e48118eb6ab0424b0e4e49d9f884083555';
export async function recoveryCatalog(pool: Pool) {
  const result = await pool.query(`
   SELECT f.oid='private.reader_gap_recovery_guard_v1(text,uuid,text,text,text,text,timestamptz,text,text,text,uuid,text)'::regprocedure
     AND current_user='strata_private_market_reader_runtime_v1' AND session_user=current_user
     AND r.rolname='strata_reader_host_definer_v1' AND NOT (r.rolcanlogin OR r.rolinherit OR r.rolsuper OR r.rolbypassrls)
     AND f.prosecdef AND f.provolatile='v' AND f.prokind='f' AND f.proargdefaults IS NULL
     AND f.proconfig=ARRAY['search_path=pg_catalog','row_security=on']
     AND encode(sha256(convert_to(f.prosrc,'UTF8')),'hex')=$1
     AND has_function_privilege(f.oid,'EXECUTE')
     AND NOT EXISTS (SELECT FROM aclexplode(coalesce(f.proacl,acldefault('f',r.oid))) a
         WHERE a.grantee NOT IN (r.oid,current_user::regrole::oid))
     AND EXISTS (SELECT FROM pg_trigger z JOIN pg_proc a ON z.tgfoid=a.oid
          WHERE z.tgrelid='private.strata_reader_recovery_review_v1'::regclass AND z.tgenabled='O'
            AND z.tgqual IS NULL AND z.tgtype=7 AND z.tgname='stamp_review'
            AND a.oid='private.stamp_reader_gap_review_v1()'::regprocedure AND NOT a.prosecdef
            AND a.proconfig=ARRAY['search_path=pg_catalog','row_security=on']
            AND encode(sha256(convert_to(a.prosrc,'UTF8')),'hex')=$2)
     AND (SELECT count(*)=3 AND bool_and(t.relrowsecurity AND t.relforcerowsecurity
       AND t.relowner NOT IN (r.oid,current_user::regrole::oid)
       AND NOT has_table_privilege(t.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
       AND NOT has_any_column_privilege(t.oid,'SELECT,UPDATE,INSERT,REFERENCES')
       AND NOT has_table_privilege(r.oid,t.oid,'UPDATE,DELETE,TRUNCATE,TRIGGER')
       AND NOT has_any_column_privilege(r.oid,t.oid,'UPDATE')
       AND NOT EXISTS (SELECT FROM pg_attribute col WHERE col.attrelid=t.oid AND col.attnum>0
          AND NOT col.attisdropped AND has_column_privilege(r.oid,t.oid,col.attnum,'INSERT')
          AND NOT ((t.relname='strata_reader_recovery_claim_v1'
             AND col.attname IN ('request_ref','event_id','grant_digest','consumed_at')) OR
            (t.relname='strata_reader_recovery_event_v1'
             AND col.attname IN ('request_ref','target_digest','registration_revision','spent_at','expires_at'))))
       AND NOT EXISTS (SELECT FROM aclexplode(coalesce(t.relacl,acldefault('r',t.relowner))) acl
          WHERE acl.grantee NOT IN (r.oid,t.relowner) AND acl.privilege_type IN
            ('INSERT','UPDATE','DELETE','TRUNCATE','TRIGGER'))
       AND (SELECT count(*)=2 AND bool_and(z.tgenabled='O' AND z.tgqual IS NULL
          AND z.tgfoid='private.reject_reader_host_rewrite_v1()'::regprocedure
          AND ((z.tgname='immutable_evidence' AND z.tgtype=27)
            OR (z.tgname='retain_evidence' AND z.tgtype=34)))
         FROM pg_trigger z WHERE z.tgrelid=t.oid AND NOT z.tgisinternal
            AND NOT (t.relname='strata_reader_recovery_review_v1' AND z.tgname='stamp_review')))
      FROM pg_class t WHERE t.relnamespace=f.pronamespace AND t.relname IN
        ('strata_reader_recovery_event_v1','strata_reader_recovery_review_v1','strata_reader_recovery_claim_v1')) AS ok
   FROM pg_proc f JOIN pg_roles r ON r.oid=f.proowner
   WHERE f.pronamespace='private'::regnamespace AND f.proname='reader_gap_recovery_guard_v1'`,
    [bodyPin,stampPin]);
  return result.rows.length === 1 && result.rows[0]?.ok === true;
}

export type Gap = Readonly<{
  id: string; ticker: string; revision: string; fingerprint: string; target: string;
  eventId: string; until: number; sessionUntil: number;
}>;

const guardSql = `SELECT * FROM private.reader_gap_recovery_guard_v1(
        $1::text,$2::uuid,$3::text,$4::text,$5::text,$6::text,$7::timestamptz,
        $8::text,$9::text,$10::text,$11::uuid,$12::text)`;
export async function recordGap(pool: Pool, gap: Omit<Gap,'eventId'>, ownerId: string, sessionDigest: string,
  releaseSha: string, issuerBinding: string, signal: AbortSignal): Promise<Gap|null> {
  if(signal.aborted || gap.until <= Date.now())return null;
  const result = await readerDb(pool).query(guardSql,
    [gap.id,ownerId,sessionDigest,releaseSha,gap.ticker,issuerBinding,new Date(gap.sessionUntil),
      gap.fingerprint,gap.revision,gap.target,null,null]);
  const row=result.rows[0];
  if(signal.aborted || result.rows.length!==1 || typeof row?.receipt!=='string' ||
     !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(row.receipt) ||
     !(row.deadline instanceof Date))return null;
  const until = Math.min(gap.until, row.deadline.getTime());
  return Number.isSafeInteger(until) && until>Date.now()
    ? Object.freeze({...gap,eventId:row.receipt,until}) : null;
}

// One session cannot choose between different account targets. Even a
// duplicate observation makes that session ineligible until both expire.
export function gapLocators(){
  const items = new Map<string, {until:number; gap?:Gap}>();
  let closed=false;
  return {
    remember(session:string,gap:Gap){
      const now=Date.now();
      if(closed||gap.until<=now)return;
      for(const [k,v] of items)if(v.until<=now)items.delete(k);
      const old=items.get(session);
      if(old)items.set(session,{until:Math.max(old.until,gap.until)});
      else if(items.size<64)items.set(session,{until:gap.until,gap});
    },
    get(session:string){
      const item=items.get(session);
      return item&&item.until>Date.now()?item.gap:undefined;
    },
    take(session:string,gap:Gap){
      return !closed && items.get(session)?.gap===gap && gap.until>Date.now() && items.delete(session);
    },
    clear(){closed=true;items.clear()},
  };
}

// In-process locator only. The new independently reviewed row and the old admission
// are checked in PostgreSQL on every use. Never store a credential or request.
export function recoveryClaim(pool: Pool, gap: Gap, ownerId: string, sessionDigest: string,
  releaseSha: string, issuerBinding: string, signal: AbortSignal) {
  let consumed: string | undefined;
  let until = gap.until;
  let attempted = false;
  async function check(first: boolean) {
    if (signal.aborted || Date.now() >= until || (first ? attempted : !consumed)) return false;
    attempted = true; // A lost response cannot retry or infer a successful claim.
    const result = await readerDb(pool).query(
      guardSql,
      [gap.id,ownerId,sessionDigest,releaseSha,gap.ticker,issuerBinding,new Date(gap.sessionUntil),
        gap.fingerprint,gap.revision,gap.target,gap.eventId,first ? null : consumed]);
    const row=result.rows[0];
    if (result.rows.length!==1 || typeof row?.receipt!=='string' || !/^[a-f0-9]{64}$/.test(row.receipt)
      || !(row.deadline instanceof Date) || !Number.isSafeInteger(row.deadline.getTime())
      || (!first && consumed!==row.receipt)) return false;
    until=Math.min(until,row.deadline.getTime());
    if (signal.aborted || Date.now()>=until) return false;
    consumed=row.receipt;
    return true;
  }
  return { consume:()=>check(true), current:()=>check(false), deadline:()=>until };
}
