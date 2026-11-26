import { FIELD_PRIORITY, rankSourced, resolveField, resolveLink, setField, setLink } from '../card/resolve';
import { xUsernameFromUrl } from '../gmail/signature';
import { NeedsReconnect } from '../gmailapi/auth';
import { apiFor, fetchAccountHistory, searchUrl, totals } from '../gmailapi/history';
import { domainOf, isAutomated, isFreeMail, nameFromEmail } from '../shared/email';
import { FEATURE_ORIGINS } from '../shared/origins';
import { missingAccess } from '../shared/permissions';
import { loadSettings, type Settings } from '../shared/settings';
import {
  FIELD_KEYS,
  LINK_KEYS,
  type CardView,
  type Company,
  type Contact,
  type GmailContext,
  type Post,
  type SignatureData,
  type SourceId,
  type SourceStatus,
} from '../shared/types';
import { SOURCE_WAVES } from '../sources';
import { http, type LookupInput, type LookupResult, type Source } from '../sources/types';
import * as store from '../store/db';
import { gmailContextsFor, getTabContext } from './tabs';

/**
 * Per-contact state that isn't saved on the contact itself. Mirrored to session
 * storage, because Chrome stops an idle service worker after about 30 seconds.
 */
interface Live {
  company?: Company;
  posts: Post[];
  blueskyHandle?: string;
  signature?: SignatureData;
  statuses: CardView['sources'];
  historyLoading: boolean;
  historyError?: string;
  /** The Gmail account of the tab this contact was last opened from. */
  account?: string | null;
}

const LIVE_PREFIX = 'live|';
const RECONNECT_KEY = 'needsReconnect';
const live = new Map<string, Live>();
const inflight = new Map<string, Promise<CardView>>();

export type Emit = (email: string, card: CardView) => void;

async function getLive(email: string): Promise<Live> {
  let l = live.get(email);
  if (l) return l;
  const got = await chrome.storage.session.get(LIVE_PREFIX + email);
  const stored = got[LIVE_PREFIX + email] as Live | undefined;
  // A worker that stopped mid-lookup leaves nothing running: don't show it as loading.
  l = live.get(email) ?? stored ?? { posts: [], statuses: {}, historyLoading: false };
  if (!live.has(email)) {
    if (!inflight.size) {
      l.historyLoading = false;
      for (const [k, v] of Object.entries(l.statuses)) if (v?.status === 'loading') delete l.statuses[k];
    }
    live.set(email, l);
  }
  return live.get(email)!;
}

function saveLive(email: string) {
  const l = live.get(email);
  if (l) chrome.storage.session.set({ [LIVE_PREFIX + email]: l }).catch(() => {});
}

async function getReconnect(): Promise<Set<string>> {
  const got = await chrome.storage.session.get(RECONNECT_KEY);
  return new Set((got[RECONNECT_KEY] as string[] | undefined) ?? []);
}

async function setReconnect(account: string, needed: boolean) {
  const s = await getReconnect();
  if (needed === s.has(account)) return;
  if (needed) s.add(account);
  else s.delete(account);
  await chrome.storage.session.set({ [RECONNECT_KEY]: [...s] });
}

export async function markReconnected(account: string) {
  await setReconnect(account, false);
}

const handleRank = (s: SourceId) => {
  const order: SourceId[] = ['manual', 'signature', 'linkedin', 'github', 'gravatar', 'website', 'bluesky'];
  const i = order.indexOf(s);
  return i < 0 ? order.length : i;
};

function setHandle(c: Contact, key: 'x' | 'bluesky' | 'github', value: string | undefined, source: SourceId) {
  if (!value) return;
  const cur = c.handles[key];
  if (cur && cur.source !== source && handleRank(cur.source) <= handleRank(source)) return;
  c.handles[key] = { value: value.replace(/^@/, ''), source, at: new Date().toISOString() };
}

/** Fold what the Gmail page knows (display name, signature) into the contact. */
function applyGmail(c: Contact, name: string | undefined, sig: SignatureData | undefined) {
  if (name) setField(c, 'name', 'gmail', name);
  // Keep what an earlier signature taught us until a newer one replaces it.
  if (!sig) return;
  for (const k of ['title', 'company', 'phone'] as const) delete c.fields[k]?.signature;
  for (const k of LINK_KEYS) delete c.links[k]?.signature;
  setField(c, 'title', 'signature', sig.title);
  setField(c, 'company', 'signature', sig.company);
  setField(c, 'phone', 'signature', sig.phones[0]);
  for (const k of LINK_KEYS) if (sig.links[k]) setLink(c, k, 'signature', sig.links[k]);
  if (sig.links.x) setHandle(c, 'x', xUsernameFromUrl(sig.links.x) ?? undefined, 'signature');
  if (sig.links.bluesky) setHandle(c, 'bluesky', sig.links.bluesky.split('/').pop(), 'signature');
}

const PERSON_SOURCES = new Set(['gravatar', 'github', 'bluesky', 'personal-site']);

function sourceIdOf(src: Source): SourceId {
  return src.id === 'personal-site' ? 'website' : (src.id as SourceId);
}

export function applyResult(c: Contact, src: Source, result: LookupResult | null) {
  const sid = sourceIdOf(src);
  if (PERSON_SOURCES.has(src.id)) {
    // Replace whatever this source said before.
    for (const k of FIELD_KEYS) delete c.fields[k]?.[sid];
    for (const k of LINK_KEYS) delete c.links[k]?.[sid];
    for (const h of ['x', 'bluesky', 'github'] as const) if (c.handles[h]?.source === sid) delete c.handles[h];
  }
  if (!result) return;
  for (const [k, v] of Object.entries(result.fields ?? {})) if (v) setField(c, k as keyof Contact['fields'], sid, v);
  for (const [k, v] of Object.entries(result.links ?? {})) if (v) setLink(c, k as keyof Contact['links'], sid, v);
  for (const [k, v] of Object.entries(result.handles ?? {})) setHandle(c, k as 'x', v, sid);
}

function mergeCompany(l: Live, domain: string, part: Partial<Company> | undefined, sid: SourceId) {
  if (!part) return;
  const cur: Company = l.company ?? { domain, source: [] };
  // Wikidata's own name/description win over a homepage's marketing copy.
  const prefer = sid === 'wikidata';
  for (const [k, v] of Object.entries(part)) {
    if (!v || k === 'domain' || k === 'source') continue;
    const key = k as keyof Company;
    if (prefer || !cur[key]) (cur as unknown as Record<string, unknown>)[key] = v;
  }
  cur.source = Array.from(new Set([...(cur.source ?? []), sid]));
  l.company = cur;
}

function gmailNameAndSignature(email: string, ctxs: GmailContext[]): { name?: string; sig?: SignatureData } {
  let name: string | undefined;
  let sig: SignatureData | undefined;
  for (const c of ctxs.sort((a, b) => b.updatedAt - a.updatedAt)) {
    name ??= c.participants.find((p) => p.email === email)?.name;
    sig ??= c.signatures[email];
  }
  return { name, sig };
}

export async function assemble(email: string, settings: Settings, opts: { account?: string | null } = {}): Promise<CardView> {
  const contact = (await store.findContactByEmail(email)) ?? store.emptyContact(email);
  const l = await getLive(email);
  const [notes, history, capture, brief, missing, reconnect] = await Promise.all([
    store.listNotes(contact.id),
    store.listHistory(contact.id),
    store.getCaptureForContact(contact.id),
    store.getBrief(contact.id),
    missingAccess(settings),
    getReconnect(),
  ]);
  const account = opts.account ?? l.account ?? null;
  const header: CardView['header'] = {};
  for (const k of FIELD_KEYS) {
    const f = resolveField(contact, k);
    if (f) header[k] = f;
  }
  if (!header.name) {
    header.name = { value: nameFromEmail(email), source: 'gmail', at: contact.createdAt, alternatives: [] };
  }
  const links: CardView['links'] = {};
  for (const k of LINK_KEYS) {
    const v = resolveLink(contact, k);
    if (v) links[k] = v;
  }
  const connected = settings.connectedAccounts;
  const accountHistory = history.filter((h) => connected.includes(h.account));
  // Clearing the X link by hand hides the X handle too.
  const xHidden = contact.links.x?.manual?.value.trim() === '';
  const xHandle = xHidden ? undefined : contact.handles.x?.value ?? (links.x ? xUsernameFromUrl(links.x.url) ?? undefined : undefined);
  if (!links.x && xHandle) links.x = { url: `https://x.com/${xHandle}`, source: contact.handles.x?.source ?? 'website' };
  return {
    email,
    contactId: contact.id,
    isFreeMail: isFreeMail(email),
    automated: isAutomated(email, settings.automatedPatterns),
    header,
    links,
    xUsername: settings.sources.x ? xHandle : undefined,
    blueskyHandle: l.blueskyHandle,
    blueskyPosts: settings.sources.bluesky ? l.posts : [],
    company: isFreeMail(email) ? undefined : l.company,
    signature: l.signature,
    history: {
      accounts: accountHistory.sort((a, b) => a.account.localeCompare(b.account)),
      total: totals(accountHistory),
      searchUrl: searchUrl(email, account ?? connected[0]),
      connected,
      needsReconnect: connected.filter((a) => reconnect.has(a)),
      loading: l.historyLoading,
      error: l.historyError,
    },
    notes,
    brief,
    capture,
    sources: { ...l.statuses },
    missingPermissions: missing,
    updatedAt: Date.now(),
  };
}

async function lookupInput(email: string, settings: Settings): Promise<LookupInput> {
  const contact = (await store.findContactByEmail(email)) ?? store.emptyContact(email);
  const name = rankSourced(contact.fields.name)[0]?.value;
  return { email, domain: domainOf(email), isFreeMail: isFreeMail(email), contact, name, settings };
}

async function runSource(src: Source, email: string, settings: Settings, refresh: boolean, emit: () => void) {
  const l = await getLive(email);
  try {
    await runSourceInner(src, l, email, settings, refresh, emit);
  } finally {
    saveLive(email);
  }
}

async function runSourceInner(src: Source, l: Live, email: string, settings: Settings, refresh: boolean, emit: () => void) {
  const sid = src.id;
  if (!settings.sources[src.setting]) {
    l.statuses[sid] = { status: 'off' };
    return;
  }
  const input = await lookupInput(email, settings);
  const key = await src.cacheKey(input);
  if (!key) {
    // Nothing to look up (a free-mail domain, no personal site): not worth a status.
    delete l.statuses[sid];
    return;
  }
  const origins = [...FEATURE_ORIGINS[src.setting]];
  if (origins.length && !(await chrome.permissions.contains({ origins }))) {
    l.statuses[sid] = { status: 'needs-permission' };
    return;
  }
  let result: LookupResult | null;
  const cached = refresh ? undefined : await store.cacheGet<LookupResult | null>(src.id, key);
  if (cached) {
    result = cached.value;
  } else {
    l.statuses[sid] = { status: 'loading' };
    emit();
    try {
      result = await src.lookup(input, http);
      await store.cachePut(src.id, key, result ?? null, settings.cacheDays);
    } catch (err) {
      l.statuses[sid] = { status: 'error', error: (err as Error).message };
      return;
    }
  }
  await store.updateContact(input.contact.id, (c) => applyResult(c, src, result));
  if (result?.company) mergeCompany(l, input.domain, result.company, sourceIdOf(src));
  if (src.id === 'bluesky') {
    l.posts = result?.posts ?? [];
    l.blueskyHandle = result?.handles?.bluesky;
  }
  l.statuses[sid] = { status: result ? 'done' : 'empty' };
}

const HISTORY_FRESH_MS = 10 * 60 * 1000;

async function runHistory(email: string, contactId: string, settings: Settings, refresh: boolean, emit: () => void) {
  const l = await getLive(email);
  const accounts = settings.connectedAccounts;
  if (!accounts.length || !settings.googleClientId) return;
  const existing = await store.listHistory(contactId);
  const stale = accounts.filter((a) => {
    const h = existing.find((x) => x.account === a);
    return refresh || !h || Date.now() - Date.parse(h.fetchedAt) > HISTORY_FRESH_MS;
  });
  if (!stale.length) return;
  l.historyLoading = true;
  l.historyError = undefined;
  saveLive(email);
  emit();
  await Promise.all(
    stale.map(async (account) => {
      try {
        const h = await fetchAccountHistory(contactId, email, apiFor(account, settings.googleClientId), account);
        await setReconnect(account, false);
        await store.putHistory(h);
      } catch (err) {
        if (err instanceof NeedsReconnect) await setReconnect(account, true);
        else l.historyError = (err as Error).message;
      }
    }),
  );
  l.historyLoading = false;
  saveLive(email);
}

/** Put what the Gmail tabs know about this person on the contact. Returns the tab's account. */
async function applyTabData(email: string, tabId: number | undefined): Promise<{ account: string | null; contactId: string }> {
  const tabCtx = tabId != null ? await getTabContext(tabId) : null;
  const ctxs = (await gmailContextsFor(email)) as GmailContext[];
  if (tabCtx?.kind === 'gmail' && !ctxs.includes(tabCtx)) ctxs.unshift(tabCtx);
  const { name, sig } = gmailNameAndSignature(email, ctxs);
  const contact = await store.getOrCreateContact(email);
  await store.updateContact(contact.id, (c) => applyGmail(c, name, sig));
  const l = await getLive(email);
  if (sig || ctxs.length) l.signature = sig;
  if (tabCtx?.kind === 'gmail' && tabCtx.account) l.account = tabCtx.account;
  saveLive(email);
  return { account: l.account ?? null, contactId: contact.id };
}

/**
 * Build a card: saved data first (emitted at once), then each lookup and the
 * email history as they answer. Returns the finished card.
 */
export async function buildCard(email: string, opts: { tabId?: number; refresh?: boolean }, emit: Emit): Promise<CardView> {
  const key = `${email}|${opts.refresh ? 'r' : ''}`;
  const running = inflight.get(key);
  if (running) {
    // A build is already under way: take in what the page shows now (a newly
    // expanded signature, say) and answer with the card as it stands.
    const settings = await loadSettings();
    const { account } = await applyTabData(email, opts.tabId);
    const card = await assemble(email, settings, { account });
    emit(email, card);
    return card;
  }
  const p = (async () => {
    const settings = await loadSettings();
    const { account, contactId } = await applyTabData(email, opts.tabId);
    const l = await getLive(email);
    if (opts.refresh) {
      l.statuses = {};
      saveLive(email);
    }
    const contact = { id: contactId };

    const send = async () => emit(email, await assemble(email, settings, { account }));
    await send();

    const historyDone = runHistory(email, contact.id, settings, !!opts.refresh, () => void send()).then(send);
    for (const wave of SOURCE_WAVES) {
      await Promise.all(wave.map((src) => runSource(src, email, settings, !!opts.refresh, () => void send()).then(send)));
    }
    await historyDone;
    return assemble(email, settings, { account });
  })();
  inflight.set(key, p);
  try {
    return await p;
  } finally {
    inflight.delete(key);
  }
}

/** What a service-worker restart does to memory (session storage survives). For tests. */
export function dropLiveMemory() {
  live.clear();
}

export async function forgetLive() {
  live.clear();
  const all = await chrome.storage.session.get(null);
  const keys = Object.keys(all).filter((k) => k.startsWith(LIVE_PREFIX));
  if (keys.length) await chrome.storage.session.remove(keys);
}

export type { SourceStatus };
export { FIELD_PRIORITY };
