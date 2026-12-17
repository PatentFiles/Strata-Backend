import test from 'node:test';import assert from 'node:assert/strict';
import {qualificationConfiguration,qualificationHttp} from './champion-hosted-qualification.mjs';
const identity='11111111-1111-4111-8111-111111111111',sha='a'.repeat(40);
const env={NODE_ENV:'production',STRATA_CHAMPION_HOSTED_QUALIFICATION:'true',STRATA_EXECUTION_RUNTIME_ROLE:'QUALIFICATION',STRATA_OFFLINE_ORDERS_DISABLED:'true',
 LIVE_EXECUTION_ENABLED:'false',V13_PRODUCTION_EXECUTION_ENABLED:'false',FORWARD_TEST_PRODUCTION_WORKER_ENABLED:'false',RAILWAY_GIT_COMMIT_SHA:sha,RAILWAY_GIT_BRANCH:'review/candidate',
 RAILWAY_DEPLOYMENT_ID:identity,RAILWAY_SERVICE_ID:identity,RAILWAY_ENVIRONMENT_ID:identity,DATABASE_URL:'postgres://db.'+'a'.repeat(20)+'.supabase.co:5432/postgres'};
test('qualification keeps genuine candidate identity and rejects execution authority and poolers',()=>{
 assert.equal(qualificationConfiguration(env).branch,'review/candidate');
 for(const change of [{LIVE_EXECUTION_ENABLED:'true'},{STRATA_EXECUTION_RUNTIME_ROLE:'CHAMPION'},{STRATA_OFFLINE_ORDERS_DISABLED:'false'},
 {KALSHI_INDEX2_PRIVATE_KEY:'secret'},{KALSHI_PROVISIONING_API_KEY_ID:'secret'},{SUPABASE_SERVICE_ROLE_KEY:'secret'},
 {DATABASE_URL:'postgres://pooler.supabase.com:6543/postgres'},{DATABASE_URL:env.DATABASE_URL+'?options=-cfoo'},
 {STRATA_RAILWAY_ROUTED_CUTOVER:'true'},{STRATA_CHAMPION_FRESH_AFTER_REFUSAL_ENABLED:'true'},{RAILWAY_GIT_COMMIT_SHA:'wrong'}])assert.throws(()=>qualificationConfiguration({...env,...change}));
});
test('hosted proof listener cannot execute POST, owner control or any application route',()=>{
 const handler=qualificationHttp({ok:true,ordersSubmitted:0,financialWrites:0,livePromotionAuthorized:false});
 for(const [method,path,status] of [['GET','/api/healthz',200],['GET','/qualification',200],['POST','/api/healthz',405],['POST','/api/strata/me/start-prepared',405],['GET','/api/strata/me',404]]){
  let code,body;const res={setHeader(){},writeHead(c){code=c;},end(b){body=JSON.parse(b);}};handler({method,url:path},res);assert.equal(code,status);if(status===200)assert.equal(body.livePromotionAuthorized,false);
 }
});
