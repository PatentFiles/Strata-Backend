import type {Pool} from '@workspace/db';
import {withStrikeMarketReader} from './marketReadContext';

/** ARM's already verified saved strategy/account supplies the scope. Champion
 * keeps its existing path; no caller can supply keys, URLs, quotes or fee terms.
 * Loading this read capability neither starts a worker nor authorizes an order.
 */
export async function withStrikeArmMarketReads<T>(db:Pool,
 scope:{botId:string;accountId:string;ownerId:string;fingerprint:string},work:()=>Promise<T>):Promise<T>{
 if(scope.botId!=='strike-quantitative-v4')return work();
 const {openStrikeOwnedExchange}=await import('./ownedExchange');
 const exchange=await openStrikeOwnedExchange(db,scope.accountId,scope.ownerId);
 if(!exchange||exchange.identity.keyFingerprint!==scope.fingerprint)throw Error('owner_arm_market_reader_unverified');
 return withStrikeMarketReader(exchange.readMarketJson,work);
}
