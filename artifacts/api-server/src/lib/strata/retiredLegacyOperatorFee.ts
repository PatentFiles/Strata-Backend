/** No new activation of the superseded operator-attested fee lane. This
 * classification is not an authorization check for existing recovery reads. */
export const LEGACY_OPERATOR_FEE_ACTIVATION_RETIRED="legacy_operator_fee_activation_retired";
export function isRetiredLegacyOperatorFee(version:unknown,source:unknown):boolean{
 return version==="operator_attested_fee_source_v1"||
  typeof source==="string"&&/^\s*strata-operator-attested:\/\//i.test(source);
}
