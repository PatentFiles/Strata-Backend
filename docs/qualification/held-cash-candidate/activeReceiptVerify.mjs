// Read-only companion for #709. No transport, in-process state change, claim,
// or signing operation. Call only with separately collected public deployment
// pins, the operator's existing decision and the corresponding locked records.
// The original operator's independently authenticated inspection remains required.
import {createHash,createPublicKey,verify} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const operator=resolve('docs/qualification/stopped-signer-operator.mjs');
const refuse=()=>{throw Error('continuity_readback_unverified')};
const requireTrue=v=>{if(v!==true)refuse()};
requireTrue(createHash('sha256').update(readFileSync(operator)).digest('hex')===
 'fb58da17c43ee434fa52dc4b8c7c0e8c5cbc17ae0ecff3406dd26a51d390904c');
const {confirmReadback}=await import(pathToFileURL(operator));
const inactive=x=>x?.status==='CONFIRMED_STOPPED'&&x.execution==='NONE'&&x.ownerApprovalIssued===false&&x.ordersSubmitted===false;
const iso=x=>typeof x==='string'&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString()===x;
const hex=(x,n)=>typeof x==='string'&&x.length===n&&/^[a-f0-9]+$/.test(x);
const id=x=>typeof x==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(x);
const time=x=>typeof x==='string'&&/^[1-9][0-9]{12}$/.test(x);
// Retired slots cannot return the current-slot CONFIRMED_STOPPED label.
// Authenticate the original immutable observation. SQL separately binds
// the consumed claim and timeline to that observation and the actual slot.
function historical(p,r,claimant,now){
 requireTrue(r.kind===undefined&&Date.parse(r.until)<=now&&r.claimant===claimant&&hex(claimant,64));
 requireTrue(id(p.deployment)&&id(p.issuerDeployment)&&p.deployment!==p.issuerDeployment&&
   p.backendDeployment===p.deployment&&p.deployment===r.deployment&&hex(p.revision,40)&&
   p.revision===r.revision&&p.revision===p.backendRevision&&p.revision===p.issuerRevision&&
   hex(p.source,64)&&p.issuerSource===p.source&&hex(p.spki,88)&&p.spki.startsWith('302a300506032b6570032100')&&
   createHash('sha256').update(Buffer.from(p.spki,'hex')).digest('hex')===p.publicDigest);
 requireTrue(hex(p.plan,64)&&p.confirmation==='RENEW STOPPED '+p.plan&&hex(p.scope,64)&&
   r.plan===p.plan&&r.scope===p.scope&&id(r.nonce)&&time(r.observed)&&
   hex(r.history,64)&&hex(r.snapshot,64)&&hex(r.signature,128));
 const key=createPublicKey({format:'der',type:'spki',key:Buffer.from(p.spki,'hex')});
 const wire=JSON.stringify(['STRATA_OWNER_FLAT_V1',r.nonce,r.plan,r.revision,r.deployment,
   r.scope,r.observed,r.history,r.snapshot]);
 requireTrue(key.asymmetricKeyType==='ed25519'&&verify(null,Buffer.from(wire),key,Buffer.from(r.signature,'hex')));
}
const receipt=['nonce','plan','scope','revision','deployment','createdMs','observed','history','snapshot','signature'];
// Return one redacted comparison only. There is deliberately no fallback to
// the writer, self-supplied plan, or an older successful decision.
export function compareThree({activeReadback, releases, records, decisions, nowMs}) {
 try {
  requireTrue(inactive(activeReadback)&&Number.isSafeInteger(nowMs));
  for(const group of [releases,records,decisions])requireTrue(Array.isArray(group)&&group.length===3);
  for (const k of ['nonce','plan','signature','deployment','revision','claimant'])
   requireTrue(new Set(records.map(x=>x[k])).size===3);
  for(const k of ['issuerSource','publicDigest','issuerDeployment'])
   requireTrue(new Set(releases.map(x=>x[k])).size===3);
  const subject=decisions[0].pin.account;
  requireTrue(typeof subject==='string'&&/^strata-account-[a-f0-9]{24}$/.test(subject));
  for(let i=0;i<3;i++){
   const {pin,observed,claimant}=decisions[i];
   const live=records[i],proof=releases[i];
   for(const k of ['backendDeployment','issuerDeployment','backendRevision','issuerRevision','issuerSource','publicDigest'])
    requireTrue(proof[k]===pin[k]);
   for(const k of receipt)requireTrue(live[k]===observed[k]);
   requireTrue(pin.account===subject&&live.account===subject&&live.next===pin.next&&live.old===pin.old&&
    id(pin.next)&&id(pin.old)&&pin.old!==pin.next&&hex(pin.previous,64)&&hex(live.bindingDigest,64)&&
    live.previous===pin.previous&&pin.previous!==live.bindingDigest&&pin.until===live.until&&
    pin.expired===live.expired&&iso(pin.until)&&iso(pin.expired)&&live.source===pin.source);
   requireTrue(time(live.createdMs)&&time(live.claimed)&&time(live.decided)&&time(live.configuredMs));
   const [created,seen,claimed,decided,start]=[live.createdMs,live.observed,live.claimed,live.decided,live.configuredMs].map(Number);
   requireTrue(Date.parse(pin.expired)<=created&&created<=seen&&seen<=claimed&&claimed<=decided&&
    decided<=start&&start<=created+5000&&start<nowMs&&start<Date.parse(pin.until));
   if(i===2)requireTrue(nowMs<Date.parse(pin.until));
   if(i>0){
    const prior=records[i-1];
    requireTrue(prior.next===pin.old&&pin.previous===prior.bindingDigest&&prior.until===pin.expired);
   }
   if(i===2)requireTrue(inactive(confirmReadback(pin,live,claimant)));
   else historical(pin,live,claimant,nowMs);
  }
  requireTrue(new Set([records[0].old,...records.map(r=>r.next)]).size===4);
  return Object.freeze({result:'MATCHED_READBACK_ONLY',count:3,execution:'NONE',ordersSubmitted:false,ownerApprovalIssued:false});
 }catch{refuse()}
}
