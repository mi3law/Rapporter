import type { LookupSource, Settings } from '../shared/settings';
import type { Company, Contact, FieldKey, LinkKey, Post } from '../shared/types';

export interface LookupInput {
  email: string;
  domain: string;
  isFreeMail: boolean;
  /** The contact as it stands, so later sources can use handles earlier ones found. */
  contact: Contact;
  /** Best-known display name, for sanity checks. */
  name?: string;
  settings: Settings;
}

export interface LookupResult {
  fields?: Partial<Record<FieldKey, string>>;
  links?: Partial<Record<LinkKey, string>>;
  handles?: { x?: string; bluesky?: string; github?: string };
  company?: Partial<Company>;
  posts?: Post[];
}

export interface Source {
  id: LookupSource | 'personal-site';
  /** Which on/off switch controls this source. */
  setting: LookupSource;
  /** What the cache entry is keyed on; null means "nothing to look up". */
  cacheKey(input: LookupInput): string | null | Promise<string | null>;
  lookup(input: LookupInput, http: Http): Promise<LookupResult | null>;
}

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export type Http = <T = unknown>(url: string, init?: RequestInit & { timeoutMs?: number; as?: 'json' | 'text' }) => Promise<T>;

/**
 * Requests to outside services carry no cookies, no referrer and nothing that
 * identifies you. (Browsers don't let extensions change the User-Agent; the
 * Api-User-Agent header names the app for services that ask for one.)
 */
export const http: Http = async (url, init = {}) => {
  const { timeoutMs = 10000, as = 'json', headers, ...rest } = init;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
      ...rest,
      headers: { ...(headers as Record<string, string> | undefined) },
      signal: ctrl.signal,
    });
    if (!res.ok) throw new HttpError(res.status, `${new URL(url).hostname} answered ${res.status}`);
    if (as === 'text') {
      // Read at most ~512 KB of a page.
      const reader = res.body?.getReader();
      if (!reader) return (await res.text()) as never;
      const chunks: Uint8Array[] = [];
      let size = 0;
      while (size < 512 * 1024) {
        const { done, value } = await reader.read();
        if (done || !value) break;
        chunks.push(value);
        size += value.length;
      }
      reader.cancel().catch(() => {});
      const buf = new Uint8Array(size);
      let off = 0;
      for (const c of chunks) {
        buf.set(c.subarray(0, Math.min(c.length, size - off)), off);
        off += c.length;
        if (off >= size) break;
      }
      return new TextDecoder().decode(buf) as never;
    }
    return (await res.json()) as never;
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw new HttpError(0, `${new URL(url).hostname} timed out`);
    throw err;
  } finally {
    clearTimeout(timer);
  }
};
