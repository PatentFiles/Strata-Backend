import test from "node:test";
import assert from "node:assert/strict";
import {isLockedExactPreparedExit} from "./executor";
import {digest} from "./types";

const scope={accountId:"test-account",parentId:"test-parent",market:"KXBTC15M-TEST",side:"YES"};
const row=()=> {
 const id="33333333-3333-4333-8333-333333333333",client_order_id="v13p-"+id;
 const request={market:scope.market,side:scope.side,action:"SELL",reduceOnly:true,timeInForce:"IOC",clientOrderId:client_order_id};
 const decision={},policy_hash="hash",fee_fingerprint="fee";
 return {id,client_order_id,account_id:scope.accountId,parent_id:scope.parentId,kind:"EXIT",market:scope.market,side:scope.side,
  state:"PREPARED",terminal:false,dispatch_at:null,exchange_order_id:null,marker_exists:false,filled_hundredths:"0",reserved_micros:"0",exit_fee_micros:"0",
  request,decision,policy_hash,fee_fingerprint,capability_digest:digest({id,request,decision,policyHash:policy_hash,fee:fee_fingerprint})};
};
type Row=Parameters<typeof isLockedExactPreparedExit>[0];
test("exact untouched prepared exit stays pending; contradictions are not softened",()=>{
 const inspect=(r:unknown)=>isLockedExactPreparedExit(r as Row,scope);
 assert.equal(inspect(row()),true);
 for(const delta of [{marker_exists:true},{marker_exists:null},{state:"DISPATCHED"},{state:"UNKNOWN"},
  {dispatch_at:new Date()},{exchange_order_id:"venue"},{"filled_hundredths":"100"},{account_id:"other"},
  {parent_id:"other"},{side:"NO"},{market:"KXBTC15M-OTHER"},{terminal:true},
  {capability_digest:"wrong"},{exit_fee_micros:"1"}])
   assert.equal(inspect({...row(),...delta}),false,JSON.stringify(delta));
 assert.equal(inspect({...row(),reserved_micros:"5"}),false);
 const bad=row(); bad.request.reduceOnly=false;
 assert.equal(inspect(bad),false);
});
