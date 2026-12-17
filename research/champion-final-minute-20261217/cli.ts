import {main} from './journal';
void main(process.argv.slice(2)).catch(e=>{console.error(JSON.stringify({ok:false,reason:e instanceof Error&&/^[A-Z0-9_]+$/.test(e.message)?e.message:'REPLAY_FAILED',ordersSubmitted:0}));process.exitCode=1;});
