import type {SignedReleaseProof} from './ownerSignedExchangeReleaseProof';

/** A completed diagnostic is not a successful cash proof. Preserve the actual
 * signed-history refusal before considering a legacy EXIT rollout diagnosis.
 * The collector deliberately skips fee/release probes, so their diagnostic
 * notices must never be presented as the reason cash reconciliation stopped.
 * Only fixed, account-independent messages may cross the owner API boundary.
 */
export function commissioningCashProofRefusal(proof:SignedReleaseProof):string|null {
 if(!proof.ok)return null;
 if(!proof.authenticatedExchangeFlat){
  const reasons:Readonly<Record<string,string>>={
   exchange_and_ledger_history_incomplete:'commissioning_cash_order_history_incomplete',
   authenticated_exchange_history_incomplete:'commissioning_cash_signed_history_unverified',
   authenticated_exchange_not_flat:'commissioning_cash_exchange_not_flat',
   authenticated_exchange_fills_unreconciled:'commissioning_cash_fills_unreconciled',
   proven_never_posted_provider_record_conflict:'commissioning_cash_never_posted_history_conflict',
  };
  for(const reason of proof.blockedReasons){
   if(Object.hasOwn(reasons,reason))return reasons[reason]!;
  }
  return 'commissioning_cash_signed_history_unverified';
 }
 if(!proof.exchangeCashMatchesLedger)return 'commissioning_cash_mismatch';
 return null;
}
