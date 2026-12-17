import test from 'node:test';
import assert from 'node:assert/strict';
import {attributeHistoryPage} from './historyBotAttribution';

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
