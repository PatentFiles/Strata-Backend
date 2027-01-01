import {GTB_ID,GTB_HASH} from '../gtb/identity';
import {FIXED_ID,FIXED_HASH,V5_TRIAL_HASH,V5_TRIAL_ID} from "../strike/v5/spec";
import {STRIKE_WARREN_BOT,WARREN_V5_DATA_BOT_ID} from "../strategies/warrenStrikeIdentity";

/** Pure, read-only projection of the exact approved bot identity that ARM
 * reviews. No database connection or policy mutation is reachable here. */
type Catalog={
  ok:boolean; currentPolicyVerified?:boolean; releaseOnlyReauthorization?:boolean; savedPolicyReauthorization?:boolean;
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
  const releaseOnly=bot.releaseOnlyReauthorization===true&&(bot.currentBotId===STRIKE_WARREN_BOT||bot.currentBotId===WARREN_V5_DATA_BOT_ID);
  // An explicitly owner-approved risk SAVE can leave the exact same Warren
  // selection bound to its superseded financial-policy hash. Reuse that
  // existing approval only after the catalog proves the immutable amendment;
  // ARM must independently reverify it inside the fenced write transaction.
  const approvedPolicyChange=bot.savedPolicyReauthorization===true&&(bot.currentBotId===STRIKE_WARREN_BOT||bot.currentBotId===WARREN_V5_DATA_BOT_ID);
  requireBinding((bot.currentPolicyVerified===true||releaseOnly||approvedPolicyChange)&&!!bot.currentBotId,
    'owner_arm_bot_selection_unverified');
  const spec=bot.bots?.find(x=>x.id===bot.currentBotId);
  requireBinding(bot.currentBotId===GTB_ID
    ? spec?.status==='LIVE_AUTOMATIC'&&spec.parameterHash===GTB_HASH&&bot.currentPolicyVerified===true
    : bot.currentBotId===FIXED_ID
    ? spec?.status==='LIVE_FIXED'&&spec.parameterHash===FIXED_HASH&&bot.currentPolicyVerified===true
    : bot.currentBotId===V5_TRIAL_ID
    ? spec?.status==='LIVE_TRIAL'&&spec.parameterHash===V5_TRIAL_HASH&&bot.currentPolicyVerified===true
    : spec&&typeof spec.parameterHash==='string'&&(spec.status==='LIVE_QUALIFIED'||(bot.currentBotId===WARREN_V5_DATA_BOT_ID&&spec.status==='DATA_COLLECTION_ONLY')),
    'owner_arm_bot_release_not_qualified');
  const revision=Number(bot.selectionRevision)+(releaseOnly||approvedPolicyChange?1:0);
  requireBinding(Number.isSafeInteger(revision)&&revision>=0,'owner_arm_bot_selection_unverified');
  return {botId:bot.currentBotId!,botRevision:revision,botSpecHash:spec!.parameterHash,releaseOnly,approvedPolicyChange};
}
