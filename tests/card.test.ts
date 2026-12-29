import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { assemble, buildCard, dropLiveMemory, forgetLive } from '../src/background/card';
import { linkFromTab, onLinkedInPage, saveCapture } from '../src/background/linkedin';
import { setTabContext } from '../src/background/tabs';
import { resolveField, setField } from '../src/card/resolve';
import { DEFAULT_SETTINGS, loadSettings, saveSettings, type Settings } from '../src/shared/settings';
import type { CardView, GmailContext } from '../src/shared/types';
import * as store from '../src/store/db';
import { granted } from './setup';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function mockNetwork() {
  const calls: string[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    if (url.startsWith('https://api.gravatar.com/v3/profiles/'))
      return json({ display_name: 'Jane Doe', avatar_url: 'https://0.gravatar.com/avatar/h', location: 'Oakland', job_title: 'Engineer' });
    if (url.startsWith('https://api.github.com/search/commits'))
      return json({ items: [{ author: { login: 'janed' }, commit: { author: { email: 'jane@acme.com' } } }] });
    if (url.startsWith('https://api.github.com/users/janed'))
      return json({ login: 'janed', html_url: 'https://github.com/janed', name: 'Jane Q. Doe', avatar_url: 'https://avatars.githubusercontent.com/u/1', location: 'Oakland, CA' });
    return new Response('not found', { status: 404 });
  });
  vi.stubGlobal('fetch', fetchMock);
  return calls;
}

async function settingsWith(fn: (s: Settings) => void) {
  const s = structuredClone(DEFAULT_SETTINGS);
  s.sources = { gravatar: false, github: false, bluesky: false, x: false, wikidata: false, website: false };
  fn(s);
  await saveSettings(s);
}

const ctx: GmailContext = {
  kind: 'gmail',
  account: 'sam@example.com',
  mode: 'thread',
  threadId: 't1',
  participants: [{ email: 'jane@acme.com', name: 'Jane Doe', roles: ['from'], automated: false }],
  primary: 'jane@acme.com',
  signatures: {
    'jane@acme.com': { title: 'VP of Engineering', company: 'Acme Corp', phones: ['+1 415 555 0134'], links: { x: 'https://x.com/janedoe' }, lines: [] },
  },
  updatedAt: Date.now(),
};

beforeEach(() => {
  (globalThis as unknown as { indexedDB: IDBFactory }).indexedDB = new IDBFactory();
  store.resetDbConnection();
  forgetLive();
  vi.unstubAllGlobals();
});

describe('card pipeline', () => {
  it('shows saved and page data at once, then fills in lookups in priority order', async () => {
    const calls = mockNetwork();
    await settingsWith((s) => {
      s.sources.gravatar = true;
      s.sources.github = true;
      s.sources.x = true;
    });
    await setTabContext(1, ctx);
    const emitted: CardView[] = [];
    const card = await buildCard('jane@acme.com', { tabId: 1 }, (_e, c) => emitted.push(c));

    // First emit: no lookups yet, but the signature is already on the card.
    expect(emitted[0].header.title?.value).toBe('VP of Engineering');
    expect(emitted[0].header.photo).toBeUndefined();

    // Signature beats GitHub beats Gravatar for title; GitHub beats Gravatar for name and photo.
    expect(card.header.title).toMatchObject({ value: 'VP of Engineering', source: 'signature' });
    expect(card.header.name).toMatchObject({ value: 'Jane Q. Doe', source: 'github' });
    expect(card.header.photo?.source).toBe('github');
    expect(card.header.location).toMatchObject({ value: 'Oakland, CA', source: 'github' });
    expect(card.header.phone?.value).toBe('+1 415 555 0134');
    expect(card.links.github?.url).toBe('https://github.com/janed');
    expect(card.xUsername).toBe('janedoe');
    expect(card.sources.gravatar?.status).toBe('done');
    expect(card.sources.github?.status).toBe('done');
    expect(card.sources.wikidata?.status).toBe('off');
    expect(card.signature?.company).toBe('Acme Corp');

    // Nothing but the Gravatar hash and the GitHub lookups left the browser.
    expect(calls.every((u) => u.startsWith('https://api.gravatar.com/') || u.startsWith('https://api.github.com/'))).toBe(true);
    expect(calls.find((u) => u.includes('gravatar'))).not.toContain('acme');

    // Second open uses the 30-day cache.
    const before = calls.length;
    await buildCard('jane@acme.com', { tabId: 1 }, () => {});
    expect(calls.length).toBe(before);

    // Refresh looks everything up again.
    await buildCard('jane@acme.com', { tabId: 1, refresh: true }, () => {});
    expect(calls.length).toBeGreaterThan(before);
  });

  it('marks switched-on sources that Chrome has not approved', async () => {
    mockNetwork();
    granted.all = false;
    await settingsWith((s) => (s.sources.github = true));
    const card = await buildCard('jane@acme.com', {}, () => {});
    expect(card.sources.github?.status).toBe('needs-permission');
    expect(card.missingPermissions).toEqual(['github']);
  });

  it('lets your manual edit win, and an empty edit hide a field', async () => {
    await settingsWith(() => {});
    await setTabContext(1, ctx);
    await buildCard('jane@acme.com', { tabId: 1 }, () => {});
    await store.updateContact('jane@acme.com', (c) => setField(c, 'title', 'manual', 'CTO'));
    let card = await buildCard('jane@acme.com', { tabId: 1 }, () => {});
    expect(card.header.title).toMatchObject({ value: 'CTO', source: 'manual' });
    await store.updateContact('jane@acme.com', (c) => setField(c, 'company', 'manual', ''));
    card = await buildCard('jane@acme.com', { tabId: 1 }, () => {});
    expect(card.header.company).toBeUndefined();
  });

  it('puts a LinkedIn capture second only to manual edits, with its date', async () => {
    await settingsWith(() => {});
    await setTabContext(1, ctx);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/jpeg' } })));
    await saveCapture('jane@acme.com', 'https://www.linkedin.com/in/JaneDoe/', {
      name: 'Jane Doe',
      title: 'Head of Platform',
      company: 'Acme Rockets',
      location: 'Oakland, California',
      photoUrl: 'https://media.licdn.com/p.jpg',
    });
    const card = await buildCard('jane@acme.com', { tabId: 1 }, () => {});
    expect(card.header.title).toMatchObject({ value: 'Head of Platform', source: 'linkedin' });
    expect(card.header.photo?.value).toBe('data:image/jpeg;base64,AQID');
    expect(card.capture?.profileUrl).toBe('https://www.linkedin.com/in/janedoe/');
    expect(card.links.linkedin?.url).toBe('https://www.linkedin.com/in/janedoe/');
  });

  it('keeps the card for free-mail contacts free of company lookups', async () => {
    mockNetwork();
    await settingsWith((s) => {
      s.sources.wikidata = true;
      s.sources.website = true;
    });
    const card = await buildCard('someone@gmail.com', {}, () => {});
    expect(card.isFreeMail).toBe(true);
    expect(card.company).toBeUndefined();
    expect(card.sources.wikidata).toBeUndefined();
  });
});

describe('fixes from review', () => {
  it('keeps company, signature and statuses after the worker restarts', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('list=search')) return json({ query: { search: [{ title: 'Q1' }] } });
        if (url.includes('wbgetentities')) return json({ entities: { Q1: { id: 'Q1', labels: { en: { value: 'Acme Corporation' } } } } });
        return new Response('', { status: 404 });
      }),
    );
    await settingsWith((s) => (s.sources.wikidata = true));
    await setTabContext(1, ctx);
    await buildCard('jane@acme.com', { tabId: 1 }, () => {});
    dropLiveMemory();
    const card = await assemble('jane@acme.com', await loadSettings());
    expect(card.company?.name).toBe('Acme Corporation');
    expect(card.signature?.title).toBe('VP of Engineering');
    expect(card.sources.wikidata?.status).toBe('done');
  });

  it('takes in a signature that appears while a build is still running', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        await gate;
        return new Response('', { status: 404 });
      }),
    );
    await settingsWith((s) => (s.sources.github = true));
    const noSig: GmailContext = { ...ctx, signatures: {} };
    await setTabContext(1, noSig);
    const first = buildCard('jane@acme.com', { tabId: 1 }, () => {});
    await new Promise((r) => setTimeout(r, 20));
    await setTabContext(1, ctx); // the message with the signature was expanded
    const second = await buildCard('jane@acme.com', { tabId: 1 }, () => {});
    expect(second.header.title?.value).toBe('VP of Engineering');
    release();
    await first;
  });

  it('hides X entirely when you clear the X link', async () => {
    await settingsWith((s) => (s.sources.x = true));
    await setTabContext(1, ctx);
    let card = await buildCard('jane@acme.com', { tabId: 1 }, () => {});
    expect(card.xUsername).toBe('janedoe');
    await store.updateContact('jane@acme.com', (c) => {
      c.links.x = { ...(c.links.x ?? {}), manual: { value: '', source: 'manual', at: '' } };
    });
    card = await buildCard('jane@acme.com', { tabId: 1 }, () => {});
    expect(card.links.x).toBeUndefined();
    expect(card.xUsername).toBeUndefined();
  });

  it("LinkedIn auto-update fills in late fields and keeps the saved photo when this visit's download fails", async () => {
    await settingsWith((s) => (s.linkedinCapture = true));
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new Uint8Array([9]), { headers: { 'content-type': 'image/png' } })));
    await saveCapture('jane@acme.com', 'https://www.linkedin.com/in/janedoe/', { name: 'Jane Doe', title: 'Fixed by me', photoUrl: 'https://media.licdn.com/a.png' });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 403 })));
    // First report: just the name. Then the page finishes rendering.
    await onLinkedInPage(5, 'https://www.linkedin.com/in/janedoe/', { name: 'Jane Doe' });
    const ctx2 = await onLinkedInPage(5, 'https://www.linkedin.com/in/janedoe/', { name: 'Jane Doe', company: 'Acme Rockets', photoUrl: 'https://media.licdn.com/b.png' });
    expect(ctx2.autoUpdated).toBe(true);
    const cap = (await store.getCapture('https://www.linkedin.com/in/janedoe/'))!;
    expect(cap.fields.company).toBe('Acme Rockets');
    expect(cap.fields.title).toBe('Fixed by me');
    expect(cap.photo).toBe('data:image/png;base64,CQ==');
  });

  describe('corrections made before saving a LinkedIn profile', () => {
    const url = 'https://www.linkedin.com/in/janedoe/';
    const page = { name: 'Jane Doe', title: 'Wrong title', company: 'Acme', location: 'Oakland' };

    beforeEach(async () => {
      await settingsWith((s) => (s.linkedinCapture = true));
      await onLinkedInPage(5, url, page);
    });

    it('survive later visits, while other fields still update', async () => {
      await linkFromTab(5, 'jane@acme.com', url, { ...page, title: 'Right title' });
      // Two visits: the correction has to outlive the first auto-update too.
      await onLinkedInPage(6, url, { ...page, company: 'Acme Rockets' });
      await onLinkedInPage(7, url, { ...page, title: 'Another title', company: 'Acme Rockets', location: 'Berlin' });
      const c = (await store.findContactByEmail('jane@acme.com'))!;
      expect(resolveField(c, 'title')?.value).toBe('Right title');
      expect(resolveField(c, 'company')?.value).toBe('Acme Rockets');
      expect(resolveField(c, 'location')?.value).toBe('Berlin');
    });

    it('include a field you cleared', async () => {
      await linkFromTab(5, 'jane@acme.com', url, { ...page, location: '' });
      await onLinkedInPage(6, url, { ...page, company: 'Acme Rockets' });
      const c = (await store.findContactByEmail('jane@acme.com'))!;
      expect(resolveField(c, 'location')).toBeUndefined();
      expect(resolveField(c, 'company')?.value).toBe('Acme Rockets');
    });

    it('are dropped when you re-save what the page shows', async () => {
      await linkFromTab(5, 'jane@acme.com', url, { ...page, title: 'Right title' });
      await linkFromTab(5, 'jane@acme.com', url, page);
      await onLinkedInPage(6, url, { ...page, title: 'New title' });
      const c = (await store.findContactByEmail('jane@acme.com'))!;
      expect(resolveField(c, 'title')?.value).toBe('New title');
    });
  });
});

describe('store', () => {
  it('saves dated notes, newest first', async () => {
    const c = await store.getOrCreateContact('jane@acme.com');
    await store.addNote(c.id, 'first');
    await new Promise((r) => setTimeout(r, 5));
    const n2 = await store.addNote(c.id, 'second');
    expect((await store.listNotes(c.id)).map((n) => n.text)).toEqual(['second', 'first']);
    await store.deleteNote(n2.id!);
    expect((await store.listNotes(c.id)).map((n) => n.text)).toEqual(['first']);
  });

  it('expires cache entries', async () => {
    await store.cachePut('github', 'k', { a: 1 }, 30);
    expect((await store.cacheGet('github', 'k'))?.value).toEqual({ a: 1 });
    await store.cachePut('github', 'old', { a: 2 }, -1);
    expect(await store.cacheGet('github', 'old')).toBeUndefined();
    expect(await store.pruneCache()).toBe(1);
  });

  it('merging an import never overwrites local notes that share an id', async () => {
    const a = await store.getOrCreateContact('a@x.com');
    await store.addNote(a.id, 'local note');
    const imported = { notes: [{ id: 1, contactId: 'b@y.com', text: 'from the other browser', createdAt: '2026-01-01T00:00:00Z' }] };
    await store.restoreAll(imported, 'merge');
    await store.restoreAll(imported, 'merge'); // twice: no duplicates
    expect((await store.listNotes(a.id)).map((n) => n.text)).toEqual(['local note']);
    expect((await store.listNotes('b@y.com')).map((n) => n.text)).toEqual(['from the other browser']);
  });

  it('exports and imports everything', async () => {
    const c = await store.getOrCreateContact('jane@acme.com');
    await store.updateContact(c.id, (x) => setField(x, 'name', 'manual', 'Jane'));
    await store.addNote(c.id, 'hello');
    const dump = JSON.parse(JSON.stringify(await store.dumpAll()));
    await store.deleteEverything();
    expect(await store.findContactByEmail('jane@acme.com')).toBeUndefined();
    await store.restoreAll(dump, 'replace');
    const back = (await store.findContactByEmail('jane@acme.com'))!;
    expect(resolveField(back, 'name')?.value).toBe('Jane');
    expect((await store.listNotes(back.id))[0].text).toBe('hello');
  });
});
