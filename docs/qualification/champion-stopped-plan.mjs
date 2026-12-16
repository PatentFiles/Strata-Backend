// Offline renderer. No connections, no boot hook, and no stand-alone account command.
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';

const sql=name=>readFileSync(new URL(name,import.meta.url),'utf8').replaceAll('\r\n','\n');
const installedSha='8e488b42fd7e5b6b85415633665645b21ac999d1fb8763c9aae2ddd70d560686';
const select=sql('champion-stopped-inventory.sql').split('-- query begins\n')[1].split('-- query ends')[0].trim().replace(/;$/,'');
const installer=sql('champion-v2-install.sql');
const anchor='-- This is a positive result per account, not access to economic history.';
const hash=s=>createHash('sha256').update(s).digest('hex');

// Compare exact account records, including all columns unknown to this version.
// Only the two off bits and stale-request counters may differ. Leases, terms,
// prior decisions and pending/history rows must remain byte-equivalent as JSONB.
const fingerprint=expected=>`encode(sha256(convert_to(jsonb_build_array(
 (SELECT jsonb_agg(${expected?`CASE WHEN a.execution_enabled THEN to_jsonb(a)||jsonb_build_object(
    'kill_switch',true,'execution_enabled',false,'revision',a.revision+1,'owner_control_epoch',a.owner_control_epoch+1)
    ELSE to_jsonb(a) END`:'to_jsonb(a)'} ORDER BY a.id COLLATE "C") FROM public.v13_production_account a),
 (SELECT jsonb_agg(to_jsonb(w) ORDER BY w.execution_account_id COLLATE "C") FROM private.kalshi_account_worker_lease w),
 (SELECT jsonb_agg(to_jsonb(p) ORDER BY p.id COLLATE "C") FROM public.v13_live_money_policy p),
 (SELECT jsonb_agg(to_jsonb(r) ORDER BY r.request_id) FROM private.strata_owner_arm_attempt r),
 (SELECT jsonb_agg(to_jsonb(d) ORDER BY to_jsonb(d)) FROM private.strata_direct_rounding_authority d),
 (SELECT jsonb_agg(to_jsonb(s) ORDER BY s.id) FROM private.strata_direct_review_custody_v1 s)
 )::text,'UTF8')),'hex')`;

export function compose(inventory,affected){
 if(typeof inventory!=='string'||!/^[0-9a-f]{64}$/.test(inventory)||typeof affected!=='string'||!(/^[1-9][0-9]{0,6}$/).test(affected))
   throw Error('expected_exact_inventory_and_positive_count');
 if(hash(installer)!==installedSha||installer.split(anchor).length!==2||
    hash(select)!=='418629bf39e564290e41ea738a78493da77e0c82b56a7cf3ef0f883b3aa067e8'||select.includes(';'))throw Error('unreviewed_sql');
 const guard=`-- One-time operator correction for the explicitly inspected stopped cohort.
-- No account is treated as having submitted a STOP or made a policy decision.
LOCK TABLE private.strata_direct_rounding_authority,private.strata_direct_review_custody_v1,
 private.kalshi_owner_topups,private.strata_manual_profit_withdrawals,
 private.kalshi_owner_shard_allocations,private.kalshi_owner_pilot_transfers,
 private.strata_auto_withdrawal_maintenance IN SHARE ROW EXCLUSIVE MODE;
DO $stopped$
DECLARE observed record; changed bigint; prior text; expected text; actual text;
BEGIN
 IF session_user<>'postgres' OR current_user<>session_user OR current_database()<>'postgres'
    OR current_setting('transaction_isolation')<>'read committed'
    OR current_setting('row_security')<>'off' OR current_setting('role')<>'none'
    OR NOT EXISTS(SELECT FROM pg_roles WHERE rolname=session_user AND rolcreaterole AND NOT rolsuper)
    THEN RAISE EXCEPTION 'stopped_installer_session_required'; END IF;
 SELECT * INTO STRICT observed FROM (
${select}
 ) checked;
 IF observed.eligible IS NOT TRUE OR observed.inventory IS DISTINCT FROM '${inventory}'
    OR observed.affected IS DISTINCT FROM ${affected}
    THEN RAISE EXCEPTION 'stopped_inventory_changed_or_ineligible'; END IF;
 SELECT ${fingerprint(false)},${fingerprint(true)} INTO prior,expected;
 UPDATE public.v13_production_account
    SET execution_enabled=false,kill_switch=true,revision=revision+1,owner_control_epoch=owner_control_epoch+1
    WHERE execution_enabled IS TRUE AND kill_switch IS FALSE;
 GET DIAGNOSTICS changed=ROW_COUNT;
 SELECT ${fingerprint(false)} INTO actual;
 IF changed<>observed.affected OR actual IS DISTINCT FROM expected OR prior IS NOT DISTINCT FROM actual
    THEN RAISE EXCEPTION 'stopped_reconciliation_delta_invalid'; END IF;
 CREATE TABLE private.strata_champion_repair_v1(
   singleton boolean PRIMARY KEY CHECK(singleton), installed_at timestamptz NOT NULL,
   operator_name name NOT NULL, inventory_hash text NOT NULL, affected bigint NOT NULL CHECK(affected>0),
   before_hash text NOT NULL, after_hash text NOT NULL, installer_hash text NOT NULL);
 ALTER TABLE private.strata_champion_repair_v1 ENABLE ROW LEVEL SECURITY;
 REVOKE ALL ON private.strata_champion_repair_v1 FROM PUBLIC,anon,authenticated,service_role,
   strata_api_runtime,strata_direct_review_service,strata_direct_review_writer;
 INSERT INTO private.strata_champion_repair_v1 VALUES(true,clock_timestamp(),session_user,
   observed.inventory,changed,prior,actual,'${installedSha}');
END $stopped$;
`;
 // No original statement is removed, replaced or skipped. The original target
 // and locks precede the correction, and every baseline check still runs.
 const tail=`CREATE FUNCTION private.strata_champion_repair_immutable() RETURNS trigger LANGUAGE plpgsql
 SECURITY INVOKER SET search_path=pg_catalog AS $immutable$
 BEGIN RAISE EXCEPTION 'immutable_champion_repair'; END $immutable$;
REVOKE ALL ON FUNCTION private.strata_champion_repair_immutable() FROM PUBLIC,anon,authenticated,service_role,
 strata_api_runtime,strata_direct_review_service,strata_direct_review_writer;
CREATE TRIGGER immutable_champion_repair BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE
 ON private.strata_champion_repair_v1 FOR EACH STATEMENT EXECUTE FUNCTION private.strata_champion_repair_immutable();
SET CONSTRAINTS ALL IMMEDIATE;
DO $proof$
BEGIN
 IF NOT EXISTS(SELECT FROM private.strata_champion_repair_v1 WHERE after_hash=${fingerprint(false)})
    OR EXISTS(SELECT FROM private.strata_class_review_v2)
    OR EXISTS(SELECT FROM private.strata_class_revocation_v2)
    THEN RAISE EXCEPTION 'stopped_reconciliation_final_proof_failed'; END IF;
END $proof$;
`;
 return installer.replace(anchor,()=>guard+anchor).replace(/^COMMIT;$/m,()=>tail+'COMMIT;');
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 if(process.argv.length!==4)throw Error('expected_inventory_then_count');
 process.stdout.write(compose(process.argv[2],process.argv[3]));
}
