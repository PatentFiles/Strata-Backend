// Local to the managed operator host. Files contain challenge references
// only. The caller supplies an existing private directory on durable storage.
import {openSync,closeSync,constants as flags,writeFileSync,readFileSync,fsyncSync,
 fstatSync,lstatSync,realpathSync} from 'node:fs';
import type {ManagedRenewalJournal,RenewalReference} from './renewal-coordinate.review';

const digest=(s:unknown)=>typeof s==='string'&&/^[0-9a-f]{64}$/.test(s);
const nonce=(s:unknown)=>typeof s==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(s);
function guard(ok:unknown):asserts ok {if(ok!==true)throw Error('private_renewal_journal_required')}
function valid(r:{digest:string;operatorPid:number}){
 guard(digest(r.digest)&&Number.isSafeInteger(r.operatorPid)&&r.operatorPid>0);
}

export function openRenewalJournal(directory:string):ManagedRenewalJournal&{
 recover:(plan:string)=>RenewalReference
}{
 const uid=process.getuid?.();
 guard(uid!==undefined&&typeof directory==='string'&&directory.startsWith('/')&&directory!=='/'&&
   Number.isInteger(flags.O_NOFOLLOW)&&Number.isInteger(flags.O_DIRECTORY)&&flags.O_NOFOLLOW>0&&flags.O_DIRECTORY>0);
 function verify(){
   const st=lstatSync(directory);
   guard(st.isDirectory()&&st.uid===uid&&(st.mode&0o7777)===0o700&&realpathSync(directory)===directory);
   return st;
 }
 const original=verify();
 function checkedDirectory(){
   const st=verify();guard(st.dev===original.dev&&st.ino===original.ino);
   const dir=openSync(directory,flags.O_DIRECTORY|flags.O_RDONLY|flags.O_NOFOLLOW);
   try{const x=fstatSync(dir);guard(x.ino===st.ino&&x.dev===st.dev);return dir}
   catch(e){closeSync(dir);throw e}
 }
 function file(plan:string,suffix:'reserve'|'challenge',content?:string){
   guard(digest(plan));
   const dir=checkedDirectory();
   try{
     const fd=openSync(directory+'/'+plan+'.'+suffix,flags.O_NOFOLLOW|flags.O_NONBLOCK|
       (content===undefined?flags.O_RDONLY:flags.O_CREAT|flags.O_EXCL|flags.O_WRONLY),0o600);
     try{
       const s=fstatSync(fd);
       guard(s.isFile()&&s.uid===uid&&(s.mode&0o7777)===0o600&&s.nlink===1&&s.size<512);
       if(content===undefined)return readFileSync(fd,'utf8');
       writeFileSync(fd,content,'utf8');fsyncSync(fd);
     }finally{closeSync(fd)}
     fsyncSync(dir);
     return undefined;
   }finally{closeSync(dir)}
 }
 const receipt=(r:RenewalReference)=>JSON.stringify({digest:r.digest,operatorPid:r.operatorPid,nonce:r.nonce});
 const reserve=(r:{digest:string;operatorPid:number})=>JSON.stringify({digest:r.digest,operatorPid:r.operatorPid});
 function recover(plan:string){
   try{
     const text=file(plan,'challenge');guard(typeof text==='string'&&text.length>0);
     const r=JSON.parse(text) as RenewalReference;
     valid(r);guard(nonce(r.nonce)&&r.digest===plan&&text===receipt(r)&&file(plan,'reserve')===reserve(r));
     return Object.freeze(r);
   }catch{throw Error('renewal_journal_unconfirmed_no_retry')}
 }
 return Object.freeze({
   async reserve(r:Parameters<ManagedRenewalJournal['reserve']>[0]){
     try{valid(r);file(r.digest,'reserve',reserve(r));return true}catch{return false}
   },
   async record(r:RenewalReference){
     try{
       valid(r);guard(nonce(r.nonce)&&file(r.digest,'reserve')===reserve(r));
       file(r.digest,'challenge',receipt(r));
       return recover(r.digest).nonce===r.nonce;
     }catch{return false}
   },recover
 });
}
