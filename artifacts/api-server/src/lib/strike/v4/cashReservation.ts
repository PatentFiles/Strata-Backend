import { cashReservation as entryReservation, type ExecutionMode, type FeeEvidence } from "../../warren-value/v3/fees";
import { ceilDiv, int, requireThat } from "../../warren-value/v3/spec";

/** STRIKE's custody ledger debits the complete SELL fee from the entry's
 * retained exit reserve, not merely a possible cash-negative rounding amount.
 * Bound every possible exit price by p(1-p) <= 1/4, including worst-case fills
 * of one centicontract. No expected rebate is used as spendable cash.
 *
 * The frozen V3 function remains unchanged for its existing consumers. This
 * independent V4 reservation must be used by BOTH sizing and custody so the
 * owner's fee-inclusive stake and available cash remain hard upper bounds. */
export function cashReservation(f: FeeEvidence, mode: ExecutionMode, priceMicros: number, quantityHundredths: number) {
  requireThat(int(f.takerRatePpm, 0, 1_000_000), "fee_rate_out_of_range");
  const entry = entryReservation(f, mode, priceMicros, quantityHundredths);
  const grid = f.precision === "DIRECT_0_0001" ? 100n : 10000n;
  // rate is in millionths; for 0.01 contract the peak microdollar fee is rate/400.
  const perFragment = ceilDiv(BigInt(f.takerRatePpm), 400n) + grid - 1n;
  const fullExitFee = perFragment * BigInt(quantityHundredths);
  const exit = fullExitFee > BigInt(entry.exitCashMicros) ? fullExitFee : BigInt(entry.exitCashMicros);
  return { ...entry, exitCashMicros: String(exit),
    allInMicros: String(BigInt(entry.entryCashMicros) + BigInt(entry.settlementCashMicros) + exit) };
}
