import assert from "node:assert/strict";
import type {Pool} from "@workspace/db";

// Read-only checkpoints. The only mutation this probe initiates is the
// disposable harness's one-shot switch of both wall clocks. All heartbeats,
// grants, evidence observations and ledger state belong to real code paths.
export async function runHorizon(db:Pool,account:string,durable:boolean){
  assert.equal(process.env.STRATA_OFFLINE_ORDERS_DISABLED,"true");
  assert.equal(process.env.STRATA_TEST_CONTROLLED_RUN,"true");
  assert.match(process.env.DATABASE_URL??"",/^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/);
  const snapshot=async()=>{
    const {rows}=await db.query(`SELECT clock_timestamp() AS wall,now() AS tx,statement_timestamp() AS stmt,
      CURRENT_TIMESTAMP AS current_wall, a.reconciled_at,a.owner_control_epoch,w.heartbeat_at,w.fencing_token,
      w.holder_id,t.observed_at,t.expires_at,t.generation::int AS technical,t.evidence_digest,
      g.grant_id,r.request_id,r.state,d.issued_at,d.scope_generation,d.review_record_digest,
      f.lease_expires_at,f.valid_until,m.valid_until AS model_until,
      (SELECT count(*)::int FROM private.strata_owner_arm_attempt WHERE execution_account_id=a.id) AS arms,
      (SELECT count(*)::int FROM private.strata_direct_rounding_review_audit WHERE account_id=a.id) AS decisions
     FROM public.v13_production_account a
     JOIN private.kalshi_account_worker_lease w ON w.execution_account_id=a.id AND w.state='owned' AND w.arm_requested
     JOIN private.strata_continuous_execution_grants g ON g.execution_account_id=a.id
     JOIN private.strata_continuous_execution_technical_lease t ON t.grant_id=g.grant_id
     JOIN private.strata_owner_arm_attempt r ON r.execution_account_id=a.id AND r.control_epoch=a.owner_control_epoch
     JOIN private.strata_direct_rounding_authority d ON d.account_id=a.id AND d.state='APPROVED'
     JOIN private.strata_api_fee_standing_delegations f ON f.owner_user_id=a.owner_user_id
     JOIN private.strata_api_fee_standing_models m ON m.model_id=f.model_id
     WHERE a.id=$1`,[account]);
    assert.equal(rows.length,1);
    const row=rows[0];
    for(const name of ["wall","tx","stmt","current_wall"])
      assert.ok(Math.abs(+row[name]-Date.now())<1500,"need matching disposable PostgreSQL and JS clocks: "+name);
    assert.equal(row.state,"STARTED");
    return row;
  };
  const prior=await snapshot();
  const elapsedHours=process.env.STRATA_TEST_REVIEWED_SCOPE==="true"?31*24:8;
  if(!durable&&elapsedHours>720){
    assert.equal(prior.valid_until,Infinity);assert.equal(prior.model_until,Infinity);
  }
  assert.ok(prior.expires_at>prior.wall);
  const advance=Reflect.get(globalThis,"advanceDisposableRun");
  assert.equal(typeof advance,"function");
  advance();
  const shifted=Date.now();
  assert.ok(shifted-Number(prior.wall)>=elapsedHours*3600000);
  const same=(row:typeof prior)=>{
    for(const key of ["owner_control_epoch","fencing_token","holder_id","grant_id","request_id","issued_at",
      "scope_generation","review_record_digest","arms","decisions","valid_until","model_until"])
      assert.deepEqual(row[key],prior[key],key);
  };
  return {
    shifted,
    async refreshed(){
      const row=await snapshot();same(row);
      return +row.heartbeat_at>=shifted&& +row.reconciled_at>=shifted &&
        row.technical>prior.technical && +row.observed_at>=shifted && row.expires_at>row.wall &&
        row.evidence_digest!==prior.evidence_digest;
    },
    async finish(){
      const row=await snapshot();same(row);
      assert.ok(+row.wall-Number(row.issued_at)>elapsedHours*3600000);
      assert.ok(+row.heartbeat_at>=shifted&& +row.wall-Number(row.heartbeat_at)<15000);
      assert.ok(row.technical>prior.technical&&row.expires_at>row.wall);
      if(!durable)assert.ok(row.lease_expires_at>row.wall&&row.lease_expires_at>prior.lease_expires_at);
      else assert.deepEqual(row.lease_expires_at,prior.lease_expires_at);
      console.log("STRATA_RUN_HORIZON_PASS",JSON.stringify({durable,elapsedHours,sameArm:true,
        sameGrant:true,sameWorker:true,technicalGenerations:[prior.technical,row.technical],
        freshHeartbeat:true,freshReconciliation:true,reviewedFeeLeaseRenewed:!durable}));
    }
  };
}
