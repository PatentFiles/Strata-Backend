/** Outcome of one protective ledger COMMIT, independent of the exchange outcome. */
export type ProtectiveCommitState = "NOT_ATTEMPTED" | "COMMITTED" | "ROLLED_BACK" | "UNKNOWN";

type TransactionClient = {
  query(sql: string): Promise<{command?: string | null}>;
  release(error?: Error | boolean): void;
};

export async function commitProtectiveTransaction(
  client: TransactionClient,
): Promise<Exclude<ProtectiveCommitState, "NOT_ATTEMPTED">> {
  try {
    const command = (await client.query("COMMIT"))?.command;
    if (command === "COMMIT") return "COMMITTED";
    if (command === "ROLLBACK") return "ROLLED_BACK";
  } catch {
    // The server may already have committed when the acknowledgement is lost.
  }
  return "UNKNOWN";
}

export async function releaseProtectiveTransaction(
  client: TransactionClient, state: ProtectiveCommitState,
): Promise<void> {
  let discard = state === "UNKNOWN";
  if (state === "NOT_ATTEMPTED") {
    try {
      discard = (await client.query("ROLLBACK"))?.command !== "ROLLBACK";
    } catch {
      discard = true;
    }
  }
  // An issued COMMIT is never followed by another transaction command.
  try { client.release(discard || undefined); } catch { /* Preserve the receipt. */ }
}
