import test from 'node:test';
import assert from 'node:assert/strict';
import {attributeBot,attributeHistoryPage} from './historyBotAttribution';

const base={row_id:'decision:1',observed_at:'2026-12-17T01:17:39Z',account_id:'test',
 record_type:'LIVE_DECISION',status:'QUALIFIED',reason_code:'direct_entry_observed_dispatch_returned',
 reason_detail:null as string|null,details:{stage:'DISPATCH',facts:{botId:'warren-buffett-delayed-cross-v1'}},
 submitted_orders:0,fill_count:'0',net_pnl_micros:null};
const db={query:async()=>{throw Error('unexpected identity lookup');}};

test('advisory dispatch history directs readers to ledger without inventing a fill',async()=>{
 const [row]=await attributeHistoryPage(db,[base]);
 assert.match(String(row?.reason_detail),/not a separate order or fill/);
 assert.equal(row?.status,'QUALIFIED');
 assert.equal(row?.submitted_orders,0);assert.equal(row?.fill_count,'0');
 assert.equal(row?.net_pnl_micros,null);assert.equal(base.reason_detail,null);
});
test('the advisory note does not overwrite recorded details or signal qualification',async()=>{
 const [detail,signal]=await attributeHistoryPage(db,[{...base,reason_detail:'recorded detail'},
  {...base,details:{...base.details,stage:'OBSERVATION'},reason_code:'qualifying_live_trigger'}]);
 assert.equal(detail?.reason_detail,'recorded detail');
 assert.equal(signal?.reason_detail,null);
});

const champion='v13-champion-2-c52-confirm53';
const blocked=(entryRefusalAudit:unknown)=>({...base,status:'BLOCKED',
 reason_code:'production_final_fee_or_quote_changed',
 details:{stage:'DISPATCH',facts:{botId:champion,entryRefusalAudit}}});

test('recorded ask above limit adds a fixed explanation only',async()=>{
 const row=blocked('final_ask_above_sealed_limit');
 // Synthetic diagnostic values are intentionally absent from the displayed detail.
 const sample={...row,details:{...row.details,diagnostic:{finalAskMicros:530000,pinnedLimitMicros:520000}}};
 const before=structuredClone(sample);
 const [result]=await attributeHistoryPage(db,[sample]);
 assert.deepEqual(result,{...before,reason_detail:'The final ask exceeded the approved price limit.',
  bot_id:champion,bot_name:'C52/C53',bot_source:'RECORDED_OBSERVATION'});
 assert.deepEqual(sample,before);
 const [missing]=await attributeHistoryPage(db,[{...sample,details:{...sample.details,facts:{botId:champion}}}]);
 assert.equal(missing?.reason_detail,null);
});

test('fee comparison and the two time checks stay distinct',async()=>{
 const rows=await attributeHistoryPage(db,['fee_comparison_refused','quote_stale_or_invalid',
  'fee_evidence_stale_or_invalid'].map(blocked));
 assert.deepEqual(rows.map(r=>r.reason_detail),['The final fee comparison failed.',
  'The final quote failed its freshness check.','The final fee evidence failed its freshness check.']);
});

test('unknown or unrelated evidence adds no text and existing detail wins',async()=>{
 const code='final_ask_above_sealed_limit',row=blocked(code);
 const rows=await attributeHistoryPage(db,[...[undefined,null,'source_changed','unknown','__proto__',
  code+' extra',[code],{code}].map(blocked),{...row,status:'ERROR'},{...row,reason_code:'other'},
  {...row,details:{...row.details,stage:'PREPARE'}},
  {...row,details:{...row.details,facts:{...row.details.facts,botId:base.details.facts.botId}}}]);
 for(const r of rows)assert.equal(r.reason_detail,null);
 const inferred=attributeBot({...row,details:{stage:'DISPATCH',releaseSha:'sample',facts:{entryRefusalAudit:code}}},
  [{execution_account_id:'test',to_bot_id:champion,approved_at:'2026-12-16T00:00:00Z',release_sha:'sample'}]);
 assert.equal(inferred.bot_source,'SELECTION_HISTORY_INFERRED');
 assert.equal(inferred.reason_detail,null);
 assert.equal(attributeBot({...row,reason_detail:'recorded'},[]).reason_detail,'recorded');
 assert.equal(attributeBot({...row,record_type:'LEDGER_INTENT',details:{...row.details,botId:champion}},[]).reason_detail,null);
});
test('V5 IOC and observation-only identities remain distinguishable in history',()=>{
 for (const [botId,name] of [['strike-quantitative-v5','STRIKE V5 Reversal'],
   ['strike-quantitative-v5-data','Warren V5 Data Collection (No Orders)']] as const){
   assert.equal(attributeBot({...base,details:{facts:{botId}}},[]).bot_name,name);
   assert.equal(attributeBot({...base,record_type:'LEDGER',details:{botId}},[]).bot_name,name);
 }
});
