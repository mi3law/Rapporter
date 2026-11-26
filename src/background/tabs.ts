import type { TabContext } from '../shared/types';

/**
 * What each Gmail / LinkedIn tab last told us. Mirrored to session storage so
 * it survives Chrome stopping the service worker.
 */
const KEY = 'tabContexts';
const FIND_KEY = 'findTabs';

const contexts = new Map<number, TabContext>();
let loaded: Promise<void> | null = null;

function load(): Promise<void> {
  loaded ??= chrome.storage.session.get([KEY]).then((got) => {
    const stored = (got[KEY] ?? {}) as Record<string, TabContext>;
    for (const [k, v] of Object.entries(stored)) if (!contexts.has(Number(k))) contexts.set(Number(k), v);
  });
  return loaded;
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;
function persist() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    chrome.storage.session.set({ [KEY]: Object.fromEntries(contexts) }).catch(() => {});
  }, 150);
}

export async function getTabContext(tabId: number): Promise<TabContext | null> {
  await load();
  return contexts.get(tabId) ?? null;
}

export async function setTabContext(tabId: number, ctx: TabContext): Promise<void> {
  await load();
  contexts.set(tabId, ctx);
  persist();
}

export async function patchTabContext<T extends TabContext>(tabId: number, fn: (ctx: T) => T | void): Promise<T | null> {
  await load();
  const cur = contexts.get(tabId) as T | undefined;
  if (!cur) return null;
  const next = fn(cur) ?? cur;
  contexts.set(tabId, next);
  persist();
  return next;
}

export async function dropTab(tabId: number): Promise<void> {
  await load();
  contexts.delete(tabId);
  persist();
  const finds = await getFindTabs();
  if (finds[tabId]) {
    delete finds[tabId];
    await chrome.storage.session.set({ [FIND_KEY]: finds });
  }
}

/** Tabs opened by "Find on LinkedIn", mapped to the contact they were opened for. */
export async function getFindTabs(): Promise<Record<number, string>> {
  const got = await chrome.storage.session.get(FIND_KEY);
  return (got[FIND_KEY] as Record<number, string>) ?? {};
}

export async function setFindTab(tabId: number, email: string | null): Promise<void> {
  const finds = await getFindTabs();
  if (email) finds[tabId] = email;
  else delete finds[tabId];
  await chrome.storage.session.set({ [FIND_KEY]: finds });
}

/** All Gmail contexts that mention an address (to find its signature and name). */
export async function gmailContextsFor(email: string): Promise<TabContext[]> {
  await load();
  return Array.from(contexts.values()).filter(
    (c) => c.kind === 'gmail' && (c.participants.some((p) => p.email === email) || !!c.signatures[email]),
  );
}
