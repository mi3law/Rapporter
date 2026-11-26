import { sha256Hex } from '../shared/email';
import { classifyUrl, xUsernameFromUrl } from '../gmail/signature';
import { HttpError, type LookupResult, type Source } from './types';

interface GravatarProfile {
  display_name?: string;
  profile_url?: string;
  avatar_url?: string;
  location?: string;
  description?: string;
  job_title?: string;
  company?: string;
  verified_accounts?: Array<{ service_type?: string; service_label?: string; url?: string; is_hidden?: boolean }>;
}

export function parseGravatar(p: GravatarProfile): LookupResult {
  const r: LookupResult = { fields: {}, links: {}, handles: {} };
  r.fields!.name = p.display_name;
  r.fields!.location = p.location;
  r.fields!.bio = p.description;
  r.fields!.title = p.job_title;
  r.fields!.company = p.company;
  if (p.avatar_url) r.fields!.photo = `${p.avatar_url.split('?')[0]}?s=240&d=404`;
  for (const acct of p.verified_accounts ?? []) {
    if (acct.is_hidden || !acct.url) continue;
    const type = (acct.service_type ?? '').toLowerCase();
    const c = classifyUrl(acct.url);
    if (type === 'bluesky' || c?.key === 'bluesky') {
      const handle = acct.url.match(/bsky\.app\/profile\/([^/?#]+)/)?.[1] ?? acct.service_label;
      if (handle) r.handles!.bluesky = handle.replace(/^@/, '');
      if (c?.key === 'bluesky') r.links!.bluesky = c.url;
    } else if (c && c.key !== 'website') {
      r.links![c.key] = c.url;
      if (c.key === 'x') r.handles!.x = xUsernameFromUrl(c.url) ?? undefined;
      if (c.key === 'github') r.handles!.github = c.url.split('/').pop();
    }
  }
  return r;
}

export const gravatar: Source = {
  id: 'gravatar',
  setting: 'gravatar',
  async cacheKey({ email }) {
    return sha256Hex(email.trim().toLowerCase());
  },
  async lookup({ email }, http) {
    const hash = await sha256Hex(email.trim().toLowerCase());
    try {
      const profile = await http<GravatarProfile>(`https://api.gravatar.com/v3/profiles/${hash}`, {
        headers: { Accept: 'application/json' },
      });
      return parseGravatar(profile);
    } catch (err) {
      if (err instanceof HttpError && err.status === 404) return null;
      throw err;
    }
  },
};
