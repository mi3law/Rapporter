import { buildPrompt, listModels, writeBrief } from '../ai/ollama';
import { clearManual, setField, setLink } from '../card/resolve';
import { authorize, forgetToken } from '../gmailapi/auth';
import { apiFor, recentEmails, type EmailForBrief } from '../gmailapi/history';
import { normalizeEmail } from '../shared/email';
import { PANEL_PORT, type ContentMessage, type PushEvent, type RequestEnvelope, type Requests, type RequestType } from '../shared/messages';
import { FEATURE_ORIGINS } from '../shared/origins';
import { DEFAULT_SETTINGS, loadSettings, saveSettings, updateSettings, withDefaults, type Settings } from '../shared/settings';
import type { CardView, FieldKey, GmailContext, LinkKey, TabContext } from '../shared/types';
import * as store from '../store/db';
import { assemble, buildCard, forgetLive, markReconnected } from './card';
import { deleteCapture, find, linkedInCaptureActive, linkFromTab, onLinkedInPage, syncLinkedInScript } from './linkedin';
import { onPanelClosed, onPanelOpened, onTabLeft } from './panel';
import { dropTab, getTabContext, patchTabContext, setFindTab, setTabContext } from './tabs';

interface PanelConn {
  port: chrome.runtime.Port;
  watching: number | null;
}

const panels = new Set<PanelConn>();

function push(conn: PanelConn, e: PushEvent) {
  try {
    conn.port.postMessage(e);
  } catch {
    panels.delete(conn);
  }
}

export function pushContext(tabId: number, context: TabContext | null) {
  for (const p of panels) if (p.watching === tabId) push(p, { event: 'context', tabId, context });
}

export function pushCard(email: string, card: CardView) {
  for (const p of panels) push(p, { event: 'card', email, card });
}

async function freshCard(email: string, tabId?: number): Promise<CardView> {
  const settings = await loadSettings();
  const ctx = tabId != null ? await getTabContext(tabId) : null;
  const card = await assemble(email, settings, { account: ctx?.kind === 'gmail' ? ctx.account : null });
  pushCard(email, card);
  return card;
}

function requireEmail(raw: string): string {
  const e = normalizeEmail(raw);
  if (!e) throw new Error(`Not an email address: ${raw}`);
  return e;
}

const EXPORT_VERSION = 1;

/**
 * Chrome stops an idle service worker after ~30 seconds, and a pending fetch
 * doesn't count as activity. Calling an extension API resets the timer, so
 * long jobs (a slow local model) ping it while they run.
 */
async function keepAlive<T>(work: Promise<T>): Promise<T> {
  const timer = setInterval(() => void chrome.runtime.getPlatformInfo().catch(() => {}), 20_000);
  try {
    return await work;
  } finally {
    clearInterval(timer);
  }
}

type Handler<K extends RequestType> = (payload: Requests[K]['req'], conn: PanelConn) => Promise<Requests[K]['res']>;
type Handlers = { [K in RequestType]: Handler<K> };

const handlers: Handlers = {
  async watch({ tabId }, conn) {
    conn.watching = tabId;
    void onPanelOpened(tabId);
    return getTabContext(tabId);
  },

  async focus({ tabId, email }) {
    const ctx = await patchTabContext<TabContext>(tabId, (c) => (c.kind === 'gmail' ? { ...c, focused: requireEmail(email) } : c));
    pushContext(tabId, ctx);
    return ctx;
  },

  async card({ email, tabId, refresh }) {
    return buildCard(requireEmail(email), { tabId, refresh }, pushCard);
  },

  async 'note:add'({ email, text }) {
    const e = requireEmail(email);
    const c = await store.getOrCreateContact(e);
    if (text.trim()) await store.addNote(c.id, text.trim());
    return freshCard(e);
  },

  async 'note:update'({ email, id, text }) {
    await store.updateNote(id, text.trim());
    return freshCard(requireEmail(email));
  },

  async 'note:delete'({ email, id }) {
    await store.deleteNote(id);
    return freshCard(requireEmail(email));
  },

  async 'field:set'({ email, kind, key, value }) {
    const e = requireEmail(email);
    const c = await store.getOrCreateContact(e);
    await store.updateContact(c.id, (ct) => {
      if (value === null) clearManual(ct, kind, key);
      else if (kind === 'field') setField(ct, key as FieldKey, 'manual', value);
      else setLink(ct, key as LinkKey, 'manual', value);
      if (kind === 'link' && key === 'x' && value) {
        const handle = value.match(/(?:x|twitter)\.com\/([A-Za-z0-9_]{1,15})/i)?.[1] ?? value.replace(/^@/, '');
        ct.handles.x = { value: handle, source: 'manual', at: new Date().toISOString() };
      }
      if (kind === 'link' && key === 'x' && value === null && ct.handles.x?.source === 'manual') delete ct.handles.x;
    });
    return freshCard(e);
  },

  async 'brief:write'({ email }) {
    const e = requireEmail(email);
    const settings = await loadSettings();
    if (!settings.ai.enabled) throw new Error('Turn on the AI brief in settings first');
    if (!settings.ai.model) throw new Error('Pick an Ollama model in settings first');
    const card = await assemble(e, settings);
    let emails: EmailForBrief[] = [];
    const n = settings.ai.emailCount;
    if (n > 0 && settings.googleClientId) {
      const perAccount = await keepAlive(Promise.all(
        settings.connectedAccounts.map((a) => recentEmails(apiFor(a, settings.googleClientId), e, n).catch(() => [] as EmailForBrief[])),
      ));
      emails = perAccount
        .flat()
        .sort((a, b) => a.date.localeCompare(b.date))
        .slice(-n);
    }
    const text = await keepAlive(writeBrief(settings.ai.baseUrl, settings.ai.model, buildPrompt(card, emails), chrome.runtime.id));
    await store.putBrief({ contactId: card.contactId, text, model: settings.ai.model, emailsUsed: emails.length, createdAt: new Date().toISOString() });
    return freshCard(e);
  },

  async 'linkedin:find'({ email, tabId }) {
    return find(requireEmail(email), tabId);
  },

  async 'linkedin:link'({ tabId, email, fields, profileUrl }) {
    const e = requireEmail(email);
    const contactId = await linkFromTab(tabId, e, profileUrl, fields);
    pushContext(tabId, await getTabContext(tabId));
    await freshCard(e);
    return { contactId };
  },

  async 'linkedin:dismiss'({ tabId }) {
    await setFindTab(tabId, null);
    const ctx = await patchTabContext<TabContext>(tabId, (c) => (c.kind === 'linkedin' ? { ...c, findFor: null } : c));
    pushContext(tabId, ctx);
    return true;
  },

  async 'capture:delete'({ email }) {
    const e = requireEmail(email);
    await deleteCapture(e);
    return freshCard(e);
  },

  async 'history:connect'({ account, interactive }) {
    const settings = await loadSettings();
    const a = requireEmail(account);
    await authorize(settings.googleClientId, a, interactive);
    await markReconnected(a);
    await updateSettings((s) => {
      if (!s.connectedAccounts.includes(a)) s.connectedAccounts.push(a);
    });
    return { account: a };
  },

  async 'history:disconnect'({ account }) {
    const a = requireEmail(account);
    await forgetToken(a);
    await updateSettings((s) => {
      s.connectedAccounts = s.connectedAccounts.filter((x) => x !== a);
    });
    return true;
  },

  async 'contacts:search'({ query }) {
    const found = await store.searchContacts(query);
    return found.map((c) => ({
      id: c.id,
      email: c.id,
      name: Object.values(c.fields.name ?? {}).find(Boolean)?.value,
    }));
  },

  async 'contacts:get'({ email }) {
    return (await store.findContactByEmail(requireEmail(email))) ?? null;
  },

  async 'ollama:models'({ baseUrl }) {
    return listModels(baseUrl, chrome.runtime.id);
  },

  async 'data:export'() {
    const settings = await loadSettings();
    const { githubToken: _omit, ...safeSettings } = settings;
    return JSON.stringify(
      { app: 'rapporter', version: EXPORT_VERSION, exportedAt: new Date().toISOString(), settings: safeSettings, data: await store.dumpAll() },
      null,
      2,
    );
  },

  async 'data:import'({ json, mode }) {
    let parsed: { app?: string; version?: number; settings?: Partial<Settings>; data?: Record<string, unknown[]> };
    try {
      parsed = JSON.parse(json);
    } catch {
      throw new Error('That file is not valid JSON');
    }
    if (parsed.app !== 'rapporter' || !parsed.data) throw new Error('That file is not a Rapporter export');
    await store.restoreAll(parsed.data as never, mode);
    if (parsed.settings) {
      const current = await loadSettings();
      const incoming = withDefaults(parsed.settings);
      await saveSettings({
        ...incoming,
        githubToken: current.githubToken,
        // Switches that need Chrome's approval stay as they are here until you turn them on again.
        sources: current.sources,
        linkedinCapture: current.linkedinCapture,
        ai: { ...incoming.ai, enabled: current.ai.enabled },
        myAddresses: Array.from(new Set([...current.myAddresses, ...incoming.myAddresses])),
      });
    }
    await forgetLive();
    return { contacts: (parsed.data.contacts ?? []).length };
  },

  async 'data:deleteAll'() {
    await store.deleteEverything();
    const settings = await loadSettings();
    for (const a of settings.connectedAccounts) await forgetToken(a);
    await saveSettings({ ...DEFAULT_SETTINGS, sources: { ...DEFAULT_SETTINGS.sources } });
    await forgetLive();
    await syncLinkedInScript().catch(() => {});
    // LinkedIn capture and Ollama are off by default: give their access back.
    await chrome.permissions.remove({ origins: [...FEATURE_ORIGINS.linkedin, ...FEATURE_ORIGINS.ollama] }).catch(() => {});
    return true;
  },

  async 'cache:clear'() {
    await store.clearCache();
    await forgetLive();
    return true;
  },

  async 'linkedin:sync'() {
    return { registered: await syncLinkedInScript() };
  },
};

export function handlePanelPort(port: chrome.runtime.Port) {
  if (port.name !== PANEL_PORT) return;
  const conn: PanelConn = { port, watching: null };
  panels.add(conn);
  port.onDisconnect.addListener(() => {
    panels.delete(conn);
    if (conn.watching != null) void onPanelClosed(conn.watching);
  });
  port.onMessage.addListener(async (msg: RequestEnvelope) => {
    const handler = handlers[msg.type] as Handler<RequestType> | undefined;
    if (!handler) {
      port.postMessage({ id: msg.id, ok: false, error: `Unknown request ${msg.type}` });
      return;
    }
    try {
      const result = await handler(msg.payload as never, conn);
      port.postMessage({ id: msg.id, ok: true, result });
    } catch (err) {
      console.warn('[rapporter]', msg.type, err);
      try {
        port.postMessage({ id: msg.id, ok: false, error: (err as Error).message ?? String(err) });
      } catch {
        /* panel went away */
      }
    }
  });
}

function sameGmail(a: GmailContext, b: GmailContext): boolean {
  return JSON.stringify({ ...a, updatedAt: 0, focused: null }) === JSON.stringify({ ...b, updatedAt: 0, focused: null });
}

export async function handleContentMessage(msg: ContentMessage, sender: chrome.runtime.MessageSender) {
  const tabId = sender.tab?.id;
  if (tabId == null) return;
  if (msg.type === 'gmail:context') {
    const prev = await getTabContext(tabId);
    const sameThread = prev?.kind === 'gmail' && prev.threadId === msg.context.threadId && prev.mode === msg.context.mode;
    const keep = sameThread && prev.focused && msg.context.participants.some((p) => p.email === prev.focused);
    const next: GmailContext = {
      ...msg.context,
      // Keep the person you hovered or picked while the thread stays the same.
      focused: keep ? prev.focused : null,
    };
    if (prev?.kind === 'gmail' && sameGmail(prev, next) && prev.focused === next.focused) return;
    await setTabContext(tabId, next);
    pushContext(tabId, next);
    if (next.account) {
      const s = await loadSettings();
      if (!s.myAddresses.includes(next.account)) {
        await updateSettings((x) => {
          if (!x.myAddresses.includes(next.account!)) x.myAddresses.push(next.account!);
        });
      }
    }
  } else if (msg.type === 'gmail:hover') {
    const ctx = await patchTabContext<GmailContext>(tabId, (c) =>
      c.kind === 'gmail' && c.focused !== msg.email && c.participants.some((p) => p.email === msg.email) ? { ...c, focused: msg.email } : c,
    );
    if (ctx) pushContext(tabId, ctx);
  } else if (msg.type === 'linkedin:page') {
    // A reader injected before capture was turned off keeps running until its
    // tab reloads: ignore it unless capture is on and still has access.
    if (!(await linkedInCaptureActive())) return;
    const ctx = await onLinkedInPage(tabId, msg.profileUrl, msg.fields);
    pushContext(tabId, ctx);
    if (ctx.autoUpdated && ctx.linkedTo) await freshCard(ctx.linkedTo);
  }
}

export async function onTabRemoved(tabId: number) {
  await dropTab(tabId);
}

/**
 * Without the "tabs" permission Chrome hides URLs of sites Rapporter has no
 * access to, so an unknown URL means the tab has left Gmail and LinkedIn.
 */
export async function onTabUpdated(tabId: number, info: { url?: string; status?: string }) {
  if (!info.url && info.status !== 'loading') return;
  if (!(await getTabContext(tabId))) return;
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  await onTabNavigated(tabId, tab?.url ?? info.url);
}

export async function onTabNavigated(tabId: number, url: string | undefined) {
  const ctx = await getTabContext(tabId);
  if (!ctx) return;
  const host = (() => {
    try {
      return new URL(url ?? '').hostname;
    } catch {
      return '';
    }
  })();
  const stillThere = (ctx.kind === 'gmail' && host === 'mail.google.com') || (ctx.kind === 'linkedin' && host.endsWith('linkedin.com'));
  if (!stillThere) {
    await dropTab(tabId);
    pushContext(tabId, null);
    await onTabLeft(tabId, url);
  }
}
