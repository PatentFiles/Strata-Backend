// Private approval host only. One fresh, mutually authenticated, dedicated
// socket per cash read. No listener, URL, browser token or exchange secret.
import {createHash, randomUUID} from 'node:crypto';
import {TLSSocket} from 'node:tls';
import {isAccount,isDigest,isUser} from '../../../artifacts/api-server/src/lib/strata/directRoundingReviewEvidence.ts';
import type {IssuerScope} from '../../../artifacts/api-server/src/direct-review/config.ts';
import type {Host} from './heldOwnerGate.ts';
import type {Session,CashReadback,CashRequest} from './heldStakeIssue.ts';

export type CashPin=Readonly<{
 scope:IssuerScope; owner:string; account:string; executionFingerprint:string;
 approvalCert:string; readerCert:string; validUntil:number;
}>;
export type Request=Readonly<{
 action:'preview'|'confirm'; owner:string; account:string; sha:string; custody:string;
 issuerDigest:string; nonce:string; priorRevision:string|null; priorDigest:string|null;
 requestedAt:number; deadline:number;
}>;
export function check(ok:unknown):asserts ok{if(ok!==true)throw Error('private_held_cash_unverified')}
export function pin(p:CashPin){
 const b=p.scope.binding;
 check(Object.isFrozen(p)&&Object.isFrozen(p.scope)&&Object.isFrozen(b)&&p.scope.runMode===true&&
  b.mode==='OWNER_ONLY'&&isUser(p.scope.custodyId)&&isDigest(b.issuerSourceDigest)&&
  /^[0-9a-f]{40}$/.test(b.issuerRevision)&&isUser(p.owner)&&isAccount(p.account)&&
  isDigest(p.executionFingerprint)&&isDigest(p.readerCert)&&isDigest(p.approvalCert)&&
  p.readerCert!==p.approvalCert&&Number.isSafeInteger(p.validUntil)&&Date.now()<p.validUntil);
}
function exact(x:unknown,fields:string):asserts x is Record<string,unknown>{
 check(!!x&&typeof x==='object'&&Object.getPrototypeOf(x)===Object.prototype&&
   Object.keys(x).sort().join(',')===fields.split(' ').sort().join(','));
}
const revision=(v:unknown):v is string=>typeof v==='string'&&/^[1-9]\d{0,18}$/.test(v)&&BigInt(v)<9223372036854775807n;
export function request(p:CashPin,value:unknown):Request{
 pin(p);
 exact(value,'action owner account sha custody issuerDigest nonce priorRevision priorDigest requestedAt deadline');
 const {action,owner,account,sha,custody,issuerDigest,nonce,priorRevision,priorDigest,requestedAt,deadline}=value;
 const now=Date.now();
 check(owner===p.owner&&account===p.account&&sha===p.scope.binding.issuerRevision&&custody===p.scope.custodyId&&
   issuerDigest===p.scope.binding.issuerSourceDigest&&isUser(nonce)&&
   ((action==='preview'&&priorRevision===null&&priorDigest===null)||
    (action==='confirm'&&revision(priorRevision)&&isDigest(priorDigest)))&&
   typeof requestedAt==='number'&&Number.isSafeInteger(requestedAt)&&requestedAt<=now&&
   typeof deadline==='number'&&Number.isSafeInteger(deadline)&&now<deadline&&
   deadline<=p.validUntil&&deadline-requestedAt<=15000);
 return Object.freeze({...value}) as Request;
}
export function readback(p:CashPin,q:Request,v:unknown):CashReadback{
 request(p,q);
 exact(v,'owner account sha nonce priorRevision accountRevision signedCashDigest signedAt cashMicros reservedMicros flat');
 const now=Date.now();
 check(v.owner===q.owner&&v.account===q.account&&v.sha===q.sha&&v.nonce===q.nonce&&
  revision(v.priorRevision)&&(q.priorRevision===null||v.priorRevision===q.priorRevision)&&
  v.accountRevision===String(BigInt(v.priorRevision)+1n)&&isDigest(v.signedCashDigest)&&v.signedCashDigest!==q.priorDigest&&
  typeof v.signedAt==='number'&&Number.isSafeInteger(v.signedAt)&&q.requestedAt<=v.signedAt&&
  v.signedAt<=now&&now<v.signedAt+5000&&v.reservedMicros==='0'&&v.flat===true&&
  typeof v.cashMicros==='string'&&/^(0|[1-9]\d{0,18})$/.test(v.cashMicros));
 return Object.freeze({...v}) as CashReadback;
}

const hash=(raw:Buffer)=>createHash('sha256').update(raw).digest('hex');
const used=new WeakSet<TLSSocket>();
export async function channel<T>(socket:TLSSocket,p:CashPin,reader:boolean,deadline:number,
 work:(io:{read:()=>Promise<unknown>;send:(v:unknown)=>Promise<void>;valid:()=>void})=>Promise<T>):Promise<T>{
 check(socket instanceof TLSSocket&&!used.has(socket));
 used.add(socket);
 let t:ReturnType<typeof setTimeout>|undefined,closed=false;
 const valid=()=>{
  pin(p);
  check(!closed&&Date.now()<deadline&&!socket.destroyed&&socket.readable&&socket.writable&&socket.authorized===true&&
   socket.encrypted===true&&socket.getProtocol()==='TLSv1.3'&&socket.alpnProtocol==='strata-held-cash-v1'&&
   hash(socket.getX509Certificate()!.raw)===(reader?p.readerCert:p.approvalCert)&&
   hash(socket.getPeerCertificate().raw)===(reader?p.approvalCert:p.readerCert));
 };
 try{
  valid();
  return await new Promise<T>((resolve,reject)=>{
   const stop=()=>{closed=true;reject(Error('private_held_cash_unverified'))};
   t=setTimeout(stop,deadline-Date.now());
   socket.on('error',stop).once('end',stop).once('close',stop);
   let frame=Buffer.alloc(0),done=false;
   let accept:(v:unknown)=>void;
   const value=new Promise<unknown>(ok=>{accept=ok});
   socket.on('data',(chunk:Buffer)=>{
    try{
     valid();
     check(!done&&Buffer.isBuffer(chunk)&&frame.length+chunk.length<=2048);
     frame=Buffer.concat([frame,chunk]);
     if(!frame.includes(10))return;
     const decoded=JSON.parse(frame.toString('utf8'));
     check(frame.equals(Buffer.from(JSON.stringify(decoded)+'\n')));
     done=true;accept(decoded);
    }catch{stop()}
   });
   const send=async (v:unknown)=>{
    valid();
    const frame=Buffer.from(JSON.stringify(v)+'\n');
    check(frame.length<=2048);
    await new Promise<void>((ok,fail)=>socket.write(frame,err=>err?fail(err):ok()));
   };
   work({valid,send,read:()=>value}).then(resolve,stop);
  });
 }finally{
  closed=true;clearTimeout(t);socket.destroy();
 }
}

export function heldCashHost(p:CashPin,approved:Host['approved'],open:(deadline:number)=>Promise<TLSSocket>):Host{
 pin(p);
 check(typeof approved==='function'&&typeof open==='function');
 async function collect(s:Session,r?:CashRequest){
  const now=Date.now(),until=r?.deadline??s.expiresMs,at=r?.requestedAt??now;
  check(Object.isFrozen(s)&&s.subject===p.owner&&s.account===p.account&&s.sha===p.scope.binding.issuerRevision&&
   s.aal==='aal2'&&isDigest(s.sessionDigest)&&Number.isSafeInteger(s.expiresMs)&&
   Number.isSafeInteger(until)&&until<=s.expiresMs&&(!r||(r.owner===s.subject&&r.account===s.account&&r.sha===s.sha)));
  const q=request(p,{action:r?'confirm':'preview',owner:s.subject,account:s.account,sha:s.sha,
   custody:s.custody,issuerDigest:s.issuerDigest,nonce:r?.nonce??randomUUID(),
   priorRevision:r?.priorRevision??null,priorDigest:r?.priorDigest??null,requestedAt:at,
   deadline:Math.min(at+15000,until,p.validUntil)});
  let timedOut=false,timer:ReturnType<typeof setTimeout>|undefined;
  try{
   const socket=await Promise.race([open(q.deadline).then(sock=>{
    if(timedOut)sock.destroy();
    return sock;
   }),new Promise<never>((_,fail)=>{
     timer=setTimeout(()=>{timedOut=true;fail(Error('private_held_cash_unverified'))},q.deadline-Date.now());
   })]);
   return await channel(socket,p,false,q.deadline,async io=>{
    await io.send(q);
    const result=await io.read();io.valid();
    return readback(p,q,result);
   });
  }catch{throw Error('private_held_cash_unverified')}
  finally{clearTimeout(timer)}
 }
 return Object.freeze({
  approved:async(c:Parameters<Host['approved']>[0],scope:IssuerScope)=>{
   pin(p);return scope===p.scope&&await approved(c,scope)===true;
  },
  refreshPreview:async(s:Session)=>{await collect(s)},
  refresh:async(s:Session,r:CashRequest)=>{check(!!r);return collect(s,r)}
 });
}
