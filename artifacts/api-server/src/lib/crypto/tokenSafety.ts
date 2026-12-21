import { findVerifiedAsset, looksLikeTickerImpersonation, normalizeAddress } from './assets';

export interface TokenSafetyReport {
  chainId: number;
  address: string | null;
  qualified: boolean;
  reasons: string[];
  source: 'verified-universe' | 'unqualified';
}

const SELECTORS = {
  owner: '0x8da5cb5b',
  paused: '0x5c975abb',
};

export function qualifyToken(input: {
  chainId: number;
  address: string | null;
  symbol?: string;
  bytecode?: string | null;
  owner?: string | null;
}): TokenSafetyReport {
  const reasons: string[] = [];
  const verified = findVerifiedAsset(input.chainId, input.address);
  if (!verified) reasons.push('not_in_verified_universe');
  if (input.address) {
    try { normalizeAddress(input.address); } catch { reasons.push('invalid_contract'); }
    if (input.symbol && looksLikeTickerImpersonation(input.symbol, input.chainId, input.address)) {
      reasons.push('ticker_impersonation');
    }
  }
  if (input.bytecode === '0x' || input.bytecode === '0x0') reasons.push('missing_bytecode');
  if (input.owner && input.owner !== '0x0000000000000000000000000000000000000000' && !verified) {
    reasons.push('unverified_admin_owner');
  }
  return {
    chainId: input.chainId,
    address: input.address,
    qualified: reasons.length === 0 && Boolean(verified),
    reasons,
    source: verified ? 'verified-universe' : 'unqualified',
  };
}

export { SELECTORS };
