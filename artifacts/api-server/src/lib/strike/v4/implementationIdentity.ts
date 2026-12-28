import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { digest } from "./spec";

/** Same source set the recorder hashes. Hashed engine files stay frozen. */
export const STRIKE_IMPLEMENTATION_INPUTS = [
  "src/lib/strike/v4/cashReservation.ts",
  "src/lib/strike/v4/economics.ts",
  "src/lib/strike/v4/engine.ts",
  "src/lib/strike/v4/lifecycle.ts",
  "src/lib/strike/v4/market.ts",
  "src/lib/strike/v4/models.ts",
  "src/lib/strike/v4/production.ts",
  "src/lib/strike/v4/spec.ts",
  "src/lib/warren-value/v3/book.ts",
  "src/lib/warren-value/v3/fees.ts",
  "src/lib/warren-value/v3/implementation.ts",
  "src/lib/warren-value/v3/model.ts",
  "src/lib/warren-value/v3/spec.ts",
] as const;

const sha = (value: string) => createHash("sha256").update(value).digest("hex");

function apiRoot(): string | null {
  for (const candidate of [resolve(process.cwd()), resolve(process.cwd(), "artifacts/api-server"), resolve(process.cwd(), "../.."), resolve(process.cwd(), "../../artifacts/api-server")]) {
    if (existsSync(join(candidate, STRIKE_IMPLEMENTATION_INPUTS[0]))) return candidate;
  }
  return null;
}

/** Recorder and production worker must evaluate with this exact digest. */
export function strikeImplementationHash(): string | null {
  const root = apiRoot();
  if (!root) return null;
  try {
    return digest(STRIKE_IMPLEMENTATION_INPUTS.map(file => [
      file,
      sha(readFileSync(join(root, file), "utf8").replaceAll("\r\n", "\n")),
    ]));
  } catch {
    return null;
  }
}
