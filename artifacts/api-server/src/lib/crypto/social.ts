import type { SocialObservation } from './strategies';

const STALE_MS = 120_000;
const UA = 'StrataCryptoIntelligence/1.0 (public research; no posting)';
let cached: { observedAt: number; observation: SocialObservation; missing: string[] } | null = null;

interface PublicPost {
  title: string;
  author: string | null;
  createdAtMs: number | null;
}

function emptyObservation(): SocialObservation {
  return {
    mentions: 0,
    priorMentions: 0,
    uniqueAuthors: 0,
    promotionalRepeats: 0,
    liquidityUsdMicros: null,
    verifiedContract: true,
    source: null,
    available: false,
  };
}

function scorePosts(posts: PublicPost[], now: number, source: string): SocialObservation {
  const recent = posts.filter((post) => post.createdAtMs !== null && now - post.createdAtMs <= 6 * 3600_000);
  const prior = posts.filter((post) => post.createdAtMs !== null && now - post.createdAtMs > 6 * 3600_000 && now - post.createdAtMs <= 12 * 3600_000);
  const titles = recent.map((post) => post.title.toLowerCase());
  const mentions = titles.filter((title) => /\beth\b|ethereum/.test(title)).length;
  const priorMentions = prior.filter((post) => /\beth\b|ethereum/.test(post.title.toLowerCase())).length;
  const authors = new Set(recent.map((post) => post.author).filter((author): author is string => Boolean(author) && author !== '[deleted]'));
  return {
    mentions,
    priorMentions,
    uniqueAuthors: authors.size,
    promotionalRepeats: titles.length - new Set(titles).size,
    liquidityUsdMicros: null,
    verifiedContract: true,
    source,
    available: true,
  };
}

function decodeXml(value: string): string {
  return value.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').trim();
}

export function parseRssPosts(xml: string): PublicPost[] {
  const items = [...xml.matchAll(/<item\b[\s\S]*?<\/item>/gi)].map((match) => match[0]);
  return items.map((item) => {
    const title = decodeXml(item.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '');
    const author = decodeXml(item.match(/<(?:dc:creator|author)\b[^>]*>([\s\S]*?)<\/(?:dc:creator|author)>/i)?.[1] ?? '') || null;
    const published = item.match(/<pubDate\b[^>]*>([\s\S]*?)<\/pubDate>/i)?.[1];
    const createdAtMs = published ? Date.parse(published) : Number.NaN;
    return { title, author, createdAtMs: Number.isFinite(createdAtMs) ? createdAtMs : null };
  }).filter((post) => post.title.length > 0);
}

async function collectReddit(fetchImpl: typeof fetch, now: number): Promise<SocialObservation> {
  const response = await fetchImpl('https://www.reddit.com/r/ethereum/new.json?limit=50', {
    headers: { 'user-agent': UA },
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error('reddit_unavailable');
  const body = await response.json() as { data?: { children?: Array<{ data?: { title?: string; author?: string; created_utc?: number } }> } };
  const posts = (body.data?.children ?? []).map((row) => row.data).filter((row): row is { title?: string; author?: string; created_utc?: number } => Boolean(row)).map((post) => ({
    title: post.title ?? '',
    author: post.author ?? null,
    createdAtMs: typeof post.created_utc === 'number' ? post.created_utc * 1000 : null,
  }));
  return scorePosts(posts, now, 'reddit:r/ethereum');
}

async function collectPublicNews(fetchImpl: typeof fetch, now: number): Promise<SocialObservation> {
  const feeds = [
    'https://www.coindesk.com/arc/outboundfeeds/rss/',
    'https://blog.ethereum.org/feed.xml',
  ];
  const posts: PublicPost[] = [];
  for (const feed of feeds) {
    const response = await fetchImpl(feed, {
      headers: { 'user-agent': UA, accept: 'application/rss+xml, application/xml, text/xml' },
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) continue;
    posts.push(...parseRssPosts(await response.text()));
  }
  if (posts.length === 0) throw new Error('public_news_unavailable');
  return scorePosts(posts, now, 'public-news:coindesk+ethereum-blog');
}

export async function collectSocialObservation(opts?: { fetchImpl?: typeof fetch; now?: number }): Promise<{ observation: SocialObservation; missing: string[]; observedAt: number }> {
  const now = opts?.now ?? Date.now();
  if (cached && now - cached.observedAt < 60_000) return cached;
  const fetchImpl = opts?.fetchImpl ?? fetch;
  try {
    const observation = await collectReddit(fetchImpl, now);
    cached = { observedAt: now, observation, missing: [] };
    return cached;
  } catch {
    try {
      const observation = await collectPublicNews(fetchImpl, now);
      cached = { observedAt: now, observation, missing: ['social:reddit-ethereum'] };
      return cached;
    } catch {
      cached = { observedAt: now, observation: emptyObservation(), missing: ['social:reddit-ethereum', 'social:public-news'] };
      return cached;
    }
  }
}

export function resetSocialCache(): void {
  cached = null;
}

export function socialFresh(now = Date.now()): boolean {
  return Boolean(cached && now - cached.observedAt <= STALE_MS && cached.observation.available);
}
