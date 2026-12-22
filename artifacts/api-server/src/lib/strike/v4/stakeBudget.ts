/** Account-specific, fee-inclusive fixed stake. This decides whether a flat
 * owner worker may continue after confirmed cash falls below their approved
 * maximum entry stake. No transfer, order, release or risk-policy write. */
export function stakeFloorReached(input: {
  cashMicros: string; reservedMicros: string; approvedStakeMicros: string;
  heldPosition: boolean; unresolvedIntent: boolean;
}): boolean {
  const money = (value: string) => {
    if (typeof value !== "string" || !/^(?:0|[1-9][0-9]*)$/.test(value))
      throw new Error("stake_floor_evidence_invalid");
    return BigInt(value);
  };
  const cash = money(input.cashMicros);
  const reserved = money(input.reservedMicros);
  const stake = money(input.approvedStakeMicros);
  if (stake === 0n || reserved > cash) throw new Error("stake_floor_evidence_invalid");
  // Pending obligations and active positions must first settle and reconcile.
  if (input.heldPosition || input.unresolvedIntent || reserved !== 0n) return false;
  return cash < stake;
}

/** An owner's existing saved policy, not a newly invented percentage cap. */
export function approvedStrikeStakeMicros(stakeCents: unknown, allInCents: unknown): string {
  if (!Number.isSafeInteger(stakeCents) || !Number.isSafeInteger(allInCents) ||
      Number(stakeCents) < 1 || Number(allInCents) < 1)
    throw new Error("strike_saved_stake_invalid");
  return (BigInt(Math.min(Number(stakeCents), Number(allInCents))) * 10_000n).toString();
}
