import type { SocialObservation } from './strategies';

const STALE_MS = 120_000;
let cached: { observedAt: number; observation: SocialObservation; missing: string[] } | null = null;

export async function collectSocialObservation(opts?: { fetchImpl?: typeof fetch; now?: number }): Promise<{ observation: SocialObservation; missing: string[]; observedAt: number }> {
  const now = opts?.now ?? Date.now();
  if (cached && now - cached.observedAt < 60_000) return cached;
  const fetchImpl = opts?.fetchImpl ?? fetch;
  try {
    const response = await fetchImpl('https://www.reddit.com/r/ethereum/new.json?limit=50', {
      headers: { 'user-agent': 'StrataCryptoIntelligence/1.0 (public research; no posting)' },
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error('reddit_unavailable');
    const body = await response.json() as { data?: { children?: Array<{ data?: { title?: string; author?: string; created_utc?: number } }> } };
    const posts = (body.data?.children ?? []).map((row) => row.data).filter((row): row is { title?: string; author?: string; created_utc?: number } => Boolean(row));
    const recent = posts.filter((post) => typeof post.created_utc === 'number' && now / 1000 - post.created_utc <= 6 * 3600);
    const prior = posts.filter((post) => typeof post.created_utc === 'number' && now / 1000 - post.created_utc > 6 * 3600 && now / 1000 - post.created_utc <= 12 * 3600);
    const titles = recent.map((post) => (post.title ?? '').toLowerCase());
    const mentions = titles.filter((title) => /\beth\b|ethereum/.test(title)).length;
    const priorMentions = prior.filter((post) => /\beth\b|ethereum/.test((post.title ?? '').toLowerCase())).length;
    const authors = new Set(recent.map((post) => post.author).filter((author): author is string => Boolean(author) && author !== '[deleted]'));
    const repeats = titles.length - new Set(titles).size;
    const observation: SocialObservation = {
      mentions,
      priorMentions,
      uniqueAuthors: authors.size,
      promotionalRepeats: repeats,
      liquidityUsdMicros: null,
      verifiedContract: true,
    };
    cached = { observedAt: now, observation, missing: [] };
    return cached;
  } catch {
    const observation: SocialObservation = {
      mentions: 0,
      priorMentions: 0,
      uniqueAuthors: 0,
      promotionalRepeats: 0,
      liquidityUsdMicros: null,
      verifiedContract: true,
    };
    cached = { observedAt: now, observation, missing: ['social:reddit-ethereum'] };
    return cached;
  }
}

export function socialFresh(now = Date.now()): boolean {
  return Boolean(cached && now - cached.observedAt <= STALE_MS && cached.missing.length === 0);
}
