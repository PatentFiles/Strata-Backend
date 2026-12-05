import assert from "node:assert/strict";
import test from "node:test";
import {Sign} from "node:crypto";
import {runEconomicDischargeFullCycle} from "../src/lib/strata/heldSupervisorDispatch.postgres.fixture";

test("a signed entry loses its pinned BRTI event before the order transport",async t=>{
 const mode=process.env.STRATA_FIXTURE_BRTI_FEE;
 assert.ok(mode==="reviewed"||mode==="durable");
 const orderSigners=new WeakSet();
 const {sign,update}=Sign.prototype;
 let connection,invalidations=0;
 t.mock.method(Sign.prototype,"update",function(message,...args){
  if(typeof message==="string" && /^\d+POST\/trade-api\/v2\/portfolio\/events\/orders$/.test(message))orderSigners.add(this);
  return update.call(this,message,...args);
 });
 t.mock.method(Sign.prototype,"sign",function(...args){
  const result=sign.apply(this,args);
  if(orderSigners.has(this)){
   assert.ok(connection);
   if(mode==="reviewed")connection();else connection.gap();
   invalidations++;
  }
  return result;
 });
 await runEconomicDischargeFullCycle({onFeed:value=>{connection=value;}},undefined,mode==="durable");
 assert.equal(invalidations,1);
});
