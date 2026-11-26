import { DEFAULT_AUTOMATED_PATTERNS } from './email';

export type LookupSource = 'gravatar' | 'github' | 'bluesky' | 'x' | 'wikidata' | 'website';

export const LOOKUP_SOURCES: Array<{ id: LookupSource; label: string; sends: string }> = [
  { id: 'gravatar', label: 'Gravatar', sends: "A SHA-256 hash of the contact's email, sent to Gravatar." },
  { id: 'github', label: 'GitHub', sends: "The contact's email address, sent to GitHub for a commit and user search." },
  { id: 'bluesky', label: 'Bluesky', sends: 'The email domain, or a handle another source found, sent to Bluesky.' },
  { id: 'x', label: 'X posts', sends: 'Their X username, sent to X with your X login, through X’s official embed.' },
  { id: 'wikidata', label: 'Wikidata', sends: "The company's domain, sent to Wikidata." },
  {
    id: 'website',
    label: 'Company website',
    sends: "A visit to the company's homepage (and their personal site, if a source links one) from your IP address.",
  },
];

export interface AiSettings {
  enabled: boolean;
  model: string;
  emailCount: number;
  baseUrl: string;
}

export interface Settings {
  /** Gmail addresses Rapporter has seen you signed in as. */
  myAddresses: string[];
  /** Other addresses that are you (aliases), added by hand. */
  extraAddresses: string[];
  googleClientId: string;
  /** Accounts connected to the Gmail API for email history. */
  connectedAccounts: string[];
  sources: Record<LookupSource, boolean>;
  githubToken: string;
  linkedinCapture: boolean;
  linkedinAutoUpdate: boolean;
  ai: AiSettings;
  automatedPatterns: string[];
  cacheDays: number;
}

export const DEFAULT_SETTINGS: Settings = {
  myAddresses: [],
  extraAddresses: [],
  googleClientId: '',
  connectedAccounts: [],
  sources: { gravatar: true, github: true, bluesky: true, x: true, wikidata: true, website: true },
  githubToken: '',
  linkedinCapture: false,
  linkedinAutoUpdate: true,
  ai: { enabled: false, model: '', emailCount: 10, baseUrl: 'http://localhost:11434' },
  automatedPatterns: DEFAULT_AUTOMATED_PATTERNS,
  cacheDays: 30,
};

const KEY = 'settings';

/** Merge stored settings over the defaults, so new settings get their default. */
export function withDefaults(stored: Partial<Settings> | undefined): Settings {
  const s = stored ?? {};
  return {
    ...DEFAULT_SETTINGS,
    ...s,
    sources: { ...DEFAULT_SETTINGS.sources, ...(s.sources ?? {}) },
    ai: { ...DEFAULT_SETTINGS.ai, ...(s.ai ?? {}) },
    automatedPatterns: s.automatedPatterns ?? DEFAULT_SETTINGS.automatedPatterns,
  };
}

export async function loadSettings(): Promise<Settings> {
  const got = await chrome.storage.local.get(KEY);
  return withDefaults(got[KEY] as Partial<Settings> | undefined);
}

export async function saveSettings(next: Settings): Promise<void> {
  await chrome.storage.local.set({ [KEY]: next });
}

export async function updateSettings(patch: (s: Settings) => Settings | void): Promise<Settings> {
  const current = await loadSettings();
  const copy = structuredClone(current);
  const result = patch(copy) ?? copy;
  await saveSettings(result);
  return result;
}

export function onSettingsChanged(cb: (s: Settings) => void): () => void {
  const listener = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
    if (area === 'local' && changes[KEY]) cb(withDefaults(changes[KEY].newValue as Partial<Settings>));
  };
  chrome.storage.onChanged.addListener(listener);
  return () => chrome.storage.onChanged.removeListener(listener);
}

export function myAddressSet(s: Settings): Set<string> {
  return new Set([...s.myAddresses, ...s.extraAddresses].map((a) => a.toLowerCase()));
}
