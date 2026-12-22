import {STRIKE_WARREN_BOT} from "../strategies/warrenStrikeIdentity";

/** Pure, read-only projection of the exact approved bot identity that ARM
 * reviews. No database connection or policy mutation is reachable here. */
type Catalog={
  ok:boolean; currentPolicyVerified?:boolean; releaseOnlyReauthorization?:boolean;
  currentBotId?:string|null;selectionRevision?:number;
  bots?:{id:string;parameterHash:string;status:string}[];
};
const requireBinding=(ok:unknown,reason:string):void=>{
  if(!ok)throw Error(reason);
};
/** A saved Warren fingerprint remains immutable across V4.0 -> V4.1, while
 * one unchanged-policy release SHA renewal advances the projected revision.
 * Neither changed financial terms nor another owner's bot can be substituted. */
export function ownerArmBotBinding(bot:Catalog){
  requireBinding(bot.ok,'owner_arm_bot_selection_unverified');
  const releaseOnly=bot.releaseOnlyReauthorization===true&&bot.currentBotId===STRIKE_WARREN_BOT;
  requireBinding((bot.currentPolicyVerified===true||releaseOnly)&&!!bot.currentBotId,
    'owner_arm_bot_selection_unverified');
  const spec=bot.bots?.find(x=>x.id===bot.currentBotId);
  requireBinding(spec&&typeof spec.parameterHash==='string'&&spec.status==='LIVE_QUALIFIED',
    'owner_arm_bot_release_not_qualified');
  const revision=Number(bot.selectionRevision)+(releaseOnly?1:0);
  requireBinding(Number.isSafeInteger(revision)&&revision>=0,'owner_arm_bot_selection_unverified');
  return {botId:bot.currentBotId!,botRevision:revision,botSpecHash:spec!.parameterHash,releaseOnly};
}
