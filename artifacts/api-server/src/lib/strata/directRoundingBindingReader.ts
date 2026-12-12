/** Read-only metadata; this query never selects credential material. */
const BINDING_SQL = `
SELECT a.id AS "accountId", e.key_fingerprint AS "executionFingerprint",
       v.key_fingerprint AS "verificationFingerprint", a.subaccount::integer AS subaccount, a.exchange_index::integer AS "exchangeIndex"
FROM public.v13_production_account a
JOIN private.kalshi_connection_credentials e ON e.owner_user_id=a.owner_user_id
 AND e.financial_account_id=a.kalshi_connection_id AND e.key_fingerprint=a.key_fingerprint
 AND e.role='restricted_execution' AND e.revoked_at IS NULL AND e.verified_at IS NOT NULL
 AND e.verification_reason='credential_verified'
JOIN private.kalshi_connection_credentials v ON v.owner_user_id=a.owner_user_id
 AND v.financial_account_id=a.kalshi_connection_id AND v.role='verification'
 AND v.revoked_at IS NULL AND v.verified_at IS NOT NULL AND v.verification_reason='credential_verified'
WHERE a.id=$1 AND a.owner_user_id=$2::uuid AND a.commissioned
 AND a.subaccount=1 AND a.exchange_index=2
LIMIT 2
`;
type Query = (sql:string,args:unknown[])=>Promise<{rows:Record<string,unknown>[]}>;
const sha=(x:unknown):x is string=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
export function createDirectRoundingBindingReader(query:Query, ownerId:string, pinnedAccountId:string){
 if(!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(ownerId)||
    !/^strata-account-[a-f0-9]{24}$/.test(pinnedAccountId)) throw Error('invalid_pinned_scope');
 return async(accountId:string)=>{
  if(accountId!==pinnedAccountId)return null;
  const {rows}=await query(BINDING_SQL,[pinnedAccountId,ownerId]);
  if(rows.length!==1)return null;
  const row=rows[0]!;
  if(row.accountId!==pinnedAccountId||row.subaccount!==1||row.exchangeIndex!==2||
     !sha(row.executionFingerprint)||!sha(row.verificationFingerprint)||
     row.executionFingerprint===row.verificationFingerprint)return null;
  return Object.freeze({accountId,subaccount:1 as const,exchangeIndex:2 as const,
   executionFingerprint:row.executionFingerprint,verificationFingerprint:row.verificationFingerprint});
 };
}
