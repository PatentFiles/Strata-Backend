import { annotateFeeFailure } from "./feeFailureDiagnostics";
import { beginPublicKalshiRead, createPublicKalshiReadBackoff, emitReadRateLimitDiagnostic } from "../../../readOnlyRateLimit";

function guard(attempt: ReturnType<typeof beginPublicKalshiRead>, path: string) {
  if (attempt.blocked) {
    emitReadRateLimitDiagnostic(attempt.blocked);
    throw annotateFeeFailure(Error("public_metadata_read_cooldown"), {
      phase: "provider_transport", reason: "provider_cooldown", path,
    });
  }
  return {
    response(response: Response) {
      if (response.status === 429) {
        emitReadRateLimitDiagnostic(attempt.limited(response.headers.get("retry-after")));
      }
    },
    success: attempt.success,
  };
}

export function createPublicMetadataReadLimiter(wallNow = Date.now, monotonicNow = () => performance.now()) {
  const begin = createPublicKalshiReadBackoff(wallNow, monotonicNow);
  return (path: string) => guard(begin(path), path);
}

export function beginPublicMetadataRead(fetchImpl: typeof fetch, path: string) {
  return guard(beginPublicKalshiRead(fetchImpl, path), path);
}
