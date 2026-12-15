import type { Account } from "../v13-production/ledger";

export const OWNER_HOLD_TO_SETTLEMENT = "HOLD_TO_SETTLEMENT_V1" as const;

export class OwnerHeldPolicyScopeChanged extends Error {
  constructor() { super("owner_held_policy_scope_changed"); }
}

/** A restriction on automated selling. It never supplies order authority. */
export function heldPolicyHash(account: Account, authenticatedOwner: string, sessionOwner: string): string {
  const value = account.owner_held_policy;
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new OwnerHeldPolicyScopeChanged();
  const policy = value as Record<string, unknown>;
  if (Object.keys(policy).length !== 5 || policy.name !== OWNER_HOLD_TO_SETTLEMENT ||
      !sessionOwner || sessionOwner !== authenticatedOwner || account.owner_user_id !== sessionOwner ||
      policy.ownerId !== sessionOwner || policy.accountId !== account.id || policy.policyId !== account.policy_id ||
      typeof policy.policyHash !== "string" || !/^[0-9a-f]{64}$/.test(policy.policyHash)) {
    throw new OwnerHeldPolicyScopeChanged();
  }
  return policy.policyHash;
}
