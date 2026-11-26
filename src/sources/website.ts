import { classifyUrl, xUsernameFromUrl } from '../gmail/signature';
import type { LookupResult, Source } from './types';

/**
 * Reads a homepage's own description of itself. The service worker has no
 * DOMParser, so this is a small, forgiving tag scanner over the first 512 KB.
 */

function attrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(tag))) out[m[1].toLowerCase()] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? '');
  return out;
}

export function decodeEntities(s: string): string {
  return s
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

export interface PageInfo {
  title?: string;
  siteName?: string;
  description?: string;
  icon?: string;
  twitterSite?: string;
  twitterCreator?: string;
  relMe: string[];
  socialLinks: string[];
}

export function parsePage(html: string, baseUrl: string): PageInfo {
  const head = html.slice(0, 200_000);
  const info: PageInfo = { relMe: [], socialLinks: [] };
  const metas = head.match(/<meta\b[^>]*>/gi) ?? [];
  for (const tag of metas) {
    const a = attrs(tag);
    const key = (a.property ?? a.name ?? '').toLowerCase();
    const content = a.content?.trim();
    if (!content) continue;
    if (key === 'og:site_name') info.siteName ??= content;
    else if (key === 'og:description' || key === 'description' || key === 'twitter:description')
      info.description ??= content;
    else if (key === 'og:title' && !info.title) info.title = content;
    else if (key === 'twitter:site') info.twitterSite ??= content.replace(/^@/, '');
    else if (key === 'twitter:creator') info.twitterCreator ??= content.replace(/^@/, '');
  }
  const t = head.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (t && !info.title) info.title = decodeEntities(t[1].replace(/\s+/g, ' ').trim());

  const links = head.match(/<link\b[^>]*>/gi) ?? [];
  let bestIcon: { href: string; size: number } | null = null;
  for (const tag of links) {
    const a = attrs(tag);
    const rel = (a.rel ?? '').toLowerCase().split(/\s+/);
    if (!a.href) continue;
    if (rel.includes('icon') || rel.includes('apple-touch-icon') || rel.includes('shortcut')) {
      const size = rel.includes('apple-touch-icon') ? 180 : parseInt((a.sizes ?? '').split('x')[0] || '16', 10);
      if (!bestIcon || size > bestIcon.size) bestIcon = { href: a.href, size };
    }
    if (rel.includes('me')) info.relMe.push(a.href);
  }
  const resolve = (href: string) => {
    try {
      return new URL(href, baseUrl).toString();
    } catch {
      return undefined;
    }
  };
  info.icon = bestIcon ? resolve(bestIcon.href) : resolve('/favicon.ico');

  for (const tag of html.match(/<a\b[^>]*>/gi) ?? []) {
    const a = attrs(tag);
    if (!a.href) continue;
    const rel = (a.rel ?? '').toLowerCase().split(/\s+/);
    const abs = resolve(a.href);
    if (!abs) continue;
    if (rel.includes('me')) info.relMe.push(abs);
    if (/^(https?:)?\/\/(www\.)?(x|twitter|github|linkedin|bsky)\.(com|app)\//i.test(abs)) info.socialLinks.push(abs);
  }
  info.relMe = Array.from(new Set(info.relMe));
  info.socialLinks = Array.from(new Set(info.socialLinks));
  return info;
}

function cleanName(info: PageInfo, domain: string): string | undefined {
  if (info.siteName) return info.siteName;
  if (!info.title) return undefined;
  // "Acme | Rockets for everyone" -> "Acme" when the first part looks like the domain.
  const first = info.title.split(/\s+[|·•–—-]\s+/)[0].trim();
  const base = domain.split('.').slice(-2)[0].toLowerCase();
  return first.toLowerCase().replace(/\s/g, '').includes(base) ? first : info.title.length <= 40 ? info.title : undefined;
}

async function fetchPage(url: string, http: Parameters<Source['lookup']>[1]) {
  const html = await http<string>(url, { as: 'text', timeoutMs: 8000, headers: { Accept: 'text/html' } });
  return parsePage(html, url);
}

/** Company homepage: name, one-line description, icon. */
export const companySite: Source = {
  id: 'website',
  setting: 'website',
  cacheKey: ({ domain, isFreeMail }) => (isFreeMail ? null : domain),
  async lookup({ domain, isFreeMail }, http) {
    if (isFreeMail) return null;
    const bare = domain.replace(/^mail\.|^email\./, '');
    let info: PageInfo | null = null;
    let base = `https://${bare}/`;
    for (const url of [`https://${bare}/`, `https://www.${bare}/`]) {
      try {
        info = await fetchPage(url, http);
        base = url;
        break;
      } catch {
        /* try the next form */
      }
    }
    if (!info) return null;
    const r: LookupResult = {
      company: {
        domain,
        name: cleanName(info, bare),
        description: info.description,
        logo: info.icon,
        website: base,
      },
    };
    return r;
  },
};

/** Personal site a source linked: look for the person's own X / Bluesky / GitHub. */
export function socialFromPage(info: PageInfo): LookupResult {
  const r: LookupResult = { links: {}, handles: {} };
  const preferred = [...info.relMe];
  if (info.twitterCreator) r.handles!.x = info.twitterCreator;
  const candidates = [...preferred, ...info.socialLinks];
  const xLinks = new Set<string>();
  for (const href of candidates) {
    const c = classifyUrl(href);
    if (!c || c.key === 'website') continue;
    if (c.key === 'x') xLinks.add(c.url);
    if (!r.links![c.key] && (preferred.includes(href) || c.key !== 'x')) r.links![c.key] = c.url;
    if (c.key === 'bluesky' && !r.handles!.bluesky) r.handles!.bluesky = c.url.split('/').pop();
    if (c.key === 'github' && !r.handles!.github) r.handles!.github = c.url.split('/').pop();
  }
  // Only trust a page-wide X link when it's the only one (share buttons link elsewhere).
  if (!r.handles!.x) {
    const relMeX = preferred.map((h) => classifyUrl(h)).find((c) => c?.key === 'x');
    if (relMeX) r.handles!.x = xUsernameFromUrl(relMeX.url) ?? undefined;
    else if (xLinks.size === 1) r.handles!.x = xUsernameFromUrl([...xLinks][0]) ?? undefined;
  }
  if (r.handles!.x) r.links!.x = `https://x.com/${r.handles!.x}`;
  return r;
}

export const personalSite: Source = {
  id: 'personal-site',
  setting: 'website',
  cacheKey({ contact, domain }) {
    const url = Object.values(contact.links.website ?? {}).find((s) => s && s.source !== 'website')?.value;
    if (!url) return null;
    try {
      const host = new URL(url).hostname.replace(/^www\./, '');
      if (host === domain.replace(/^www\./, '')) return null; // that's the company site
    } catch {
      return null;
    }
    return url;
  },
  async lookup(input, http) {
    const url = (await this.cacheKey(input)) as string | null;
    if (!url) return null;
    const info = await fetchPage(url, http);
    return socialFromPage(info);
  },
};
