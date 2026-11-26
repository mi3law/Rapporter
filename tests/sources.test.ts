import { describe, expect, it, vi } from 'vitest';
import { bluesky, latestPosts, nameMatches } from '../src/sources/bluesky';
import { github, parseGithubUser } from '../src/sources/github';
import { gravatar, parseGravatar } from '../src/sources/gravatar';
import { HttpError, type Http, type LookupInput } from '../src/sources/types';
import { companySite, parsePage, personalSite, socialFromPage } from '../src/sources/website';
import { parseEntity, searchQuery, siteVariants, wikidata } from '../src/sources/wikidata';
import { DEFAULT_SETTINGS } from '../src/shared/settings';
import { emptyContact } from '../src/store/db';

function input(email: string, extra: Partial<LookupInput> = {}): LookupInput {
  const domain = email.split('@')[1];
  return {
    email,
    domain,
    isFreeMail: domain === 'gmail.com',
    contact: emptyContact(email),
    settings: structuredClone(DEFAULT_SETTINGS),
    ...extra,
  };
}

function fakeHttp(routes: Record<string, unknown>): Http & { calls: string[] } {
  const calls: string[] = [];
  const fn = (async (url: string) => {
    calls.push(url);
    for (const [prefix, value] of Object.entries(routes)) {
      if (url.startsWith(prefix)) {
        if (value instanceof HttpError) throw value;
        return value;
      }
    }
    throw new HttpError(404, `no route for ${url}`);
  }) as Http & { calls: string[] };
  fn.calls = calls;
  return fn;
}

describe('Gravatar', () => {
  it('maps a v3 profile to fields, links and handles', () => {
    const r = parseGravatar({
      display_name: 'Jane Doe',
      avatar_url: 'https://0.gravatar.com/avatar/abc',
      location: 'Oakland, CA',
      job_title: 'VP Engineering',
      company: 'Acme',
      description: 'Builds things',
      verified_accounts: [
        { service_type: 'github', url: 'https://github.com/janed' },
        { service_type: 'twitter', url: 'https://twitter.com/janedoe' },
        { service_type: 'bluesky', url: 'https://bsky.app/profile/jane.bsky.social' },
        { service_type: 'mastodon', url: 'https://hachyderm.io/@jane', is_hidden: true },
      ],
    });
    expect(r.fields).toMatchObject({ name: 'Jane Doe', location: 'Oakland, CA', title: 'VP Engineering', company: 'Acme' });
    expect(r.fields!.photo).toBe('https://0.gravatar.com/avatar/abc?s=240&d=404');
    expect(r.links).toEqual({ github: 'https://github.com/janed', x: 'https://x.com/janedoe', bluesky: 'https://bsky.app/profile/jane.bsky.social' });
    expect(r.handles).toEqual({ github: 'janed', x: 'janedoe', bluesky: 'jane.bsky.social' });
  });

  it('sends only a SHA-256 hash, and treats 404 as no profile', async () => {
    const http = fakeHttp({ 'https://api.gravatar.com/v3/profiles/': new HttpError(404, 'nope') });
    expect(await gravatar.lookup(input('Test@Example.com'), http)).toBeNull();
    expect(http.calls[0]).toBe('https://api.gravatar.com/v3/profiles/973dfe463ec85785f5f95af5ba3906eedb2d931c24e69824a89ea65dba4e813b');
    expect(http.calls[0]).not.toContain('example.com');
  });
});

describe('GitHub', () => {
  it('finds the login by commit email, then reads the profile', async () => {
    const http = fakeHttp({
      'https://api.github.com/search/commits': {
        items: [{ author: { login: 'janed' }, commit: { author: { email: 'jane@acme.com' } } }],
      },
      'https://api.github.com/users/janed': {
        login: 'janed',
        html_url: 'https://github.com/janed',
        name: 'Jane Doe',
        company: '@acme',
        blog: 'janedoe.dev',
        twitter_username: 'janedoe',
        avatar_url: 'https://avatars.githubusercontent.com/u/1?v=4',
      },
    });
    const r = (await github.lookup(input('jane@acme.com'), http))!;
    expect(r.fields).toMatchObject({ name: 'Jane Doe', company: 'acme', photo: 'https://avatars.githubusercontent.com/u/1?s=240' });
    expect(r.links).toMatchObject({ github: 'https://github.com/janed', website: 'https://janedoe.dev/', x: 'https://x.com/janedoe' });
    expect(r.handles).toMatchObject({ x: 'janedoe', github: 'janed' });
    expect(decodeURIComponent(http.calls[0])).toContain('author-email:jane@acme.com');
  });

  it('falls back to a user search, and accepts only one exact match', async () => {
    const http = fakeHttp({
      'https://api.github.com/search/commits': { items: [] },
      'https://api.github.com/search/users': { items: [{ login: 'a' }, { login: 'b' }] },
    });
    expect(await github.lookup(input('jane@acme.com'), http)).toBeNull();
  });

  it('says to add a token when rate limited', async () => {
    const http = fakeHttp({ 'https://api.github.com/search/commits': new HttpError(403, 'limit') });
    await expect(github.lookup(input('jane@acme.com'), http)).rejects.toThrow(/add a token/);
  });

  it('cleans profile fields', () => {
    const r = parseGithubUser({ login: 'x', html_url: 'https://github.com/x', blog: '', company: null, twitter_username: null });
    expect(r.links).toEqual({ github: 'https://github.com/x' });
  });
});

describe('Bluesky', () => {
  const profile = { did: 'did:plc:abc', handle: 'jane.bsky.social', displayName: 'Jane Doe', avatar: 'https://cdn.bsky.app/a.jpg', description: 'hi' };
  const feed = {
    feed: [
      { post: { uri: 'at://did:plc:abc/app.bsky.feed.post/3k1', record: { text: 'First!', createdAt: '2026-11-20T10:00:00Z' }, likeCount: 2 } },
      { post: { uri: 'at://did:plc:abc/app.bsky.feed.post/3k2', record: { text: 'Reposted' } }, reason: { $type: 'repost' } },
      { post: { uri: 'at://did:plc:abc/app.bsky.feed.post/3k3', record: { text: 'Second', createdAt: '2026-11-19T10:00:00Z' } } },
    ],
  };

  it('uses a handle another source linked, and returns the latest original posts', async () => {
    const c = emptyContact('jane@acme.com');
    c.handles.bluesky = { value: 'jane.bsky.social', source: 'gravatar', at: '' };
    const http = fakeHttp({
      'https://public.api.bsky.app/xrpc/app.bsky.actor.getProfile': profile,
      'https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed': feed,
    });
    const r = (await bluesky.lookup(input('jane@acme.com', { contact: c }), http))!;
    expect(r.links!.bluesky).toBe('https://bsky.app/profile/jane.bsky.social');
    expect(r.posts!.map((p) => p.text)).toEqual(['First!', 'Second']);
    expect(r.posts![0].url).toBe('https://bsky.app/profile/jane.bsky.social/post/3k1');
  });

  it("files a domain handle under the company when the name doesn't match", async () => {
    const http = fakeHttp({
      'https://public.api.bsky.app/xrpc/app.bsky.actor.getProfile': { ...profile, handle: 'acme.com', displayName: 'Acme Corp' },
      'https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed': feed,
    });
    const r = (await bluesky.lookup(input('jane@acme.com', { name: 'Jane Doe' }), http))!;
    expect(r.company?.bluesky).toBe('https://bsky.app/profile/acme.com');
    expect(r.fields).toBeUndefined();
  });

  it('skips free-mail domains with no linked handle', async () => {
    expect(await bluesky.cacheKey(input('jane@gmail.com'))).toBeNull();
  });

  it('matches names loosely', () => {
    expect(nameMatches('Jane D.', 'Jane Doe')).toBe(true);
    expect(nameMatches('Acme', 'Jane Doe')).toBe(false);
    expect(latestPosts('h', [], 3)).toEqual([]);
  });
});

describe('Wikidata', () => {
  it("searches the company's official website in its common forms", () => {
    expect(siteVariants('acme.com')).toContain('https://www.acme.com/');
    expect(searchQuery('acme.com')).toMatch(/^haswbstatement:P856=https:\/\/acme\.com\/\|P856=/);
  });

  it('reads name, description, logo and Wikipedia link', () => {
    const r = parseEntity(
      {
        id: 'Q1',
        labels: { en: { value: 'Acme Corporation' } },
        descriptions: { en: { value: 'American rocket maker' } },
        claims: { P154: [{ mainsnak: { datavalue: { value: 'Acme logo.svg' } } }], P856: [{ mainsnak: { datavalue: { value: 'https://acme.com/' } } }] },
        sitelinks: { enwiki: { title: 'Acme Corporation', url: 'https://en.wikipedia.org/wiki/Acme_Corporation' } },
      },
      'acme.com',
    );
    expect(r.company).toEqual({
      domain: 'acme.com',
      name: 'Acme Corporation',
      description: 'American rocket maker',
      logo: 'https://commons.wikimedia.org/wiki/Special:FilePath/Acme%20logo.svg?width=96',
      website: 'https://acme.com/',
      wikipedia: 'https://en.wikipedia.org/wiki/Acme_Corporation',
    });
  });

  it('tries the registrable domain after a subdomain', async () => {
    const http = vi.fn(async (url: string) => {
      if (url.includes('list=search')) return url.includes(encodeURIComponent('https://mail.acme.com/')) ? { query: { search: [] } } : { query: { search: [{ title: 'Q1' }] } };
      return { entities: { Q1: { id: 'Q1', labels: { en: { value: 'Acme' } } } } };
    }) as unknown as Http;
    const r = await wikidata.lookup(input('jane@mail.acme.com'), http);
    expect(r?.company?.name).toBe('Acme');
  });

  it('never looks up free-mail domains', async () => {
    expect(await wikidata.cacheKey(input('jane@gmail.com'))).toBeNull();
  });
});

describe('Website', () => {
  const html = `<!doctype html><html><head>
    <title>Acme | Rockets for everyone</title>
    <meta property="og:site_name" content="Acme &amp; Co">
    <meta name="description" content="We make rockets.">
    <meta name="twitter:creator" content="@janedoe">
    <link rel="icon" href="/favicon-32.png" sizes="32x32">
    <link rel="apple-touch-icon" href="/apple.png">
    <link rel="me" href="https://bsky.app/profile/jane.bsky.social">
    </head><body><a href="https://github.com/janed" rel="me">GitHub</a><a href="https://x.com/share?u=1">share</a></body></html>`;

  it('parses meta tags, icon and rel=me links', () => {
    const p = parsePage(html, 'https://acme.com/');
    expect(p.siteName).toBe('Acme & Co');
    expect(p.description).toBe('We make rockets.');
    expect(p.icon).toBe('https://acme.com/apple.png');
    expect(p.relMe).toEqual(['https://bsky.app/profile/jane.bsky.social', 'https://github.com/janed']);
  });

  it('pulls a person’s handles from their own site', () => {
    const r = socialFromPage(parsePage(html, 'https://janedoe.dev/'));
    expect(r.handles).toMatchObject({ x: 'janedoe', bluesky: 'jane.bsky.social', github: 'janed' });
    expect(r.links!.x).toBe('https://x.com/janedoe');
  });

  it('reads the company homepage', async () => {
    const http = (async () => html) as unknown as Http;
    const r = await companySite.lookup(input('jane@acme.com'), http);
    expect(r?.company).toMatchObject({ name: 'Acme & Co', description: 'We make rockets.', website: 'https://acme.com/' });
  });

  it('only visits a personal site that is not the company domain', async () => {
    const c = emptyContact('jane@acme.com');
    c.links.website = { github: { value: 'https://acme.com/', source: 'github', at: '' } };
    expect(await personalSite.cacheKey(input('jane@acme.com', { contact: c }))).toBeNull();
    c.links.website = { github: { value: 'https://janedoe.dev/', source: 'github', at: '' } };
    expect(await personalSite.cacheKey(input('jane@acme.com', { contact: c }))).toBe('https://janedoe.dev/');
  });
});
