import {evaluateV13Strategy,type V13Decision} from '../base-strategy/index';
import {canonical,requireProof} from '../v13-production/types';
import {experimentFromParent,verifiedExperiment,type WarrenExperiment} from './profiles';
import {verifyWarrenExitProof} from './exitPolicy';
import {assessValueQuote,type ValueBounds} from './valuePolicy';
import type {DirectEvaluation,DirectHeldEvaluation} from '../v13-production/directEntrySource';
export function ownedWarrenExit(source:DirectHeldEvaluation|Record<string,any>,parent:Record<string,unknown>,pos:{id:string;market:string;side:string}):Omit<V13Decision,'positionExitReason'>&{positionExitReason:V13Decision['positionExitReason']|'Settlement value deteriorated'}{
 const legacy=evaluateV13Strategy({marketTicker:pos.market,btcPrice:source.btc_price,target:source.target,previousBuffer:null,
  velocity:source.velocity,upOffer:source.up_offer,downOffer:source.down_offer,freshness:'current',position:{status:'open',direction:pos.side==='YES'?'up':'down'}});
 const selected=experimentFromParent(parent);
 if(source.warren_experiment!==undefined)requireProof(canonical(source.warren_experiment)===canonical(selected),'warren_held_profile_changed');
 if(!selected||selected.profile.exit==='LEGACY')return legacy;
 requireProof(!!verifiedExperiment(source.warren_experiment)&&canonical(source.warren_experiment)===canonical(selected),'warren_held_profile_changed');
 requireProof(verifyWarrenExitProof(source.warren_exit_proof,selected,{market:pos.market,positionId:pos.id,side:pos.side as 'YES'|'NO',
  target:source.target,btc:source.btc_price,velocity:source.velocity,atMs:Date.parse(source.evaluated_at),closeMs:source.market_close_ms}),'warren_exit_evidence_unverified');
 const value=source.warren_exit_proof?.reason==='sale_value_dominates';
 return {...legacy,signal:'EXIT',positionExitReason:value?'Settlement value deteriorated':legacy.positionExitReason??'Momentum invalidated',
  reason:'Warren '+source.warren_exit_proof.reason};
}
export function assertValueSource(value:unknown):V13Decision{
 const s=value as DirectEvaluation,e=verifiedExperiment(s?.warren_experiment),b=s?.warren_value_bounds;
 requireProof(e?.profile.entry==='SETTLEMENT_VALUE'&&b&&s.bot_strategy_id==='warren-buffett-delayed-cross-v1', 'warren_value_source_unverified');
 const ask=Math.round(s.entry_offer*1e6),q=s.direct_quote_evidence,bid=(s.direction==='UP'?q.yesBid:q.noBid)*100;
 const r=assessValueQuote(e!,b!,{side:s.direction==='UP'?'YES':'NO',askMicros:ask,bidMicros:bid,feeMicros:0,slippageMicros:0,
  depthHundredths:'100',observedAtMs:Date.parse(s.evaluated_at)},Date.parse(s.evaluated_at),s.market_close_ms);
 requireProof(r.ok&&s.signal==='SCOUT'&&s.qualifying_trigger&&s.warren_settlement_v2?.marketTicker===s.market_ticker,
  'warren_value_source_unverified');
 return {signal:'SCOUT',direction:s.direction,reason:'Warren settlement value candidate; exact fees checked in PREPARE',
  qualifyingTrigger:true,entrySideOffer:s.entry_offer,candidateOffer:s.entry_offer,buffer:s.signed_buffer,separation:Math.abs(s.signed_buffer),
  freshCross:false,crossedDirection:null,advanceCrossId:false,positionExitReason:null};
}
export function verifyEntryValueAfterCosts(e:WarrenExperiment,b:ValueBounds,side:'YES'|'NO',priceMicros:number,
 feeMicros:number,bidMicros:number,depthHundredths:string,atMs:number,now:number,closeMs:number){
 const r=assessValueQuote(e,b,{side,askMicros:priceMicros,bidMicros,feeMicros,slippageMicros:0,depthHundredths,observedAtMs:atMs},now,closeMs);
 requireProof(r.ok,r.ok?'':r.reason);
 return r;
}
