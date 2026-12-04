// Detached research candidate. No environment database discovery or live worker import.
export const MAX_ROWS=200;
const digest=/^[a-f0-9]{64}$/;
const id=x=>typeof x==='string'&&x.length>0&&x.length<=180;
// scope and a fixed snapshot must originate from independently gated code-owned ports.
// Never expose source evidence bytes or advance a last-sequence high-water.
export async function projectCommittedWindow(config,window,ports){
 const no=reason=>({status:'REFUSED',reason,manifest:null,completeAdvisory:false});
 if(config?.enableCommittedProjection!==true)return no('disabled');
 if(!Number.isSafeInteger(window?.from)||!Number.isSafeInteger(window?.to)||window.from<0||
    window.to<=window.from||window.to-window.from>15*60_000)return no('bad_window');
 try{
  const snapshot=await ports.readBoundedSnapshot({from:window.from,to:window.to,limit:MAX_ROWS+1});
  if(!snapshot)return no('scope_unverified');
  const scope=snapshot.scope;
  if(!id(scope?.account)||!id(scope?.owner)||!Number.isSafeInteger(scope.generation)||scope.generation<1||
     !Number.isSafeInteger(scope.activatedAt)||scope.activatedAt>window.from||
     scope.active!==true||scope.continuityProven!==true)return no('scope_unverified');
  const rows=snapshot.rows;
  if(!Array.isArray(rows)||rows.length>MAX_ROWS)return no('window_overflow');
  const keys=new Map();
  for(const row of rows){
   if(row.account!==scope.account||row.owner!==scope.owner||row.generation!==scope.generation||
      !id(row.id)||!digest.test(row.digest)||!Number.isSafeInteger(row.observedAt)||
      row.observedAt<window.from||row.observedAt>=window.to||
      !['QUALIFIED_SOURCE','LINKED_INTENT'].includes(row.kind)||
      (row.kind==='LINKED_INTENT'&&!id(row.sourceId)))return no('row_unverified');
   const key=row.kind+':'+row.id;
   const val=[row.kind,row.id,row.digest,row.observedAt,row.sourceId??null];
   const old=keys.get(key);
   if(old&&JSON.stringify(old)!==JSON.stringify(val))return no('identity_conflict');
   keys.set(key,val);
  }
  const records=[...keys.entries()].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([,v])=>v);
  const ack=await ports.ackExactActiveScope({scope:{account:scope.account,owner:scope.owner,generation:scope.generation},window,records});
  if(ack!==true)return no('scope_or_sink_changed');
  return {status:'COMMITTED_EVIDENCE_ONLY',manifest:records,completeAdvisory:false};
 }catch{return no('not_verified');}
}
