/** Where a value on the card came from. Order of trust lives in card/resolve.ts. */
export type SourceId =
  | 'manual'
  | 'linkedin'
  | 'signature'
  | 'github'
  | 'gravatar'
  | 'bluesky'
  | 'gmail'
  | 'wikidata'
  | 'website'
  | 'x';

export type FieldKey = 'name' | 'title' | 'company' | 'location' | 'photo' | 'bio' | 'phone';
export type LinkKey = 'linkedin' | 'github' | 'bluesky' | 'x' | 'website';

export const FIELD_KEYS: FieldKey[] = ['name', 'title', 'company', 'location', 'photo', 'bio', 'phone'];
export const LINK_KEYS: LinkKey[] = ['linkedin', 'github', 'bluesky', 'x', 'website'];

export interface Sourced<T = string> {
  value: T;
  source: SourceId;
  /** ISO date the value was learned (for LinkedIn, the capture date). */
  at: string;
}

/** A person, keyed by their primary email address. */
export interface Contact {
  id: string; // primary email, lower-case
  emails: string[];
  /** Every value each source has offered, per field. */
  fields: Partial<Record<FieldKey, Partial<Record<SourceId, Sourced>>>>;
  links: Partial<Record<LinkKey, Partial<Record<SourceId, Sourced>>>>;
  /** Handles discovered along the way (used to chain lookups). */
  handles: { x?: Sourced; bluesky?: Sourced; github?: Sourced };
  linkedinProfileUrl?: string;
  createdAt: string;
  updatedAt: string;
}

export interface Note {
  id?: number;
  contactId: string;
  text: string;
  createdAt: string;
}

export interface LinkedInFields {
  name?: string;
  headline?: string;
  title?: string;
  company?: string;
  location?: string;
  photoUrl?: string;
}

export interface LinkedInCapture {
  profileUrl: string; // canonical https://www.linkedin.com/in/<slug>/
  contactId: string;
  fields: LinkedInFields;
  /** Fields you changed before saving. Auto-update leaves these alone. */
  corrected?: Array<keyof LinkedInFields>;
  /** Local copy of the photo as a data: URL (LinkedIn's photo links expire). */
  photo?: string;
  capturedAt: string;
}

export interface HistoryMessageRef {
  id: string;
  date: string; // ISO
  subject: string;
}

export interface AccountHistory {
  key: string; // `${contactId}|${account}`
  contactId: string;
  account: string;
  threads: number;
  messages: number;
  /** True when the count hit the 1,000 cap. */
  threadsCapped: boolean;
  messagesCapped: boolean;
  first?: HistoryMessageRef;
  /** True when the oldest message could not be reached within the paging limit. */
  firstApprox?: boolean;
  latest?: HistoryMessageRef;
  lastFromThem?: HistoryMessageRef;
  lastFromYou?: HistoryMessageRef;
  fetchedAt: string;
}

export interface CacheEntry {
  key: string; // `${source}|${lookupKey}`
  source: string;
  value: unknown;
  expiresAt: number;
  fetchedAt: number;
}

export interface Brief {
  contactId: string;
  text: string;
  model: string;
  emailsUsed: number;
  createdAt: string;
}

export interface Company {
  domain: string;
  name?: string;
  description?: string;
  logo?: string;
  website?: string;
  wikipedia?: string;
  source?: SourceId[];
  bluesky?: string;
}

export interface Post {
  text: string;
  url: string;
  createdAt: string;
  likes?: number;
  reposts?: number;
  replies?: number;
}

/** What the Gmail page tells us about one person on the open thread or draft. */
export interface Participant {
  email: string;
  name?: string;
  /** Roles seen: sender of some message, recipient, draft recipient. */
  roles: Array<'from' | 'to' | 'cc' | 'bcc' | 'draft'>;
  automated: boolean;
}

export interface SignatureData {
  title?: string;
  company?: string;
  phones: string[];
  links: Partial<Record<LinkKey, string>>;
  /** The raw signature lines used, for transparency. */
  lines: string[];
}

export type GmailMode = 'thread' | 'compose' | 'none';

export interface GmailContext {
  kind: 'gmail';
  account: string | null;
  mode: GmailMode;
  threadId?: string;
  subject?: string;
  participants: Participant[];
  /** Who the card should show by default. */
  primary: string | null;
  /** The person you last hovered over or picked in the switcher. Wins over
   *  `primary` until the thread or draft changes. Kept by the service worker. */
  focused?: string | null;
  signatures: Record<string, SignatureData>;
  updatedAt: number;
}

export interface LinkedInContext {
  kind: 'linkedin';
  profileUrl: string | null;
  fields: LinkedInFields | null;
  /** Set when this tab was opened by Find on LinkedIn. */
  findFor?: string | null;
  /** Contact already linked to this profile. */
  linkedTo?: string | null;
  autoUpdated?: boolean;
  updatedAt: number;
}

export type TabContext = GmailContext | LinkedInContext;

export type SourceStatus = 'off' | 'idle' | 'loading' | 'done' | 'empty' | 'error' | 'needs-permission';

export interface CardField {
  value: string;
  source: SourceId;
  at: string;
  /** All values offered, best first. */
  alternatives: Sourced[];
}

export interface CardView {
  email: string;
  contactId: string;
  isFreeMail: boolean;
  automated: boolean;
  header: Partial<Record<FieldKey, CardField>>;
  links: Partial<Record<LinkKey, { url: string; source: SourceId }>>;
  xUsername?: string;
  blueskyHandle?: string;
  blueskyPosts: Post[];
  company?: Company;
  signature?: SignatureData;
  history: {
    accounts: AccountHistory[];
    total?: { threads: number; messages: number; capped: boolean };
    searchUrl: string;
    connected: string[];
    needsReconnect: string[];
    loading: boolean;
    error?: string;
  };
  notes: Note[];
  brief?: Brief;
  capture?: LinkedInCapture;
  sources: Partial<Record<string, { status: SourceStatus; error?: string }>>;
  missingPermissions: string[];
  updatedAt: number;
}
