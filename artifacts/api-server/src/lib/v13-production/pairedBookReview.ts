// Offline only. Never imported by the worker. The last REST snapshot and a
// sequenced public observation are different evidence, even if prices agree.
type Level = [ticks:number, quantityHundredths:number];
type TimeAxis = "LOCAL_ADMISSION_MS"|"EXCHANGE_EVENT_MS";
const integer=(n:unknown):n is number=>Number.isSafeInteger(n)&&Number(n)>=0;
const check=(ok:unknown)=>{if(!ok)throw Error("invalid_tape");};
const unavailable=(reason:string)=>({status:"UNAVAILABLE" as const,reason,executionVerified:false});

/** Align a known millisecond timestamp, never a guessed time, after matching
 * owner/account/release/source/market in retained evidence. Do not feed in
 * rounded second timestamps. A higher clock confirms an action retrospectively.
 * No later price or quantity is carried backward across that boundary.
 */
export function reviewPairedTail(input:unknown,atMs:number,axis:TimeAxis,precision:"ms"|"s"){
 if(precision!=="ms"||!integer(atMs)||atMs===0)return unavailable("time_precision");
 if(axis!=="LOCAL_ADMISSION_MS"&&axis!=="EXCHANGE_EVENT_MS")return unavailable("time_axis");
 try{
  const t=input as {status:string;origin:string;sid:number;before:number[];changes:number[][];
   yesEnd:Level[];noEnd:Level[];yesEndCount:number;noEndCount:number;observedThrough:number};
  if(t?.status!=="SEQUENCED_TAIL")return unavailable("no_sequence");
  check(t.origin==="RESEARCH_WS"&&integer(t.sid)&&Array.isArray(t.before)&&t.before.length===4&&
   Array.isArray(t.changes)&&t.changes.length>0&&t.changes.length<=64);
  const rows=[t.before,...t.changes],ix=axis==="LOCAL_ADMISSION_MS"?3:2;
  for(const [i,r] of rows.entries()){
   check(Array.isArray(r)&&r.length===(i===0?4:6)&&r.slice(0,4).every(integer)&&
    r[2]!>0&&r[2]!<=r[3]!&&r[3]!-r[2]!<=5000);
   if(i===0)continue;
   const p=rows[i-1]!;
   check(r[0]===p[0]!+1&&r[1]!>=p[1]!&&r[2]!>=p[2]!&&r[3]!>=p[3]!&&
    Number.isSafeInteger(r[4])&&Math.abs(r[4]!)>0&&Math.abs(r[4]!)<10000&&
    Number.isSafeInteger(r[5])&&Math.abs(r[5]!)>0&&Math.abs(r[5]!)<=1e9);
  }
  check(t.observedThrough===rows[rows.length-1]![3]);
  if(rows.some(r=>r[ix]===atMs))return unavailable("timestamp_tie");
  const hi=rows.findIndex(r=>r[ix]!>atMs);
  if(hi<1)return unavailable("not_bracketed");
  const left=rows[hi-1]!,right=rows[hi]!;
  if(right[1]===left[1])return unavailable("same_action_in_progress");
  if(right[ix]!-left[ix]!>2500||right[2]!-left[2]!>5000)return unavailable("stale_bracket");
  const ladder=(end:Level[],count:number,sign:number)=>{
   check(Array.isArray(end)&&end.length<=80&&integer(count)&&count<=1000&&count>=end.length);
   const out=new Map<number,number>();
   const touched=new Set(t.changes.map(d=>d[4]));
   let previous=10000,untouched=0;
   for(const [p,q] of end){
    check(integer(p)&&p>0&&p<previous&&integer(q)&&q>0&&q<=1e9);
    if(!touched.has(sign*p))untouched++;
    previous=p;out.set(p,q);
   }
   if(count>end.length)check(untouched===16);
   let total=count;
   for(let i=rows.length-1;i>=hi;i--){
    const d=rows[i]!,p=sign*d[4]!;
    if(p<=0)continue;
    const current=out.get(p)??0,earlier=current-d[5]!;
    check(integer(earlier)&&earlier<=1e9);
    if(current===0)total++;if(earlier===0)total--;
    if(earlier>0)out.set(p,earlier);else out.delete(p);
    check(total>=out.size&&total<=1000);
   }
   return {levels:[...out.entries()].sort((a,b)=>b[0]-a[0]).slice(0,16),total};
  };
  const y=ladder(t.yesEnd,t.yesEndCount,1),n=ladder(t.noEnd,t.noEndCount,-1);
  const yes=y.levels[0]?.[0],no=n.levels[0]?.[0];
  if(!yes||!no||yes+no>=10000)return unavailable("one_sided_or_crossed");
  return {status:"BRACKETED_OBSERVATION" as const,executionVerified:false,axis,atMs,
   sid:t.sid,prior:left.slice(0,4),following:right.slice(0,4),yesAsk:10000-no,noAsk:10000-yes,
   yesBids:y.levels,noBids:n.levels,yesLevels:y.total,noLevels:n.total,
   truncated:y.total>16||n.total>16};
 }catch{return unavailable("invalid_tape");}
}
