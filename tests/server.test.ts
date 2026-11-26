import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it } from 'vitest';
import { forgetLive } from '../src/background/card';
import { handleContentMessage, handlePanelPort } from '../src/background/server';
import { PANEL_PORT, type PushEvent, type ResponseEnvelope } from '../src/shared/messages';
import { DEFAULT_SETTINGS, loadSettings, saveSettings } from '../src/shared/settings';
import type { GmailContext } from '../src/shared/types';
import * as store from '../src/store/db';

/** A fake side panel connected to the worker over a port. */
function connectPanel() {
  const onMessage: Array<(m: unknown) => void> = [];
  const onDisconnect: Array<() => void> = [];
  const received: Array<ResponseEnvelope | PushEvent> = [];
  const port = {
    name: PANEL_PORT,
    postMessage: (m: ResponseEnvelope | PushEvent) => received.push(structuredClone(m)),
    onMessage: { addListener: (f: (m: unknown) => void) => onMessage.push(f) },
    onDisconnect: { addListener: (f: () => void) => onDisconnect.push(f) },
  };
  handlePanelPort(port as unknown as chrome.runtime.Port);
  let id = 0;
  const request = async <T = unknown>(type: string, payload: unknown): Promise<T> => {
    const myId = ++id;
    for (const f of onMessage) f({ id: myId, type, payload });
    for (let i = 0; i < 200; i++) {
      const r = received.find((m) => 'id' in m && m.id === myId) as ResponseEnvelope | undefined;
      if (r) {
        if (!r.ok) throw new Error(r.error);
        return r.result as T;
      }
      await new Promise((res) => setTimeout(res, 5));
    }
    throw new Error(`no reply to ${type}`);
  };
  const pushes = () => received.filter((m): m is PushEvent => 'event' in m);
  return { request, pushes };
}

const sender = (tabId: number) => ({ id: 'gkloajilaammopeaabmkoldbbokaboej', tab: { id: tabId } }) as chrome.runtime.MessageSender;

function ctx(threadId: string, extra: Partial<GmailContext> = {}): GmailContext {
  return {
    kind: 'gmail',
    account: 'sam@example.com',
    mode: 'thread',
    threadId,
    participants: [
      { email: 'jane@acme.com', name: 'Jane', roles: ['from'], automated: false },
      { email: 'bob@globex.com', name: 'Bob', roles: ['to'], automated: false },
    ],
    primary: 'jane@acme.com',
    signatures: {},
    updatedAt: Date.now(),
    focused: null,
    ...extra,
  };
}

beforeEach(async () => {
  (globalThis as unknown as { indexedDB: IDBFactory }).indexedDB = new IDBFactory();
  store.resetDbConnection();
  forgetLive();
  await saveSettings({ ...structuredClone(DEFAULT_SETTINGS), sources: { gravatar: false, github: false, bluesky: false, x: false, wikidata: false, website: false } });
});

describe('service worker messaging', () => {
  it('pushes Gmail context to the panel watching that tab, and learns your account', async () => {
    const panel = connectPanel();
    expect(await panel.request('watch', { tabId: 7 })).toBeNull();
    await handleContentMessage({ type: 'gmail:context', context: ctx('t1') }, sender(7));
    await handleContentMessage({ type: 'gmail:context', context: ctx('t1') }, sender(8)); // another tab: not pushed
    const pushed = panel.pushes().filter((p) => p.event === 'context');
    expect(pushed).toHaveLength(1);
    expect((await loadSettings()).myAddresses).toEqual(['sam@example.com']);
  });

  it('keeps the hovered or picked person until the thread changes', async () => {
    const panel = connectPanel();
    await panel.request('watch', { tabId: 1 });
    await handleContentMessage({ type: 'gmail:context', context: ctx('t1') }, sender(1));
    await handleContentMessage({ type: 'gmail:hover', email: 'bob@globex.com' }, sender(1));
    let current = await panel.request<GmailContext>('watch', { tabId: 1 });
    expect(current.focused).toBe('bob@globex.com');

    // Same thread re-read (Gmail mutated the page): focus stays.
    await handleContentMessage({ type: 'gmail:context', context: ctx('t1', { subject: 'changed' }) }, sender(1));
    current = await panel.request('watch', { tabId: 1 });
    expect(current.focused).toBe('bob@globex.com');

    // Picking in the switcher.
    await panel.request('focus', { tabId: 1, email: 'jane@acme.com' });
    current = await panel.request('watch', { tabId: 1 });
    expect(current.focused).toBe('jane@acme.com');

    // A different thread: back to the default person.
    await handleContentMessage({ type: 'gmail:context', context: ctx('t2') }, sender(1));
    current = await panel.request('watch', { tabId: 1 });
    expect(current.focused).toBeNull();

    // Hovering someone not on the thread changes nothing.
    await handleContentMessage({ type: 'gmail:hover', email: 'stranger@x.com' }, sender(1));
    current = await panel.request('watch', { tabId: 1 });
    expect(current.focused).toBeNull();
  });

  it('adds notes and edits through the port, and round-trips an export', async () => {
    const panel = connectPanel();
    let card = await panel.request<{ notes: Array<{ text: string }>; header: { title?: { value: string; source: string } } }>('note:add', {
      email: 'Jane@Acme.com',
      text: '  Likes rockets ',
    });
    expect(card.notes.map((n) => n.text)).toEqual(['Likes rockets']);
    card = await panel.request('field:set', { email: 'jane@acme.com', kind: 'field', key: 'title', value: 'CTO' });
    expect(card.header.title).toMatchObject({ value: 'CTO', source: 'manual' });

    await saveSettings({ ...(await loadSettings()), githubToken: 'secret-token' });
    const json = await panel.request<string>('data:export', {});
    expect(json).not.toContain('secret-token');

    await panel.request('data:deleteAll', {});
    expect(await store.findContactByEmail('jane@acme.com')).toBeUndefined();
    expect((await loadSettings()).sources.github).toBe(true); // back to defaults
    await saveSettings({ ...(await loadSettings()), sources: { gravatar: false, github: false, bluesky: false, x: false, wikidata: false, website: false } });

    const res = await panel.request<{ contacts: number }>('data:import', { json, mode: 'replace' });
    expect(res.contacts).toBe(1);
    const back = await panel.request<{ notes: Array<{ text: string }> }>('card', { email: 'jane@acme.com' });
    expect(back.notes[0].text).toBe('Likes rockets');
  });

  it('ignores LinkedIn pages while capture is off', async () => {
    const panel = connectPanel();
    await panel.request('watch', { tabId: 3 });
    await handleContentMessage({ type: 'linkedin:page', profileUrl: 'https://www.linkedin.com/in/janedoe/', fields: { name: 'Jane' } }, sender(3));
    expect(panel.pushes()).toHaveLength(0);
    expect(await panel.request('watch', { tabId: 3 })).toBeNull();
  });

  it('rejects files that are not Rapporter exports', async () => {
    const panel = connectPanel();
    await expect(panel.request('data:import', { json: '{"hello":1}', mode: 'merge' })).rejects.toThrow(/not a Rapporter export/);
    await expect(panel.request('data:import', { json: 'nope', mode: 'merge' })).rejects.toThrow(/not valid JSON/);
  });
});
