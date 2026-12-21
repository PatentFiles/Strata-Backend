import type {KeyObject} from 'node:crypto';
export type EnrollmentPin=Readonly<{
 requestReference:string; fingerprint:string; subaccount:number; method:'POST';
 path:'/trade-api/v2/api_keys'; scope:'read'; issuerBinding:string;
}>;
export type EnrollmentGrant=EnrollmentPin & Readonly<{
 ownerId:string; accountId:string; sessionDigest:string; exchangeIndex:number;
 releaseSha:string; approvalUntil:number; purpose:'KALSHI_READ_ONLY_PUBLIC_KEY_REGISTRATION'; ordersDisabled:true;
}>;
export type RegistrationIntent=Readonly<{requestReference:string; publicKey:string; subaccount:number; scopes:readonly ['read']}>;
export type CreateExactReadKey=(intent:RegistrationIntent,signal?:AbortSignal)=>Promise<Readonly<{venueKeyRef:string}>>;
export function createPurposeLockedEnrollment(options?:Readonly<{
 purposeCredential:Readonly<{role:'dedicated_provider_provisioning';id:string;key:KeyObject;binding:string}>;
 resolveExactOwnerGrant:(pin:EnrollmentPin,signal:AbortSignal)=>Promise<EnrollmentGrant|null>;
 claimOnePost:(approval:EnrollmentGrant,signal:AbortSignal)=>Promise<boolean>;
 transport?:typeof fetch; clock?:()=>number; timeoutMs?:number;
}>):CreateExactReadKey|null;
