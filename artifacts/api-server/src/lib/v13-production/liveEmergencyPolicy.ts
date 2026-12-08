/** Containment-only candidate. No approved emergency trigger is implemented.
 * Environment variables, policy receipts and test fixtures cannot grant authority.
 * Reconciliation-only starts do not use this order-eligibility boundary.
 */
export function liveEmergencyPolicyBlockReason(isLive: boolean): "brti_live_emergency_policy_unset" | null {
  return isLive ? "brti_live_emergency_policy_unset" : null;
}
