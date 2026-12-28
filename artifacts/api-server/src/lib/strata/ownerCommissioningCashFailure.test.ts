import test from 'node:test';
import assert from 'node:assert/strict';
import type {SignedReleaseProof} from './ownerSignedExchangeReleaseProof';
import {commissioningCashProofRefusal} from './ownerCommissioningCashFailure';

const complete=(patch:Partial<Extract<SignedReleaseProof,{ok:true}>>={}):SignedReleaseProof=>({
 ok:true,reason:'owner_signed_exchange_diagnostic_completed',readOnly:true,ordersSubmitted:false,
 tradingAuthorized:false,liveEligible:false,signedExchangeReadAttempted:true,
 authenticatedExchangeFlat:true,exchangeCashMatchesLedger:true,apiMarketFeeMetadataVerified:false,
 completeIssuerMonetaryAuthorityVerified:false,protectiveExitQualified:false,ownerShaReleasePresent:false,
 recordPersisted:false,observedAt:'2026-12-28T00:00:00Z',
 blockedReasons:['current_series_market_fee_metadata_unverified','exact_sha_protective_exit_release_missing','exact_sha_owner_mfa_release_missing'],...patch,
});

test('14-percent regression: a completed diagnostic with missing orders reports the real history gap',()=>{
 const proof=complete({authenticatedExchangeFlat:false,blockedReasons:[
  'exchange_and_ledger_history_incomplete','exact_sha_protective_exit_release_missing',
 ]});
 assert.equal(commissioningCashProofRefusal(proof),'commissioning_cash_order_history_incomplete');
});

test('cash collection does not confuse intentionally skipped release checks with reconciliation failure',()=>{
 assert.equal(commissioningCashProofRefusal(complete()),null);
 assert.equal(commissioningCashProofRefusal(complete({exchangeCashMatchesLedger:false})),'commissioning_cash_mismatch');
});

test('each signed financial disagreement remains distinct and stops preparation',()=>{
 for(const [source,expected] of [
  ['authenticated_exchange_history_incomplete','commissioning_cash_signed_history_unverified'],
  ['authenticated_exchange_not_flat','commissioning_cash_exchange_not_flat'],
  ['authenticated_exchange_fills_unreconciled','commissioning_cash_fills_unreconciled'],
  ['proven_never_posted_provider_record_conflict','commissioning_cash_never_posted_history_conflict'],
 ])assert.equal(commissioningCashProofRefusal(complete({authenticatedExchangeFlat:false,blockedReasons:[source!]})),expected);
});

test('unknown or sensitive diagnostic strings are never reflected into the owner response',()=>{
 for(const reason of ['credential=private-value','toString','__proto__','unexpected_failure'])
  assert.equal(commissioningCashProofRefusal(complete({authenticatedExchangeFlat:false,blockedReasons:[reason]})),
   'commissioning_cash_signed_history_unverified');
});

test('early scope failures retain the existing owner-scoped rollout diagnostic',()=>{
 const proof={...complete(),ok:false as const,reason:'account_must_be_killed_or_stopped_and_flat_for_diagnostic',
  signedExchangeReadAttempted:false,authenticatedExchangeFlat:false as const,exchangeCashMatchesLedger:false as const,
  apiMarketFeeMetadataVerified:false as const,protectiveExitQualified:false as const,ownerShaReleasePresent:false as const};
 assert.equal(commissioningCashProofRefusal(proof),null);
});
