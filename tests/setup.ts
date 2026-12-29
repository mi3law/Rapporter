import 'fake-indexeddb/auto';
import { beforeEach, vi } from 'vitest';

type Listener = (changes: Record<string, { newValue?: unknown; oldValue?: unknown }>, area: string) => void;

function makeArea(name: string, listeners: Set<Listener>) {
  let data: Record<string, unknown> = {};
  return {
    async get(keys?: string | string[] | null) {
      if (keys == null) return structuredClone(data);
      const list = Array.isArray(keys) ? keys : [keys];
      const out: Record<string, unknown> = {};
      for (const k of list) if (k in data) out[k] = structuredClone(data[k]);
      return out;
    },
    async set(items: Record<string, unknown>) {
      const changes: Record<string, { newValue?: unknown; oldValue?: unknown }> = {};
      for (const [k, v] of Object.entries(items)) {
        changes[k] = { oldValue: data[k], newValue: structuredClone(v) };
        data[k] = structuredClone(v);
      }
      for (const l of listeners) l(changes, name);
    },
    async remove(keys: string | string[]) {
      for (const k of Array.isArray(keys) ? keys : [keys]) delete data[k];
    },
    async clear() {
      data = {};
    },
    _reset() {
      data = {};
    },
  };
}

export const storageListeners = new Set<Listener>();
const local = makeArea('local', storageListeners);
const session = makeArea('session', storageListeners);

export const granted = { all: true };

/** Open tabs. Like Chrome, leave `url` out for sites Rapporter has no access to. */
export const openTabs = new Map<number, { id: number; url?: string }>();

const chromeMock = {
  runtime: { id: 'gkloajilaammopeaabmkoldbbokaboej', getManifest: () => ({ version: '0.1.0' }) },
  storage: {
    local,
    session,
    onChanged: {
      addListener: (l: Listener) => storageListeners.add(l),
      removeListener: (l: Listener) => storageListeners.delete(l),
    },
  },
  permissions: {
    contains: vi.fn(async () => granted.all),
    request: vi.fn(async () => true),
    remove: vi.fn(async () => true),
  },
  identity: {
    getRedirectURL: () => 'https://gkloajilaammopeaabmkoldbbokaboej.chromiumapp.org/',
    launchWebAuthFlow: vi.fn(),
  },
  tabs: {
    create: vi.fn(async (o: { url: string }) => ({ id: 99, url: o.url })),
    get: vi.fn(async (id: number) => {
      const tab = openTabs.get(id);
      if (!tab) throw new Error(`No tab with id: ${id}.`);
      return tab;
    }),
  },
  sidePanel: { setOptions: vi.fn(async (_o: { tabId?: number; path?: string; enabled?: boolean }) => {}) },
  scripting: {
    getRegisteredContentScripts: vi.fn(async () => []),
    registerContentScripts: vi.fn(async () => {}),
    unregisterContentScripts: vi.fn(async () => {}),
  },
};

(globalThis as unknown as { chrome: typeof chromeMock }).chrome = chromeMock;

// Tests never touch the network: any fetch a test didn't mock fails loudly.
globalThis.fetch = (async (input: RequestInfo | URL) => {
  throw new Error(`Network is disabled in tests (tried ${String(input)})`);
}) as typeof fetch;

beforeEach(() => {
  local._reset();
  session._reset();
  granted.all = true;
  openTabs.clear();
  vi.clearAllMocks();
});
