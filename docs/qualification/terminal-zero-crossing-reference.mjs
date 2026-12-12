// Offline reference model: fictional event sequence, no venue adapter or live integration.
function candidate(s){
 if(!s.signed || s.orderStatus!=="TERMINAL" || s.filled!==0) return "prior_not_proven_zero";
 if(s.openPosition || s.reserve!==0 || s.openOrder || s.uncertain) return "account_not_flat";
 if(s.failure) return "verification_failed";
 if(!s.qualified || s.crossAt<=s.priorTerminalAt || s.crossId===s.priorCrossId || s.crossId===s.replayedCrossId) return "not_distinct";
 if(s.now<s.oldest || s.now-s.oldest>5000 || s.now>=s.close) return "stale_or_closed";
 return "would_evaluate_offline";
}
function tests(){
 const b={signed:true,orderStatus:"TERMINAL",filled:0,openPosition:false,reserve:0,openOrder:false,uncertain:false,failure:false,qualified:true,crossAt:12000,priorTerminalAt:2200,crossId:"cross2",priorCrossId:"cross1",replayedCrossId:null,oldest:12000,now:13200,close:30000};
 const cases=[
 ["distinct fresh qualifying after signed terminal zero",{},"would_evaluate_offline"],
 ["unknown prior",{orderStatus:"UNKNOWN"},"prior_not_proven_zero"],
 ["unverified terminal",{signed:false},"prior_not_proven_zero"],
 ["partial fill",{filled:1},"prior_not_proven_zero"],
 ["nonzero reserve",{reserve:1},"account_not_flat"],
 ["pending reconciliation",{uncertain:true},"account_not_flat"],
 ["still-open order",{openOrder:true},"account_not_flat"],
 ["held position",{openPosition:true},"account_not_flat"],
 ["reconciliation failure",{failure:true},"verification_failed"],
 ["duplicate original",{crossId:"cross1"},"not_distinct"],
 ["duplicate candidate",{replayedCrossId:"cross2"},"not_distinct"],
 ["cross before terminal",{crossAt:2100},"not_distinct"],
 ["not qualifying",{qualified:false},"not_distinct"],
 ["5-second stale",{now:17001},"stale_or_closed"],
 ["future input",{now:11999},"stale_or_closed"],
 ["closed market",{close:13200},"stale_or_closed"]];
 const outcomes=cases.map(([name,d,want])=>{const got=candidate({...b,...d});return {name,got,pass:got===want}});
 if(outcomes.some(x=>!x.pass))throw new Error(JSON.stringify(outcomes));
 return {kind:"reference_model_only",transport:"none",cases:outcomes.length,passed:outcomes.filter(x=>x.pass).length,outcomes};
}

console.log(JSON.stringify(tests(), null, 2));
