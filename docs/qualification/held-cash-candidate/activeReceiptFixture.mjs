import {readFileSync} from 'node:fs';
import {createHash,generateKeyPairSync,sign} from 'node:crypto';
// Disposable synthetic evidence only. No network client or operator data.
export const d=s=>createHash('sha256').update(s).digest('hex');
let current;
export function fixture(){
 return input(synthetic().x);
}
export function synthetic(){
 const when=Date.now(), anchor=Math.floor(when/1000)*1000-3600000;
 const stamp=n=>new Date(anchor+n*1000).toISOString();
 const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
 const h=(n,len=64)=>String(n).repeat(len);
 const binding=i=>d('{"mode": "OWNER_ONLY", "diagnostic": {"receiptDigest": "'+h(5)+'"}, "issuerRevision": "'+h(i,40)+'", "issuerSourceDigest": "'+h(i)+'", "documentationPolicyDigest": "'+h(4)+'"}');
 const stopped={status:'CONFIRMED_STOPPED',execution:'NONE',ordersSubmitted:false,ownerApprovalIssued:false};
 const x={records:[],decisions:[],releases:[],activeReadback:stopped,nowMs:when};
 for(let i=1;i<=4;i++) {
  const {privateKey,publicKey}=generateKeyPairSync('ed25519');
  const spki=publicKey.export({format:'der',type:'spki'}),revision=h(i,40),deployment=id(i+20),source=h(i);
  const proof={backendRevision:revision,issuerRevision:revision,backendDeployment:deployment,issuerDeployment:id(60+i),issuerSource:source,publicDigest:d(spki)};
  const plan=h(i),scope=h(i+1),claimant=h(i),nonce=id(i+10),account='strata-account-'+'a'.repeat(24);
  const old=id(i-1),next=id(i),previous=binding(i-1),until=stamp([0,1500,2500,3200,4500][i]),expired=stamp([0,500,1500,2500,3200][i]);
  const created=anchor+([0,1000,2000,3000,3300][i])*1000-1500;
  const pin={...proof,spki:spki.toString('hex'),revision,deployment,source,account,previous,old,next,plan,scope,expired,until,confirmation:'RENEW STOPPED '+plan};
  const observed={nonce,plan,scope,revision,deployment,createdMs:String(created),observed:String(created+400),history:h('c'),snapshot:h('b')};
  const wire=['STRATA_OWNER_FLAT_V1',nonce,plan,revision,deployment,scope,observed.observed,observed.history,observed.snapshot];
  observed.signature=sign(null,Buffer.from(JSON.stringify(wire)),privateKey).toString('hex');
  x.releases.push(proof);x.decisions.push({pin,observed,claimant});
  x.records.push({...observed,account,kind:'CONFIRMED_STOPPED',source,claimant,old,next,previous,bindingDigest:binding(i),until,expired,
   claimed:String(created+600),decided:String(created+850),configuredMs:String(created+1500)});
 }
 const prior=x.records.shift(),oldPin=x.decisions.shift().pin;x.releases.shift();
 for(const r of x.records.slice(0,2))delete r.kind;
 return {x,prior,oldPin,anchor};
}
export function input(x){
 const last=x.records[2],p=x.releases[2],h=n=>String(n).repeat(64);
 current=structuredClone(last);
 const snapshot={subject:'00000000-0000-4000-8000-000000000101',account:last.account,policy:h('a'),cents:'2000',stake_rev:'4',
  epoch:'13',expected_decision:h(8),prior_decision:h(7),acct_revision:'2',lease_fence:'1',exec_fp:h(7),verify_fp:h(8)};
 const common={revision:last.revision,tree:'8'.repeat(40),authority:'NONE',branch:'main',provenance:'git-at-build',dirty:false,ordersDisabled:true};
 const releases={backend:{...common,source:h('b'),publicDigest:p.publicDigest,deployment:last.deployment},
  issuer:{...common,source:last.source,deployment:p.issuerDeployment}};
 return {receipts:x,snapshot,releases};
}
// Mock session. No credentials or socket I/O.
const planner=readFileSync(new URL('../../../artifacts/api-server/scripts/direct-review-plan.mjs',import.meta.url),'utf8');
const host='db.'+new URL(planner.match(/authIssuer:"([^"]+)"/)[1]).hostname;
export function client(fault=''){
 let state='I',checks=0;
 const trace=[];
 return {trace,host,port:5432,user:'postgres',database:'postgres',processID:123,
  ssl:{rejectUnauthorized:true},connection:{stream:{encrypted:true,authorized:true,servername:host,
  getPeerCertificate:()=>({subjectaltname:'DNS:'+host})}},getTransactionStatus:()=>state,
  async query(sql,args){
   trace.push([sql,args]);
   if(sql.startsWith('SELECT pg_backend_pid'))return {rows:[{pid:fault==='pid'?12:123,ssl:fault!=='tls'}]};
   if(sql.startsWith('BEGIN ISOLATION LEVEL READ COMMITTED, READ ONLY;')){
    const row=structuredClone(current);
    if(fault==='wrong plan')row.plan='f'.repeat(64);
    if(fault==='no status')delete row.kind;
    return [{command:'SELECT',rowCount:fault==='none'?0:1,rows:[row]},{command:fault==='unfinished'?'ERROR':'ROLLBACK'}];
   }
   if(sql.startsWith('BEGIN '))state='T';
   if(args){
    checks++;
    return {rows:[{matched:checks!==fault,authority:fault==='authority'?'OTHER':'NONE'}]};
   }
   if(sql==='COMMIT'&&fault==='disconnect')throw Error('fixture');
   if(sql==='COMMIT'||sql==='ROLLBACK')state='I';
   return {command:sql};
  }};
}
