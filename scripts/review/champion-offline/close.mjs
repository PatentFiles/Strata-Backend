// Additional check only after the unmodified host gates have already passed.
// The isolated container cannot turn this into an approval or a production receipt.
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {isDeepStrictEqual as same} from 'node:util';
import {context,publicRelease,guard,digest} from './source.mjs';
import {validateSet,verifyAges} from './receipt.mjs';
export function receiptLine(log,pin){
  const lines=log.split('\n').filter(l=>l.startsWith('STRATA_OWNER_COMPONENT'));
  guard(lines.length===1&&lines[0].length<=6000,'missing_or_repeated_marker');
  const match=/^STRATA_OWNER_COMPONENT ([a-f0-9]{64}) (\{.*\})$/.exec(lines[0]);
  guard(match&&digest(match[2]+'\n')===match[1],'bad_component_digest');
  const x=JSON.parse(match[2]);
  guard(JSON.stringify(x)===match[2]&&same(x,{
    sha:pin.commit,tree:pin.tree,syntheticOnly:true,orders:0,hostedProviderRead:false,
    flexActiveGrant:false,readerAndShadow:'isolated-components-passed',
    fullQualification:'BLOCKED',armStart:'NOT_CLEARED',authority:'NONE',
    stage:'restricted-synthetic-only',rows:x.rows
  })&&Array.isArray(x.rows),'scope_changed');
  validateSet(x.rows);
  for(const r of x.rows){
    guard(same(Object.keys(r),['scenario','tests','ages','stdoutSHA256'])&&
      typeof r.stdoutSHA256==='string'&&/^[a-f0-9]{64}$/.test(r.stdoutSHA256),'unbound_case');
    const ages=Object.entries(r.ages).map(([label,n])=>'RCLK '+label+' '+n);
    guard(same(verifyAges(r.scenario,ages),r.ages),'age_shape');
  }
  return match[1];
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
  try{
    guard(process.argv.length===2,'unexpected_arguments');
    context(process.env);
    const pin=publicRelease();
    const marker=receiptLine(readFileSync('proof.log','utf8'),pin);
    console.log('STRATA_RESTRICTED_SYNTHETIC_DIGEST '+marker);
  }catch{console.error('missing_or_invalid_synthetic_receipt');process.exitCode=1}
}
