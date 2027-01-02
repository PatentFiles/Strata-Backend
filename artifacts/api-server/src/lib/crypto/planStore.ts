import type {Pool} from '@workspace/db';
import type {PoolClient} from 'pg';
import {addressOf,allocate,check,confirmedUSDC,micros,usdc,validatePlan,type Entry,type Mandate,type Method} from './mandate';

export type Scope={owner:string;address:string;chainId:number};
export function walletScope(owner:string,input:Record<string,unknown>):Scope{
  const address=addressOf(input.address);
  const chainId=Number(input.chainId);
  check(Number.isSafeInteger(chainId)&&usdc[chainId],'chain_not_supported_for_usdc');
  return {owner,address,chainId};
}
async function scoped<T>(pool:Pool,s:Scope,fn:(db:PoolClient,params:[string,string,number])=>Promise<T>){
  const conn=await pool.connect();
  const params:[string,string,number]=[s.owner,s.address,s.chainId];
  try{
    await conn.query('BEGIN');
    await conn.query("SET LOCAL lock_timeout='2s'");
    await conn.query("SET LOCAL statement_timeout='4s'");
    await conn.query("SELECT set_config('strata.crypto_owner',$1,true)",[s.owner]);
    const wallet=await conn.query('SELECT verified_at FROM private.strata_crypto_wallet_v1 WHERE owner_user_id=$1 AND address=$2 AND chain_id=$3 AND revoked_at IS NULL FOR UPDATE',params);
    check(wallet.rowCount===1,'verify_wallet');
    const out=await fn(conn,params);
    await conn.query('COMMIT');
    return out;
  }catch(e){await conn.query('ROLLBACK').catch(()=>{});throw e;}
  finally{conn.release();}
}

const filter=' WHERE owner_user_id=$1 AND address=$2 AND chain_id=$3';
async function ledger(db:PoolClient,params:[string,string,number]){
  return (await db.query<Entry>(`SELECT strategy,
    COALESCE(sum(cash_delta) FILTER(WHERE state='confirmed'),0)::text AS delta,
    COALESCE(sum(realized_net) FILTER(WHERE state='confirmed'),0)::text AS net,
    COALESCE(sum(amount) FILTER(WHERE state IN ('reserved','pending') AND side<>'sell'),0)::text AS held,
    (bool_or(state IN ('reserved','pending')) OR COALESCE(sum(units_delta) FILTER(WHERE state='confirmed'),0)<>0) AS open
    FROM private.strata_crypto_operation_v2`+filter+' GROUP BY strategy',params)).rows;
}
async function current(db:PoolClient,params:[string,string,number]){
  const row=(await db.query('SELECT revision,plan FROM private.strata_crypto_plan_v2'+filter+' FOR UPDATE',params)).rows[0];
  return {plan:row?validatePlan(row.plan):null,revision:row?Number(row.revision):0};
}
export type BudgetReader=typeof confirmedUSDC;
export async function planFor(pool:Pool,s:Scope,edit?:{revision:number;plan:unknown},read:BudgetReader=confirmedUSDC){
  const validated=edit?validatePlan(edit.plan):null;
  // Never hold a connection during external RPC. Check ownership before any lookup.
  await scoped(pool,s,async()=>true);
  const balance=await read(s.chainId,s.address);
  const observedAt=Date.now();
  return scoped(pool,s,async(db,p)=>{
    const saved=await current(db,p);
    const entries=await ledger(db,p);
    const plan=validated??saved.plan;
    let revision=saved.revision;
    if(edit&&validated){
      check(edit.revision===revision,'revision_conflict');
      check(!entries.some(e=>e.open),'unsettled_activity');
      check(balance!==null && Date.now()-observedAt<5000,'balance_unavailable');
      const allocation=allocate(validated,balance,entries);
      check(allocation.covered,'over_budget');
      revision++;
      const args=[...p,JSON.stringify(validated),revision];
      if(saved.plan){
        await db.query('UPDATE private.strata_crypto_plan_v2 SET plan=$4::jsonb,revision=$5,updated_at=now()'+filter,args);
      }else{
        await db.query('INSERT INTO private.strata_crypto_plan_v2 (owner_user_id,address,chain_id,plan,revision) VALUES ($1,$2,$3,$4::jsonb,$5)',args);
      }
      await db.query("INSERT INTO private.strata_crypto_audit_v1 (owner_user_id,kind,payload) VALUES ($1,'STRATEGY_PLAN_SAVED',$2::jsonb)",[s.owner,JSON.stringify({address:s.address,chain:s.chainId,revision,plan:validated})]);
    }
    const allocation=allocate(plan??{rules:[]} as unknown as Mandate,balance,entries);
    return {address:s.address,chainId:s.chainId,revision,observedAt,plan,allocation,executionEnabled:false as const};
  });
}

// Internal admission only. No route accepts a reservation, amount, fill or tx hash from a browser.
export async function reserveBuy(pool:Pool,s:Scope,op:{id:string;strategy:Method;token:string;revision:number;amount:bigint},read:BudgetReader=confirmedUSDC){
  const token=addressOf(op.token);
  const balance=await read(s.chainId,s.address);
  const at=Date.now();
  return scoped(pool,s,async(db,p)=>{
    const {plan,revision}=await current(db,p);
    check(plan&&revision===op.revision,'revision_conflict');
    check(op.strategy!=='arbitrage' && !plan.excluded.includes(token)&&plan.tokens.includes(token)&&plan.selection==='manual','manual_token_required');
    const existing=(await db.query('SELECT strategy,token,amount,revision FROM private.strata_crypto_operation_v2'+filter+' AND request_id=$4',[...p,op.id])).rows[0];
    if(existing){
      check(existing.strategy===op.strategy&&existing.token===token&&BigInt(existing.amount)===op.amount&&Number(existing.revision)===revision,'request_conflict');
      return {created:false};
    }
    const control=(await db.query('SELECT state FROM private.strata_crypto_control_v1 WHERE owner_user_id=$1 FOR UPDATE',[s.owner])).rows[0];
    check(control?.state==='STARTED','inactive');
    const allocation=allocate(plan,balance,await ledger(db,p));
    const line=allocation.lines.find(l=>l.id===op.strategy);
    check(Date.now()-at<5000&&line&&op.amount>0n&&op.amount<=micros(line.entry),'insufficient_envelope');
    await db.query(`INSERT INTO private.strata_crypto_operation_v2
      (owner_user_id,address,chain_id,strategy,request_id,revision,token,side,amount,state)
      VALUES ($1,$2,$3,$4,$5,$6,$7,'buy',$8,'reserved')`,[...p,op.strategy,op.id,revision,token,op.amount.toString()]);
    return {created:true};
  });
}

export function basketState(pool:Pool,s:Scope){
  return scoped(pool,s,async(db,[owner])=>{
    // Read the durable stops and all outstanding reservations. A failed
    // database read must never fall back to a clean in-memory owner.
    const state=await db.query(`SELECT
      COALESCE((SELECT state FROM private.strata_crypto_control_v1 WHERE owner_user_id=$1),'DISARMED') AS control,
      COALESCE((SELECT sum(amount_wei) FROM private.strata_crypto_reservation_v1 WHERE owner_user_id=$1 AND released_at IS NULL),0)::text AS reserved`,[owner]);
    const {control,reserved}=state.rows[0];
    check(['DISARMED','ARMED','STARTED','KILLED','STOPPED'].includes(control),'balance_unavailable');
    return {reserved:BigInt(reserved),control:String(control)};
  });
}
