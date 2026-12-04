import {cli} from './journal';
cli(process.argv.slice(2)).catch((error:unknown)=>{
 const code=error instanceof Error&&/^[A-Z0-9_]+$/.test(error.message)?error.message:'REPLAY_FAILED';
 console.error(JSON.stringify({ok:false,code,executionAuthority:'NONE',liveRolloutEnabled:false}));process.exitCode=2;
});
