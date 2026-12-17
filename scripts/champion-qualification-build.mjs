import assert from 'node:assert/strict';import {spawnSync} from 'node:child_process';
import {ensureExactBuildCheckout} from './railway-build.mjs';
import {qualificationConfiguration} from './champion-hosted-qualification.mjs';
/** Builds the candidate's actual Git tree; it does not pretend a PR is main.
 * Production launcher still requires protected main. This target has no API
 * app listener and no exchange credentials or order endpoint. */
try{
 qualificationConfiguration(process.env,false);
 const identity=ensureExactBuildCheckout();
 console.log(JSON.stringify({event:'champion_qualification_build',...identity,branch:process.env.RAILWAY_GIT_BRANCH,ordersDisabled:true,productionPromotion:false}));
 const command=process.platform==='win32'?'pnpm.cmd':'pnpm';
 const r=spawnSync(command,['--filter','@workspace/api-server','run','build'],{stdio:'inherit',shell:command.endsWith('.cmd')});
 if(r.error||r.status!==0)throw Error('qualification_build_failed');
}catch(e){console.error(e instanceof Error?e.message:'qualification_build_failed');process.exitCode=1;}
