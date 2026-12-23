import test from "node:test";
import assert from "node:assert/strict";
import {diagnoseHistoricalExitRollout} from "./historicalExitRolloutDiagnosis";

const OWNER="11111111-1111-4111-8111-111111111111";
type Fixture={accounts?:number;unresolved?:number;canonical_exits?:number;open_positions?:number;undischarged_exit_markers?:number};
function db(f:Fixture={}) {
 const calls:{sql:string;args:unknown[]}[]=[];
 const input={accounts:1,unresolved:3,canonical_exits:3,open_positions:0,undischarged_exit_markers:0,...f};
 return {
  calls,
  async query(sql:string,args:unknown[]=[]){
   calls.push({sql,args});
   assert.deepEqual(args,[OWNER]);
   assert.match(sql,/a\.owner_user_id=\$1::uuid/);
   assert.match(sql,/private\.strata_has_economic_exit_discharge/);
   assert.match(sql,/i\.kind='EXIT'/);
   assert.match(sql,/i\.filled_hundredths=0/);
   assert.match(sql,/i\.exchange_order_id IS NULL/);
   assert.match(sql,/a\.execution_enabled=false/);
   assert.match(sql,/a\.kill_switch=true/);
   assert.match(sql,/a\.reserved_micros=0/);
   assert.match(sql,/a\.blocked_reason IS NULL/);
   assert.match(sql,/strata_emergency_exit_reservations/);
   assert.doesNotMatch(sql,/\b(UPDATE|INSERT|DELETE|TRUNCATE|ALTER|GRANT|DROP)\b/i);
   return {rows:[input]};
  },
 };
}
test("three verified, settled, zero-cash-risk EXIT receipts identify a disabled rollout only",async()=>{
 const fake=db();
 const diagnosis=await diagnoseHistoricalExitRollout(fake,OWNER,false);
 assert.equal(diagnosis?.verifiedLegacyExits,3);
 assert.equal(diagnosis?.reason,"commissioning_cash_verified_exit_discharge_rollout_disabled");
 assert.equal(diagnosis?.tradingAuthorized,false);
 assert.equal(diagnosis?.cashWritten,false);
 assert.equal(diagnosis?.ordersSubmitted,0);
 assert.equal(diagnosis?.originalTransportUnknown,true);
 assert.equal(fake.calls.length,1);
});
test("enabled rollout never claims successful CASH reconciliation or order finality",async()=>{
 const result=await diagnoseHistoricalExitRollout(db(),OWNER,true);
 assert.equal(result?.reason,"commissioning_cash_verified_exit_still_requires_signed_history");
 assert.equal(result?.originalTransportUnknown,true);
 assert.equal(result?.tradingAuthorized,false);
});
test("extra unresolved ENTRY or undisclosed exit cannot be ignored",async()=>{
 const result=await diagnoseHistoricalExitRollout(db({unresolved:4}),OWNER,true);
 assert.equal(result?.reason,"commissioning_cash_history_needs_account_review");
 assert.equal(result?.tradingAuthorized,false);
});
test("foreign account, uncommissioned, held cash, open position, malformed count, absent exit fail closed",async()=>{
 for(const row of [{accounts:0},{accounts:2},{open_positions:1},
   {unresolved:0},{canonical_exits:0},{unresolved:-1},{unresolved:2,canonical_exits:3}]){
  const result=await diagnoseHistoricalExitRollout(db(row),OWNER,false);
  if(row.unresolved===2)assert.equal(result?.reason,"commissioning_cash_history_needs_account_review");
  else assert.equal(result,null);
 }
 assert.equal(await diagnoseHistoricalExitRollout(db(),"not-a-uuid",false),null);
});

test("unresolved protective EXIT marker keeps account under review despite canonical intent receipts",async()=>{
 const diagnosis=await diagnoseHistoricalExitRollout(db({undischarged_exit_markers:1}),OWNER,false);
 assert.equal(diagnosis?.reason,"commissioning_cash_history_needs_account_review");
 assert.equal(diagnosis?.tradingAuthorized,false);
});
