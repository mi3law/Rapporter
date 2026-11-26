import { classifyUrl } from '../gmail/signature';
import { HttpError, type Http, type LookupResult, type Source } from './types';

interface GhUser {
  login: string;
  html_url: string;
  name?: string | null;
  avatar_url?: string;
  bio?: string | null;
  company?: string | null;
  location?: string | null;
  blog?: string | null;
  twitter_username?: string | null;
}

export function parseGithubUser(u: GhUser): LookupResult {
  const r: LookupResult = { fields: {}, links: {}, handles: { github: u.login } };
  r.fields!.name = u.name ?? undefined;
  r.fields!.photo = u.avatar_url ? `${u.avatar_url.split('?')[0]}?s=240` : undefined;
  r.fields!.bio = u.bio ?? undefined;
  r.fields!.company = u.company ? u.company.replace(/^@/, '').trim() : undefined;
  r.fields!.location = u.location ?? undefined;
  r.links!.github = u.html_url;
  if (u.blog) {
    const blog = /^https?:\/\//i.test(u.blog) ? u.blog : `https://${u.blog}`;
    const c = classifyUrl(blog);
    if (c) r.links![c.key] = c.url;
  }
  if (u.twitter_username) {
    r.handles!.x = u.twitter_username;
    r.links!.x = `https://x.com/${u.twitter_username}`;
  }
  return r;
}

function headers(token: string): Record<string, string> {
  const h: Record<string, string> = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
  if (token.trim()) h.Authorization = `Bearer ${token.trim()}`;
  return h;
}

export async function findGithubLogin(email: string, http: Http, token: string): Promise<string | null> {
  const h = headers(token);
  // Commits authored with this exact address, linked to an account.
  const commits = await http<{ items: Array<{ author: { login: string } | null; commit: { author: { email: string } } }> }>(
    `https://api.github.com/search/commits?q=${encodeURIComponent(`author-email:${email}`)}&per_page=5`,
    { headers: h },
  );
  const viaCommit = commits.items.find((i) => i.author && i.commit.author.email.toLowerCase() === email)?.author?.login;
  if (viaCommit) return viaCommit;
  // Accounts showing this exact address publicly.
  const users = await http<{ items: Array<{ login: string }> }>(
    `https://api.github.com/search/users?q=${encodeURIComponent(`${email} in:email`)}&per_page=2`,
    { headers: h },
  );
  return users.items.length === 1 ? users.items[0].login : null;
}

export const github: Source = {
  id: 'github',
  setting: 'github',
  cacheKey: ({ email }) => email,
  async lookup({ email, settings }, http) {
    try {
      const login = await findGithubLogin(email, http, settings.githubToken);
      if (!login) return null;
      const user = await http<GhUser>(`https://api.github.com/users/${encodeURIComponent(login)}`, {
        headers: headers(settings.githubToken),
      });
      return parseGithubUser(user);
    } catch (err) {
      if (err instanceof HttpError && (err.status === 403 || err.status === 429)) {
        throw new HttpError(err.status, settings.githubToken ? 'GitHub rate limit reached' : 'GitHub rate limit reached (add a token in settings)');
      }
      if (err instanceof HttpError && err.status === 422) return null;
      throw err;
    }
  },
};
