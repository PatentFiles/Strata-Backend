// Request-local, stopped C52/53 cash reader only. Each observation (including
// the final FOR SHARE) checks the full row contents and xmin from PostgreSQL.
// Keep the large decisions off the wire after the first read. No caller can
// supply a saved row or digest. Every other history check still runs.
type Row=Record<string,unknown>;
type Query={query(sql:string,params?:unknown[]):Promise<{rows:Row[]}>};
type Baseline={account:string;rows:Row[];proofs:string[]};
const cache=new WeakMap<object,Baseline>();
function check(ok:unknown):asserts ok{if(!ok)throw Error('held_intent_history_changed')}

export async function readHeldIntents(db:Query,account:string,lock:boolean,scope:object){
 const prior=cache.get(scope);
 check(Object.isFrozen(scope)&&(!prior?!lock:prior.account===account));
 const {rows}=await db.query(`SELECT ${prior?'i.id':'i.*'},i.xmin::text AS row_revision,
   encode(sha256(pg_catalog.record_send(i)),'hex') AS held_row_digest
   FROM public.v13_production_intent i WHERE i.account_id=$1
   ORDER BY i.created_at,i.id LIMIT 1001 ${lock?'FOR SHARE OF i':''}`,[account]);
 check(rows.length<=1000&&new Set(rows.map(r=>r.id)).size===rows.length);
 const proofs=rows.map(r=>{
  check(typeof r.id==='string'&&r.id.length>0&&typeof r.row_revision==='string'&&/^\d+$/.test(r.row_revision)&&
    typeof r.held_row_digest==='string'&&/^[a-f0-9]{64}$/.test(r.held_row_digest));
  return JSON.stringify([r.id,r.row_revision,r.held_row_digest]);
 });
 if(prior){
  check(rows.length===prior.rows.length&&proofs.every((v,i)=>v===prior.proofs[i]));
  return structuredClone(prior.rows);
 }
 check(!cache.has(scope)&&rows.every(r=>r.account_id===account));
 const full=rows.map(({held_row_digest,...row})=>row);
 cache.set(scope,{account,rows:structuredClone(full),proofs});
 return full;
}
