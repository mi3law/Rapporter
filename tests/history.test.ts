import { describe, expect, it, vi } from 'vitest';
import { buildAuthUrl, parseRedirect } from '../src/gmailapi/auth';
import { bodyText, COUNT_CAP, decodeBase64Url, fetchAccountHistory, GmailApi, historyQuery, searchUrl, totals } from '../src/gmailapi/history';

function b64url(s: string) {
  return Buffer.from(s, 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** A tiny fake of the Gmail API's list/get endpoints. */
function fakeGmail(opts: { messages: number; threads: number; fromThem?: string; fromYou?: string }) {
  const msgIds = Array.from({ length: opts.messages }, (_, i) => `m${i}`); // newest first
  const threadIds = Array.from({ length: opts.threads }, (_, i) => `t${i}`);
  const calls: string[] = [];
  const fetchFn = vi.fn(async (url: string) => {
    calls.push(url);
    const u = new URL(url);
    const q = u.searchParams.get('q') ?? '';
    const max = Number(u.searchParams.get('maxResults') ?? 100);
    const start = Number(u.searchParams.get('pageToken') ?? 0);
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
    if (u.pathname.endsWith('/messages') && q.startsWith('from:me')) return json({ messages: opts.fromYou ? [{ id: opts.fromYou }] : [] });
    if (u.pathname.endsWith('/messages') && !q.includes(' OR ') && q.startsWith('from:')) return json({ messages: opts.fromThem ? [{ id: opts.fromThem }] : [] });
    if (u.pathname.endsWith('/messages') || u.pathname.endsWith('/threads')) {
      const all = u.pathname.endsWith('/messages') ? msgIds : threadIds;
      const page = all.slice(start, start + max);
      const key = u.pathname.endsWith('/messages') ? 'messages' : 'threads';
      return json({ [key]: page.map((id) => ({ id })), nextPageToken: start + max < all.length ? String(start + max) : undefined });
    }
    const id = u.pathname.split('/').pop()!;
    const n = Number(id.replace(/\D/g, '')) || 0;
    return json({ id, internalDate: String(Date.UTC(2026, 10, 25) - n * 86400000), payload: { headers: [{ name: 'Subject', value: `Subject ${id}` }] } });
  });
  return { fetchFn: fetchFn as unknown as typeof fetch, calls };
}

describe('Gmail email history', () => {
  it('builds the PRD search', () => {
    expect(historyQuery('jane@acme.com')).toBe('from:jane@acme.com OR to:jane@acme.com OR cc:jane@acme.com');
    expect(searchUrl('jane@acme.com', 'sam@example.com')).toBe(
      'https://mail.google.com/mail/u/?authuser=sam%40example.com#search/from%3Ajane%40acme.com%20OR%20to%3Ajane%40acme.com%20OR%20cc%3Ajane%40acme.com',
    );
  });

  it('counts exactly, and finds first, latest, last from them and from you', async () => {
    const { fetchFn } = fakeGmail({ messages: 42, threads: 9, fromThem: 'm3', fromYou: 'm0' });
    const api = new GmailApi('sam@example.com', async () => 'tok', fetchFn);
    const h = await fetchAccountHistory('jane@acme.com', 'jane@acme.com', api, 'sam@example.com');
    expect(h).toMatchObject({ messages: 42, threads: 9, messagesCapped: false, threadsCapped: false, firstApprox: false });
    expect(h.latest?.id).toBe('m0');
    expect(h.first?.id).toBe('m41');
    expect(h.lastFromThem?.subject).toBe('Subject m3');
    expect(h.lastFromYou?.id).toBe('m0');
  });

  it('caps counts at 1,000 and shows them as 1,000+', async () => {
    const { fetchFn } = fakeGmail({ messages: 1200, threads: 1100 });
    const api = new GmailApi('sam@example.com', async () => 'tok', fetchFn);
    const h = await fetchAccountHistory('j', 'jane@acme.com', api, 'sam@example.com');
    expect(h.messages).toBe(COUNT_CAP);
    expect(h.messagesCapped).toBe(true);
    expect(h.threads).toBe(COUNT_CAP);
    expect(h.threadsCapped).toBe(true);
    expect(h.first?.id).toBe('m1199'); // the real oldest, found by paging ids
  });

  it('sums accounts', () => {
    const base = { contactId: 'c', key: 'k', fetchedAt: '', messagesCapped: false, threadsCapped: false };
    expect(totals([{ ...base, account: 'a', threads: 2, messages: 5 }, { ...base, account: 'b', threads: 1, messages: 1 }])).toEqual({ threads: 3, messages: 6, capped: false });
  });

  it('reads plain-text bodies without quoted history', () => {
    const payload = {
      mimeType: 'multipart/alternative',
      parts: [
        { mimeType: 'text/plain', body: { data: b64url('Sounds great — let’s do Tuesday.\n\nOn Mon, Jane wrote:\n> old stuff') } },
        { mimeType: 'text/html', body: { data: b64url('<p>html</p>') } },
      ],
    };
    expect(bodyText(payload)).toBe('Sounds great — let’s do Tuesday.');
    expect(decodeBase64Url(b64url('héllo'))).toBe('héllo');
  });
});

describe('Google sign-in', () => {
  it('asks for gmail.readonly for one account, silently when not interactive', () => {
    const url = new URL(buildAuthUrl('cid.apps.googleusercontent.com', 'sam@example.com', false, 's1', 'https://id.chromiumapp.org/'));
    expect(url.searchParams.get('scope')).toBe('https://www.googleapis.com/auth/gmail.readonly');
    expect(url.searchParams.get('login_hint')).toBe('sam@example.com');
    expect(url.searchParams.get('prompt')).toBe('none');
    expect(url.searchParams.get('response_type')).toBe('token');
  });

  it('checks state and reads the token from the redirect', () => {
    expect(parseRedirect('https://id.chromiumapp.org/#access_token=abc&expires_in=3599&state=s1', 's1')).toEqual({ accessToken: 'abc', expiresIn: 3599 });
    expect(() => parseRedirect('https://id.chromiumapp.org/#access_token=abc&state=evil', 's1')).toThrow(/state/);
    expect(() => parseRedirect('https://id.chromiumapp.org/#error=access_denied&state=s1', 's1')).toThrow(/access_denied/);
  });
});
