import type {CredentialClient} from "./accountCredentialStore";
/** Call with the account and lease already locked. STRIKE's owned/disarmed
 * lease is a durable signed-reconciliation task even after its position closes.
 * A generic STOP must not release that task before STRIKE's final proof. */
export async function retainStrikeStopTask(db:CredentialClient,owner:string,row:Record<string,unknown>):Promise<boolean>{
 if(row.state!=="owned"||row.arm_requested!==false)return false;
 const r=await db.query(`SELECT bot_id FROM private.strata_owner_bot_selection
  WHERE execution_account_id=$1 AND owner_user_id=$2::uuid`,[String(row.execution_account_id),owner]);
 return r.rows.length===1&&r.rows[0].bot_id==="strike-quantitative-v4";
}
