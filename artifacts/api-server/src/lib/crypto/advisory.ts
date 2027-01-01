import type {Pool} from '@workspace/db';
import type {IntelligenceSnapshot} from './intelligence';
import {marketRegime} from './swarm';
import {record} from './catalog';
import {check} from './mandate';

type Review={provider:'local'|'astra';at:number;assessment:'uncertain'|'risk'|'stable';note:string};
let last:Review|null=null, next=0, busy=false;
export function advisoryStatus(now=Date.now()){
  return {review:last&&now>=last.at&&now-last.at<=900000?last:null,orderAuthority:false,model:'gpt-6.3-astra'};
}
export function parseReview(text:string,provider:Review['provider'],at:number):Review{
  const r=record(JSON.parse(text));
  const a=r.assessment;
  check((a==='uncertain'||a==='risk'||a==='stable')&&typeof r.note==='string'&&r.note.length>0&&r.note.length<=320,'invalid_review');
  return {provider,at,assessment:a,note:r.note};
}
// No prompts, account identifiers, raw articles or credentials from the client.
// This module has no signer, router, strategy mutation or transaction capability.
export async function reviewMarket(pool:Pool,snapshot:IntelligenceSnapshot,env=process.env,send=fetch){
  const now=Date.now();
  if(busy||now<next||env.STRATA_CRYPTO_REVIEW_ENABLED!=='true'||snapshot.health==='unavailable'||
    now-snapshot.observedAt>30000||now<snapshot.observedAt||!snapshot.prices.some(p=>p.asset==='ETH-USD'&&!p.stale&&p.priceUsdMicros&&p.priceUsdMicros>0n))return;
  const history=snapshot.history.slice(-16).map(BigInt);
  const regime=marketRegime(history);
  if(regime==='unavailable')return;
  busy=true;next=now+300000;
  try{
    const input=JSON.stringify({regime,priceMicros:history.map(String),ethMentions:snapshot.social?.mentions??null,
      whaleTransfers:snapshot.whales.length,availableQuotes:snapshot.quotes.filter(q=>q.executable&&!q.stale).length});
    const prompt='Assess uncertainty of this ETH market snapshot. Never give orders or trading instructions. Return only JSON with assessment (uncertain, risk, or stable) and note (1-320 characters). '+input;
    const opts={method:'POST',redirect:'error' as const,signal:AbortSignal.timeout(25000)};
    const local=env.STRATA_CRYPTO_OLLAMA_MODEL;
    if(local&&/^[a-zA-Z0-9._:/-]{1,96}$/.test(local)&&!local.toLowerCase().includes('cloud')){
      try{
        const response=await send('http://127.0.0.1:11434/api/chat',{...opts,headers:{'content-type':'application/json'},
          body:JSON.stringify({model:local,format:'json',stream:false,messages:[{role:'user',content:prompt}],options:{num_predict:200}})});
        check(response.ok,'local_unavailable');
        const v=record(record(await response.json()).message).content;
        last=parseReview(String(v),'local',now);
      }catch{last=null;}
    }
    const key=env.STRATA_CRYPTO_ASTRA_KEY;
    const limit=Number(env.STRATA_CRYPTO_ASTRA_MAX_CALLS_UTC);
    if(!key||env.STRATA_CRYPTO_ASTRA_APPROVED!=='true'||!Number.isSafeInteger(limit)||limit<1||limit>288||
      !(regime==='volatile'||(last?.at===now&&last.assessment==='uncertain')))return;
    // Count before sending. Timeouts and ambiguous replies never get free retries.
    const claim=await pool.query(`INSERT INTO private.strata_crypto_ai_usage_v2 AS u (day_utc,requests)
      VALUES ((now() AT TIME ZONE 'UTC')::date,1)
      ON CONFLICT(day_utc) DO UPDATE SET requests=u.requests+1 WHERE u.requests<$1 RETURNING requests`,[limit]);
    if(claim.rowCount!==1)return;
    const response=await send('https://api.openai.com/v1/responses',{...opts,signal:AbortSignal.timeout(45000),
      headers:{'content-type':'application/json',authorization:'Bearer '+key},
      body:JSON.stringify({model:'gpt-6.3-astra',input:prompt,max_output_tokens:1200,store:false,reasoning:{effort:'low'},text:{format:{type:'json_object'}}})});
    check(response.ok,'astra_unavailable');
    const body=record(await response.json());
    check(body.status==='completed'&&Array.isArray(body.output),'incomplete_review');
    const text=body.output.flatMap(item=>{const msg=record(item);return msg.type==='message'&&Array.isArray(msg.content)?msg.content:[];})
      .find(item=>record(item).type==='output_text');
    last=parseReview(String(record(text).text),'astra',now);
  }finally{busy=false;}
}
