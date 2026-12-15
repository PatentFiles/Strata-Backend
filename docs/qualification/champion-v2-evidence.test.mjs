// Static parity checks complement the disposable PG17 restart and authority tests.
import {test} from "node:test";
import {readFileSync} from "node:fs";
import {createHash} from "node:crypto";
import assert from "node:assert/strict";
const read=path=>readFileSync(new URL(path,import.meta.url),"utf8").replaceAll("\r\n","\n");
const sha=body=>createHash("sha256").update(body).digest("hex");
const up=read("champion-v2-install.sql");
const down=read("champion-v2-preconsent-down.sql");
const issuer=read("../../artifacts/api-server/src/direct-review/pricePreflight.ts");
const original=read("../../supabase/migrations/20261126113609_economic_exit_obligation_discharge.sql")
  .split("CREATE FUNCTION private.strata_has_economic_exit_discharge")[1].split("AS $$")[1].split("$$;")[0];
test("the restricted result keeps every term of the production economic join",()=>{
  const join=original.slice(original.indexOf(" FROM private.strata_economic_exit_discharge d"),
    original.indexOf(" WHERE d.execution_account_id=$1"));
  assert.ok(join.length>1700);
  assert.ok(up.includes(join+" WHERE d.transport_outcome='UNKNOWN' AND NOT d.trading_authorized"));
  for(const f of [up,down,issuer])assert.ok(f.includes(sha(original)));
  for(const token of ["b.worker_fencing_token=d.prior_worker_fence","w.fencing_token>=d.worker_fence",
    "private.strata_protective_exit_local_no_send n","private.strata_economic_settlement_cancel c",
    "private.strata_economic_exit_discharge_cancel c","other.intent_id=i.id","p.exit_intent_id=i.id",
    "p.reservation_id=r.reservation_id","p.request_id=d.request_id","p.booking_request_id=b.request_id"])
    assert.ok(up.includes(token),token);
});
test("install, pre-consent rollback and authenticated preflight use one identity",()=>{
  const gate=up.split("$gate$")[1];
  const fingerprint=up.match(/pg_get_viewdef\(v\.oid,false\),'UTF8'\)\),'hex'\)='([a-f0-9]{64})'/)?.[1];
  assert.ok(fingerprint&&gate.includes(fingerprint));
  for(const f of [down,issuer]){
    assert.ok(f.includes(sha(gate)));
    assert.ok(f.includes(fingerprint));
  }
  assert.equal(up.slice(0,up.indexOf("-- This is a positive result")),down.slice(0,down.indexOf("DO $$\nBEGIN")));
  const drain=f=>f.slice(f.indexOf("DO $$\nBEGIN\n IF EXISTS(SELECT 1 FROM public.v13_production_account"),
    f.indexOf("    OR NOT EXISTS(SELECT 1 FROM pg_proc WHERE oid='public.strata_check_owner_held_policy()'"));
  assert.ok(drain(up).length>2000);
  assert.equal(drain(up),drain(down));
  assert.match(down,/RAISE EXCEPTION 'preserve_policy_history'/);
});
test("schema operations never settle, reclassify, release reserves or issue owner consent",()=>{
  for(const f of [up,down]){
    const ddl=f.replace(/\$gate\$[\s\S]*?\$gate\$/g,"");
    assert.doesNotMatch(ddl,/^\s*(?:UPDATE\s+(?:public|private)\.|DELETE FROM|TRUNCATE |INSERT INTO|COPY )/im);
    assert.doesNotMatch(ddl,/DISABLE TRIGGER|DISABLE ROW LEVEL SECURITY|SET\s+(?:LOCAL\s+)?session_replication_role\s*=/i);
    assert.equal((ddl.match(/^COMMIT;/gm)??[]).length,1);
    assert.ok(ddl.includes("private.strata_has_economic_exit_discharge(i.account_id,i.client_order_id) IS NOT TRUE"));
    assert.ok(ddl.includes("REVOKE strata_champion_policy_writer FROM postgres"));
  }
  assert.match(up,/GRANT SELECT\(account_id\) ON private\.strata_champion_clear_v2 TO strata_champion_policy_writer/);
  assert.doesNotMatch(up,/^GRANT .*ON (?:public\.v13_production_intent|private\.strata_economic_)/m);
  assert.deepEqual(up.match(/^GRANT EXECUTE .*/gm),[
    "GRANT EXECUTE ON FUNCTION private.strata_champion_policy_gate_v2(uuid,jsonb,uuid,text,jsonb) TO strata_direct_review_service;"
  ]);
});
