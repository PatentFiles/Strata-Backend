/** Independent of Warren's strategy selection. Both clients pin this version. */
export const GTB_ID = 'gtb-get-the-bag-v1' as const;
export const GTB_LEGACY_HASH='e941388b66330c8ca3f6454ad92dede9d90797b838b87b749605cf211b5a6cb1' as const;
export const GTB_LEGACY_CONSENT='I_SELECT_GTB_POST_ONLY_GTC_AUTO_ALLOCATION_WITHIN_SAVED_STAKE_V1' as const;
// SHA-256 of gtb-get-the-bag-v1/2.0.0/half-stake-per-side/gross-with-fees/whole-cent-floor/fee-10000/whole-gap-only
export const GTB_SPLIT_HASH = '04938b475541288b6613b5597937c471ab5efb17353d9b08d4dc701de37ca43d' as const;
export const GTB_SPLIT_CONSENT='I_SELECT_GTB_POST_ONLY_GTC_EQUAL_CASH_PER_SIDE_WITHIN_SAVED_STAKE_V2' as const;

// A candidate build must not silently replace the sizing the owner selected.
// The production default keeps existing accounts on the last approved terms.
declare const GTB_EQUAL_CASH_TEST_BUILD: boolean;
export const splitSizing = typeof GTB_EQUAL_CASH_TEST_BUILD !== 'undefined' && GTB_EQUAL_CASH_TEST_BUILD === true;
export const GTB_HASH = splitSizing ? GTB_SPLIT_HASH : GTB_LEGACY_HASH;
export const GTB_CONSENT = splitSizing ? GTB_SPLIT_CONSENT : GTB_LEGACY_CONSENT;
