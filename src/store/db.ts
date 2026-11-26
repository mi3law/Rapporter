import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { AccountHistory, Brief, CacheEntry, Contact, LinkedInCapture, Note } from '../shared/types';

interface RapporterDB extends DBSchema {
  contacts: { key: string; value: Contact; indexes: { emails: string; linkedin: string } };
  captures: { key: string; value: LinkedInCapture; indexes: { contactId: string } };
  notes: { key: number; value: Note; indexes: { contactId: string } };
  history: { key: string; value: AccountHistory; indexes: { contactId: string } };
  cache: { key: string; value: CacheEntry; indexes: { expiresAt: number } };
  briefs: { key: string; value: Brief };
}

export const STORES = ['contacts', 'captures', 'notes', 'history', 'cache', 'briefs'] as const;
export type StoreName = (typeof STORES)[number];

const DB_NAME = 'rapporter';
const DB_VERSION = 1;

let dbPromise: Promise<IDBPDatabase<RapporterDB>> | null = null;

export function db(): Promise<IDBPDatabase<RapporterDB>> {
  dbPromise ??= openDB<RapporterDB>(DB_NAME, DB_VERSION, {
    upgrade(d) {
      const contacts = d.createObjectStore('contacts', { keyPath: 'id' });
      contacts.createIndex('emails', 'emails', { multiEntry: true, unique: false });
      contacts.createIndex('linkedin', 'linkedinProfileUrl', { unique: false });
      const captures = d.createObjectStore('captures', { keyPath: 'profileUrl' });
      captures.createIndex('contactId', 'contactId');
      const notes = d.createObjectStore('notes', { keyPath: 'id', autoIncrement: true });
      notes.createIndex('contactId', 'contactId');
      const history = d.createObjectStore('history', { keyPath: 'key' });
      history.createIndex('contactId', 'contactId');
      const cache = d.createObjectStore('cache', { keyPath: 'key' });
      cache.createIndex('expiresAt', 'expiresAt');
      d.createObjectStore('briefs', { keyPath: 'contactId' });
    },
  });
  return dbPromise;
}

/** For tests: forget the open connection. */
export function resetDbConnection() {
  dbPromise = null;
}

const now = () => new Date().toISOString();

export function emptyContact(email: string): Contact {
  const t = now();
  return { id: email, emails: [email], fields: {}, links: {}, handles: {}, createdAt: t, updatedAt: t };
}

export async function findContactByEmail(email: string): Promise<Contact | undefined> {
  const d = await db();
  return (await d.get('contacts', email)) ?? (await d.getFromIndex('contacts', 'emails', email));
}

export async function getOrCreateContact(email: string): Promise<Contact> {
  const found = await findContactByEmail(email);
  if (found) return found;
  const c = emptyContact(email);
  await (await db()).put('contacts', c);
  return c;
}

export async function putContact(c: Contact): Promise<void> {
  c.updatedAt = now();
  await (await db()).put('contacts', c);
}

/** Read-modify-write a contact inside one transaction, so parallel sources don't clobber each other. */
export async function updateContact(id: string, fn: (c: Contact) => void): Promise<Contact> {
  const d = await db();
  const tx = d.transaction('contacts', 'readwrite');
  const c = (await tx.store.get(id)) ?? emptyContact(id);
  fn(c);
  c.updatedAt = now();
  await tx.store.put(c);
  await tx.done;
  return c;
}

export async function searchContacts(query: string, limit = 20): Promise<Contact[]> {
  const q = query.trim().toLowerCase();
  const d = await db();
  const out: Contact[] = [];
  let cursor = await d.transaction('contacts').store.openCursor();
  while (cursor && out.length < limit) {
    const c = cursor.value;
    const names = Object.values(c.fields.name ?? {}).map((s) => s?.value.toLowerCase() ?? '');
    if (!q || c.emails.some((e) => e.includes(q)) || names.some((n) => n.includes(q))) out.push(c);
    cursor = await cursor.continue();
  }
  return out;
}

export async function contactByLinkedIn(profileUrl: string): Promise<Contact | undefined> {
  return (await db()).getFromIndex('contacts', 'linkedin', profileUrl);
}

// Notes ---------------------------------------------------------------------

export async function listNotes(contactId: string): Promise<Note[]> {
  const notes = await (await db()).getAllFromIndex('notes', 'contactId', contactId);
  return notes.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function addNote(contactId: string, text: string): Promise<Note> {
  const note: Note = { contactId, text, createdAt: now() };
  const id = await (await db()).add('notes', note);
  return { ...note, id };
}

export async function updateNote(id: number, text: string): Promise<void> {
  const d = await db();
  const n = await d.get('notes', id);
  if (n) await d.put('notes', { ...n, text });
}

export async function deleteNote(id: number): Promise<void> {
  await (await db()).delete('notes', id);
}

// LinkedIn captures -----------------------------------------------------------

export async function getCaptureForContact(contactId: string): Promise<LinkedInCapture | undefined> {
  const all = await (await db()).getAllFromIndex('captures', 'contactId', contactId);
  return all.sort((a, b) => b.capturedAt.localeCompare(a.capturedAt))[0];
}

export async function getCapture(profileUrl: string): Promise<LinkedInCapture | undefined> {
  return (await db()).get('captures', profileUrl);
}

export async function putCapture(c: LinkedInCapture): Promise<void> {
  await (await db()).put('captures', c);
}

export async function deleteCapturesForContact(contactId: string): Promise<void> {
  const d = await db();
  const tx = d.transaction('captures', 'readwrite');
  for (const key of await tx.store.index('contactId').getAllKeys(contactId)) await tx.store.delete(key);
  await tx.done;
}

// Email history -----------------------------------------------------------------

export async function listHistory(contactId: string): Promise<AccountHistory[]> {
  return (await db()).getAllFromIndex('history', 'contactId', contactId);
}

export async function putHistory(h: AccountHistory): Promise<void> {
  await (await db()).put('history', h);
}

// Lookup cache --------------------------------------------------------------------

export async function cacheGet<T>(source: string, key: string): Promise<{ value: T; fetchedAt: number } | undefined> {
  const entry = await (await db()).get('cache', `${source}|${key}`);
  if (!entry || entry.expiresAt < Date.now()) return undefined;
  return { value: entry.value as T, fetchedAt: entry.fetchedAt };
}

export async function cachePut(source: string, key: string, value: unknown, days: number): Promise<void> {
  const t = Date.now();
  await (await db()).put('cache', {
    key: `${source}|${key}`,
    source,
    value,
    fetchedAt: t,
    expiresAt: t + days * 24 * 3600 * 1000,
  });
}

export async function clearCache(): Promise<void> {
  await (await db()).clear('cache');
}

export async function pruneCache(): Promise<number> {
  const d = await db();
  const tx = d.transaction('cache', 'readwrite');
  let n = 0;
  let cursor = await tx.store.index('expiresAt').openCursor(IDBKeyRange.upperBound(Date.now()));
  while (cursor) {
    await cursor.delete();
    n++;
    cursor = await cursor.continue();
  }
  await tx.done;
  return n;
}

// AI briefs ------------------------------------------------------------------------

export async function getBrief(contactId: string): Promise<Brief | undefined> {
  return (await db()).get('briefs', contactId);
}

export async function putBrief(b: Brief): Promise<void> {
  await (await db()).put('briefs', b);
}

// Whole database ----------------------------------------------------------------------

export async function dumpAll(): Promise<Record<StoreName, unknown[]>> {
  const d = await db();
  const out = {} as Record<StoreName, unknown[]>;
  for (const s of STORES) out[s] = await d.getAll(s);
  return out;
}

export async function restoreAll(data: Partial<Record<StoreName, unknown[]>>, mode: 'merge' | 'replace'): Promise<void> {
  const d = await db();
  // Read before the write transaction: awaiting anything else inside it would commit it early.
  const existingNotes = mode === 'merge' ? await d.getAll('notes') : [];
  const noteKey = (n: Note) => `${n.contactId}|${n.createdAt}|${n.text}`;
  const seen = new Set(existingNotes.map(noteKey));
  const tx = d.transaction([...STORES], 'readwrite');
  for (const s of STORES) {
    const store = tx.objectStore(s);
    if (mode === 'replace') await store.clear();
    for (const row of data[s] ?? []) {
      if (s === 'notes' && mode === 'merge') {
        // Note ids are local auto-numbers: another browser's note 3 is not this one's.
        const { id: _id, ...note } = row as Note;
        if (seen.has(noteKey(note))) continue;
        seen.add(noteKey(note));
        await store.add(note as never);
      } else {
        await store.put(row as never);
      }
    }
  }
  await tx.done;
}

export async function deleteEverything(): Promise<void> {
  const d = await db();
  const tx = d.transaction([...STORES], 'readwrite');
  for (const s of STORES) await tx.objectStore(s).clear();
  await tx.done;
}
