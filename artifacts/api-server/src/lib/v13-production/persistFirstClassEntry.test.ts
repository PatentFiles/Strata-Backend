import assert from "node:assert/strict";
import test from "node:test";
import {ProductionLedger, type Account} from "./ledger";
import type {PoolClient,Pool} from "@workspace/db";

const uuid="11111111-1111-4111-8111-111111111111";
const claim={id:uuid,at:new Date("2026-01-01T01:02:03.456Z")};
const account={id:"first-test",owner_user_id:uuid,blocked_reason:null,
 cash_micros:"45000000",reserved_micros:"14580000",net_funding_micros:"0"} as Account;
const updated={command:"UPDATE",rowCount:1};
const totals={net:"0",amount:"14580000"};
const selected={command:"SELECT",rowCount:1,rows:[totals]};
function fixture(result:unknown){
 const calls:string[]=[];
 const tx={query:async(sql:string)=>{calls.push(sql);return result;}} as unknown as PoolClient;
 const ledger=new ProductionLedger({} as Pool,account.id);
 ledger.currentTransaction=()=>tx;
 return {ledger,tx,calls};
}
test("claim preserves order, milliseconds and both update counts, without committing",async()=>{
 const {ledger,tx,calls}=fixture([updated,updated]);
 await ledger.persistFirstClassEntry(tx,account,claim);
 assert.equal(calls.length,1);
 const parts=calls[0]!.split(";");
 assert.equal(parts.length,2);
 assert.match(parts[0]!,/^UPDATE v13_production_intent .*'2026-01-01T01:02:03.456Z'/);
 assert.match(parts[0]!,/AND state='PREPARED'/);
 assert.match(parts[1]!,/^ UPDATE v13_production_account .*cash_micros='45000000'/);
 assert.match(parts[1]!,/revision=revision\+1/);
});
test("both claim updates must succeed without hidden retries",async()=>{
 for(const result of [[updated],[updated,{...updated,rowCount:0}],[{...updated,rowCount:2},updated],[selected,updated]]){
  const {ledger,tx,calls}=fixture(result);
  await assert.rejects(ledger.persistFirstClassEntry(tx,account,claim),/claim_incomplete/);
  assert.equal(calls.length,1);
 }
});
test("reserve runs the existing conservation projection after the write and propagates rejection",async()=>{
 const {ledger,tx,calls}=fixture([updated,selected]);
 ledger.verifyConservation=(a,r)=>{assert.equal(a,account);assert.equal(r,totals);throw Error("totals_mismatch");};
 await assert.rejects(ledger.persistFirstClassEntry(tx,account),/totals_mismatch/);
 assert.equal(calls.length,1);
 const [,select]=calls[0]!.split(";");
 assert.equal(select?.trim(),ledger.conservationRead(account)[0].replaceAll("$1","'first-test'").replaceAll("$2","'"+uuid+"'"));
 assert.match(select!,/strata_owner_cash_flow_receipt/);
});
test("no cross-transaction, alternate account or free text enters the message",async()=>{
 const {ledger,tx,calls}=fixture([]);
 await assert.rejects(ledger.persistFirstClassEntry({} as PoolClient,account),/scope_invalid/);
 for(const patch of [{id:"other"},{owner_user_id:uuid+"'"},{blocked_reason:"hold"},{cash_micros:"1;--"},{reserved_micros:"1.0"}]){
  await assert.rejects(ledger.persistFirstClassEntry(tx,{...account,...patch}),/scope_invalid/);
 }
 await assert.rejects(ledger.persistFirstClassEntry(tx,account,{...claim,id:uuid+"'"}),/claim_invalid/);
 assert.equal(calls.length,0);
});

