import {resolve} from 'node:path';
export function isolatedDatabase(root,observer){
 const lib=resolve(root,'artifacts/api-server/src/lib/strata');
 const allowed=new Set(['kalshiBalanceQuota.ts','kalshiMemberReadBudget.ts'].map(f=>resolve(lib,f)));
 return {name:'reject-ambient-pool',setup(b){
   b.onResolve({filter:/^@workspace\/db$/},args=>observer&&allowed.has(args.importer)
    ?{path:resolve(root,'docs/qualification/renewal-quota.review.ts')}
    :{path:'closed',namespace:'closed'});
   b.onLoad({filter:/.*/,namespace:'closed'},()=>({contents:'export const pool=new Proxy({}, {get(){throw Error("ambient_db_forbidden")}});export const db=pool,microLiveFeeVerificationTable=pool,microLiveConfigTable=pool;',loader:'ts'}));
 }};
}
