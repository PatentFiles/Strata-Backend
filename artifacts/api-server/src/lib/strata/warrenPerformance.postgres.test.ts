import test from 'node:test';import assert from 'node:assert/strict';import {pool} from '@workspace/db';
import {readWarrenPerformance} from '../warren-runtime/v1/experiments/performance';
import {WARREN_PROFILES,experimentDigest} from '../warren-runtime/v1/experiments/profiles';
const url=process.env.V13_DISPOSABLE_DATABASE_URL;assert.ok(url&&url===process.env.DATABASE_URL&&/^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/.test(url));
const A='11111111-1111-4111-8111-111111111111',B='22222222-2222-4222-8222-222222222222',W='warren-buffett-delayed-cross-v1';
const e={version:'WARREN_EXPERIMENT_SELECTION_V1',profile:WARREN_PROFILES.persistent_exit_v1,profileHash:experimentDigest(WARREN_PROFILES.persistent_exit_v1),revision:1,selectionId:'33333333-3333-4333-8333-333333333333',policyHash:'a'.repeat(64),calibrationDigest:null};
test('native performance SQL counts actual closed Warren positions once with owner scope and exact fees',async()=>{try{
 await pool.query(`DROP TABLE IF EXISTS public.v13_production_event,public.v13_production_position,public.v13_production_intent,public.v13_production_account CASCADE;
 CREATE TABLE public.v13_production_account(id text PRIMARY KEY,owner_user_id uuid,subaccount int,exchange_index int);
 CREATE TABLE public.v13_production_intent(id text PRIMARY KEY,account_id text,parent_id text,kind text,terminal boolean,filled_hundredths bigint,decision jsonb);
 CREATE TABLE public.v13_production_position(id text PRIMARY KEY,account_id text,quantity_hundredths bigint,realized_pnl_micros bigint);
 CREATE TABLE public.v13_production_event(account_id text,intent_id text,kind text,payload jsonb,occurred_at timestamptz);`);
 await pool.query('INSERT INTO public.v13_production_account VALUES(\'a\',$1,1,2),(\'b\',$2,1,2)',[A,B]);
 const now=Date.now();
 for(const [id,account,bot,net,open,missing] of [['one','a',W,1000000,false,false],['two','a',W,-2000000,false,true],['foreign','b',W,99900000,false,false],['champion','a','v13-champion-2-c52-confirm53',88800000,false,false],['open','a',W,0,true,false]] as const){
  await pool.query('INSERT INTO public.v13_production_intent VALUES($1,$2,NULL,\'ENTRY\',true,100,$3)',[id,account,JSON.stringify({source:{bot_strategy_id:bot},warrenExperiment:e})]);
  await pool.query('INSERT INTO public.v13_production_position VALUES($1,$2,$3,$4)',[id,account,open?100:0,net]);
  await pool.query('INSERT INTO public.v13_production_intent VALUES($1,$2,$3,\'EXIT\',true,100,\'{}\')',[id+'-exit',account,id]);
  await pool.query('INSERT INTO public.v13_production_event VALUES($1,$2,\'FILL\',$3,$4),($1,$5,\'FILL\',$6,$7)',[account,id,JSON.stringify({action:'BUY',feeMicros:'10000'}),new Date(now-10000),id+'-exit',JSON.stringify({action:'SELL',...(missing?{}:{feeMicros:'20000'})}),new Date(now-1000)]);
 }
 const r=await readWarrenPerformance(pool,A,now);assert.equal(r.closedTrades,2);assert.equal(r.groups.length,1);assert.equal(r.groups[0].netPnlMicros,'-1000000');assert.equal(r.groups[0].feesMicros,null);assert.equal(r.groups[0].tradesWithUnavailableFees,1);assert.equal(r.groups[0].meanHoldingMs,9000);
 const other=await readWarrenPerformance(pool,B,now);assert.equal(other.closedTrades,1);assert.equal(other.groups[0].netPnlMicros,'99900000');assert.equal(other.groups[0].feesMicros,'30000');
 assert.equal(r.dailyProfitForecast,null);assert.equal(r.includesUnrealizedPnl,false);
 }finally{await pool.end();}});
