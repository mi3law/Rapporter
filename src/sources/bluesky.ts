import { HttpError, type Http, type LookupResult, type Source } from './types';
import type { Post } from '../shared/types';

const API = 'https://public.api.bsky.app/xrpc';

interface BskyProfile {
  did: string;
  handle: string;
  displayName?: string;
  avatar?: string;
  description?: string;
}

interface FeedItem {
  post: {
    uri: string;
    record: { text?: string; createdAt?: string };
    likeCount?: number;
    repostCount?: number;
    replyCount?: number;
    indexedAt?: string;
  };
  reason?: unknown;
}

export function postUrl(handle: string, uri: string): string {
  const rkey = uri.split('/').pop();
  return `https://bsky.app/profile/${handle}/post/${rkey}`;
}

export function latestPosts(handle: string, feed: FeedItem[], n = 3): Post[] {
  return feed
    .filter((i) => !i.reason && i.post.record?.text)
    .slice(0, n)
    .map((i) => ({
      text: i.post.record.text ?? '',
      url: postUrl(handle, i.post.uri),
      createdAt: i.post.record.createdAt ?? i.post.indexedAt ?? '',
      likes: i.post.likeCount,
      reposts: i.post.repostCount,
      replies: i.post.replyCount,
    }));
}

/** Does a profile's display name share a word with the person's name? */
export function nameMatches(displayName: string | undefined, name: string | undefined): boolean {
  if (!displayName || !name) return false;
  const toks = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^\p{L}\s]/gu, ' ')
      .split(/\s+/)
      .filter((t) => t.length > 1);
  const a = new Set(toks(displayName));
  return toks(name).some((t) => a.has(t));
}

async function profile(handle: string, http: Http): Promise<BskyProfile | null> {
  try {
    return await http<BskyProfile>(`${API}/app.bsky.actor.getProfile?actor=${encodeURIComponent(handle)}`);
  } catch (err) {
    if (err instanceof HttpError && err.status === 400) return null; // no such handle
    throw err;
  }
}

/** The handle to try: one another source linked, else the email's own domain. */
export function blueskyCandidate(input: { contact: { handles: { bluesky?: { value: string } } }; domain: string; isFreeMail: boolean }) {
  const linked = input.contact.handles.bluesky?.value;
  if (linked) return { handle: linked.replace(/^@/, ''), linked: true };
  if (!input.isFreeMail) return { handle: input.domain, linked: false };
  return null;
}

export const bluesky: Source = {
  id: 'bluesky',
  setting: 'bluesky',
  cacheKey(input) {
    const c = blueskyCandidate(input);
    return c ? `${c.linked ? 'h' : 'd'}:${c.handle}` : null;
  },
  async lookup(input, http) {
    const c = blueskyCandidate(input);
    if (!c) return null;
    const p = await profile(c.handle, http);
    if (!p) return null;
    const feed = await http<{ feed: FeedItem[] }>(
      `${API}/app.bsky.feed.getAuthorFeed?actor=${encodeURIComponent(p.did)}&limit=15&filter=posts_no_replies`,
    ).catch(() => ({ feed: [] as FeedItem[] }));
    const link = `https://bsky.app/profile/${p.handle}`;
    // A domain handle like acme.com is often the company's account, not the person's.
    const isPerson = c.linked || nameMatches(p.displayName, input.name);
    if (!isPerson) return { company: { bluesky: link } };
    const r: LookupResult = {
      fields: { name: p.displayName, photo: p.avatar, bio: p.description },
      links: { bluesky: link },
      handles: { bluesky: p.handle },
      posts: latestPosts(p.handle, feed.feed),
    };
    return r;
  },
};
