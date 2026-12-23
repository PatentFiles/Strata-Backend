import type {bindReaderOwnerAuthorization} from './ownerGrantBinding.js';
import type {CreateExactReadKey} from './scopedReadOnlyEnrollment.mjs';

type ExactTarget=Readonly<{
 ticker:string;exchangeIndex:number;openMs:number;closeMs:number;strike:number;
 side:'YES'|'NO';limitTicks:number;contracts:number;
}>;
type OwnerPorts=ReturnType<typeof bindReaderOwnerAuthorization>;
type ServiceOptions=OwnerPorts & Readonly<{
 mode:'private-reader-orders-disabled';socketPath:string;timeLimitMs:number;
 resolveExactTarget:(ticker:string,exchangeIndex:number)=>ExactTarget|null;
 recoverGap?:NonNullable<ReturnType<ReturnType<typeof import('./hostAuthority').hostAuthority>['bind']>['recoverGap']>;
 bindCurrentPair?:()=>import('express').RequestHandler;
 stageApprovedOwner?:ReturnType<typeof import('./hostAuthority').hostAuthority>['stageApprovedOwner'];
 approveProviderEnrollment?:(request:Readonly<{ownerId:string;reference:string;ticker:string}>,signal:AbortSignal)=>Promise<unknown>;
 socketFactory?:typeof kalshiNodeSocket;
 inventoryFetch?:typeof fetch;
 brokerConfig:Readonly<{
  profile:'private-market-reader-orders-disabled';brokerDirectory:string;signerDirectory:string;
  integrityKey:Buffer;volumeMasterKey:Buffer;timeoutMs?:number;clock?:()=>number;
  isOwnerScopeCurrent:(scope:unknown)=>boolean;
  enrollment:Readonly<{
   checkExactOwnerIntent:(approval:unknown,pins:unknown,signal:AbortSignal)=>Promise<boolean>;
   createExactReadKey:CreateExactReadKey;
   readIndependentlyReviewedAssociation:(request:unknown,signal:AbortSignal)=>Promise<unknown>;
  }>;
 }>;
}>;
export function kalshiNodeSocket(url:string,headers:Readonly<Record<string,string>>):WebSocket;
export function startPrivateReaderService(options:ServiceOptions):Promise<Readonly<{broker:unknown;close:()=>Promise<void>}>|null>;
