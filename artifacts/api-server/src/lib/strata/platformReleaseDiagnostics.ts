import { deployedGitSha } from './deployedGitSha';
import { liveBrtiMode } from './liveBrtiRelease';

// Public, read-only diagnostics: never enumerate process.env, expose credentials,
// change a release pin, or turn configuration evidence into account authority.
// An HTTP liveness check can succeed while an exact-release feature is disabled.
export const PLATFORM_RELEASE_PINS = Object.freeze([
  'STRATA_PUBLIC_SELF_SERVICE_QUALIFIED_SHA',
  'STRATA_LIVE_BRTI_SHA',
  'STRATA_ECONOMIC_SETTLEMENT_RECOVERY_SHA',
  'STRATA_ECONOMIC_EXIT_DISCHARGE_SHA',
  'STRATA_PROTECTIVE_HISTORY_PREVIEW_SHA',
  'STRATA_OWNER_SETTLED_CASH_RECOVERY_SHA',
  'STRATA_DIRECT_PRICE_RETRY_V1_SHA',
  'STRATA_WARREN_BUFFETT_LIVE_SHA',
] as const);
const SHA = /^[a-f0-9]{40}$/;
type PinState = 'not_configured' | 'invalid' | 'matches' | 'mismatch' | 'runtime_unavailable';

export function platformReleaseDiagnostics(env: NodeJS.ProcessEnv = process.env) {
  const actual = deployedGitSha(env);
  const runtimeAvailable = SHA.test(actual);
  const pins: Record<string, PinState> = {};
  for (const name of PLATFORM_RELEASE_PINS) {
    const pin = env[name];
    pins[name] = pin === undefined || pin === '' ? 'not_configured'
      : !SHA.test(pin) ? 'invalid'
      : !runtimeAvailable ? 'runtime_unavailable'
      : pin === actual ? 'matches' : 'mismatch';
  }
  let executionSource: 'legacy' | 'kalshi_authenticated_5hz' | 'unqualified';
  try { executionSource = liveBrtiMode(actual, env); }
  catch { executionSource = 'unqualified'; }
  return {
    version: 'STRATA_PLATFORM_RELEASE_DIAGNOSTICS_V1' as const,
    configurationOnly: true as const,
    executionAuthority: 'NONE' as const,
    runtimeAvailable,
    publicSelfServiceRequested: env.STRATA_PUBLIC_SELF_SERVICE_ENABLED !== undefined &&
      env.STRATA_PUBLIC_SELF_SERVICE_ENABLED !== 'false',
    publicSelfServiceFlagValid: env.STRATA_PUBLIC_SELF_SERVICE_ENABLED === 'true',
    executionSource,
    pins,
  };
}
