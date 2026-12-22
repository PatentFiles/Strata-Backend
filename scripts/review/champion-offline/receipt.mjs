// In-memory child-process verification only. No log paths or receipt JSON supplied by callers.
import {guard,digest} from './source.mjs';
const runner='scripts/run-v13-disposable-postgres.mjs';
const owner='src/lib/strata/flexShadow.postgres.test.ts';
const recross='src/lib/strata/flexRecrossShadow.postgres.test.ts';
const positives='the same saved cents, revision and holder pin reach real simulation PREPARE and locked FINAL';
const expiry='elapsed five-second proof cannot be reused even if custody and the prepared request still exist';
const limited='original ten dollar daily loss limit still rejects a larger configured stake';
const completed='one scoped receipt survives concurrency or lost COMMIT response without a manual seed';
const off='same inert receipt reaches locked FINAL once with no adapter and no remaining reserve';
const tests={off:10,recross:107,'2001':13,'2503':13,'expired-2001':8,'lost-2503':7,'limited-2001':9};
export const order=Object.freeze(['off','recross','2001','2503','expired-2001','lost-2503','limited-2001']);
export function args(k){
  guard(order.includes(k),'unknown_scenario');
  return [runner,k==='recross'?recross:owner,...(k==='recross'||k==='off'?[]:['--owner-chain-'+k])];
}
export function parse(k,child,pin){
  guard(order.includes(k)&&child.status===0&&!child.error&&!child.signal,'case_failed');
  return output(k,child.stdout,pin);
}
export function previousOff(raw,pin){return output('off',raw,pin)}
function output(k,raw,pin){
  guard(typeof raw==='string'&&raw.length>0&&raw.length<2_000_000,'invalid_output');
  const lines=raw.replaceAll('\r\n','\n').trimEnd().split('\n');
  const count=(fn,n=1)=>guard(lines.filter(fn).length===n,'wrong_marker_count');
  count(l=>l.startsWith('{"fixtureRelease":'));
  const expected=JSON.stringify({fixtureRelease:pin.commit,tree:pin.tree,
    components:['build','direct-owner-private','private-reader'],executionAuthority:'NONE'});
  count(l=>l===expected);
  count(l=>l==='server stopped');
  guard(lines.at(-1)==='server stopped','cleanup_not_last');
  for(const [label,n] of Object.entries({pass:tests[k],tests:tests[k],fail:0,skipped:0,todo:0,cancelled:0})){
    const rows=lines.filter(l=>l.startsWith('ℹ '+label+' ')||l.startsWith('# '+label+' '));
    guard(rows.length===1&&rows[0].endsWith(' '+n)&&rows[0].split(' ').length===3,'test_count_changed');
  }
  const ownerCase=!['off','recross'].includes(k);
  count(l=>l.includes('SYNTHETIC_ONLY'),k==='off'?0:1);
  if(k!=='off')count(l=>l===(ownerCase?'OWNER_CHAIN':'FLEX_RECROSS')+'_SYNTHETIC_ONLY orders=0 executionAuthority=NONE');
  const contains=(s,n=1)=>count(l=>l.includes(s),n);
  if(k==='recross'){
    for(const c of [1500,2001,2503])contains('same committed amount '+c+' through PREPARE and FINAL');
    for(const c of [2001,2503])contains('same inert receipt across owner, claim and worker '+c);
    for(const cp of ['2001 SCOUT','2503 SCOUT','1739 CONFIRM','503 SCOUT'])
      contains('shared planner, native claim and worker final check '+cp);
    contains('change between review and claim rolls back START and leaves lease released');
    contains('expiry during a held READY lock cannot leave a review receipt');
  }
  if(k==='off')contains(off);
  if(ownerCase){
    contains(completed);
    contains('the second write failing rolls the independent review back atomically');
    contains(positives,Number(['2001','2503'].includes(k)));
    contains(expiry,Number(k==='expired-2001'));
    contains(limited,Number(k==='limited-2001'));
  }
  const ages=verifyAges(k,lines);
  return {scenario:k,tests:tests[k],ages,stdoutSHA256:digest(raw)};
}
export function verifyAges(k,lines){
  guard(order.includes(k),'unknown_scenario');
  const ownerCase=!['off','recross'].includes(k);
  const clocks=lines.filter(l=>l.startsWith('RCLK '));
  const keys=!ownerCase?[]:['initial','replacement','confirm',...(
    k==='expired-2001'?['expired']:k==='lost-2503'?[]:['beforestart','afterstart'])];
  guard(clocks.length===keys.length,'clock_count');
  const ages={};
  for(const [i,key] of keys.entries()){
    const row=/^RCLK ([a-z]+) (0|[1-9]\d{0,7})$/.exec(clocks[i]);
    guard(row&&row[1]===key,'bad_clock');
    const ms=Number(row[2]);
    if(['initial','replacement','confirm','beforestart'].includes(key))guard(ms<5000,'stale_proof');
    if(key==='expired')guard(ms>=5000,'missing_expiry');
    if(key==='afterstart')guard(ms>=ages.beforestart,'clock_moved_backward');
    ages[key]=ms;
  }
  return ages;
}
export function validateSet(rows){
  guard(rows.length===order.length&&rows.every((r,i)=>r.scenario===order[i]&&r.tests===tests[order[i]])&&
    new Set(rows.map(r=>r.stdoutSHA256)).size===order.length,'duplicate_or_incomplete_scenarios');
}
