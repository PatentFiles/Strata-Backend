import test from 'node:test';
import assert from 'node:assert/strict';
// Node's native test runner requires the source extension at runtime.
const route = new URL('./stoppedSignerRoute.ts', import.meta.url);
const {stoppedSignerConnection}: typeof import('./stoppedSignerRoute') = await import(route.href);

const ca='-----BEGIN CERTIFICATE-----\nfixture\n-----END CERTIFICATE-----';
const user='strata_api_login_20261125',project='wqsmfbzfbiilhtzpqbrb';
const endpoint='postgresql://'+user+'.'+project+':fixture%3Avalue@aws-0-us-west-2.pooler.supabase.com:5432/postgres?sslmode=require';
test('the signer has one direct, authenticated connection without changing the API pool',()=>{
 const env=Object.freeze({DATABASE_URL:endpoint,STRATA_DATABASE_CA_CERT:ca});
 const config=stoppedSignerConnection(env);
 assert.equal(env.DATABASE_URL,endpoint);
 assert.equal(config.host,'db.'+project+'.supabase.co');
 assert.deepEqual(config.ssl,{ca,servername:config.host,rejectUnauthorized:true});
 assert.equal(config.user,user);
 assert.equal(config.database,'postgres');
 assert.equal(config.port,5432);
 assert.equal(config.max,1);
 assert.equal(config.password,'fixture:value');
 assert.equal(config.connectionString,undefined);
});
test('alternate accounts, projects, hosts, TLS overrides and missing trust fail closed',()=>{
 for(const url of [endpoint.replace(user,'postgres'),endpoint.replace(project,'f'.repeat(20)),
    endpoint.replace('supabase.com','invalid.example'),endpoint+'&host=elsewhere',endpoint+'&options=x',
    endpoint.replace('require','no-verify'),endpoint.replace('require','disable'),
    endpoint.replace('/postgres?','/another?'),endpoint.replace('5432','1234'),endpoint+'&sslrootcert=x']){
   assert.throws(()=>stoppedSignerConnection({DATABASE_URL:url,STRATA_DATABASE_CA_CERT:ca}),
    {message:'stopped_signer_connection_unavailable'});
 }
 for(const extra of [{STRATA_DATABASE_CA_CERT:''},{NODE_TLS_REJECT_UNAUTHORIZED:'0'}]){
   assert.throws(()=>stoppedSignerConnection({DATABASE_URL:endpoint,STRATA_DATABASE_CA_CERT:ca,...extra}));
 }
});
