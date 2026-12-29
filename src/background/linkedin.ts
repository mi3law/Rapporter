import { resolveField, resolveLink, setField, setLink } from '../card/resolve';
import { canonicalProfileUrl, peopleSearchUrl } from '../linkedin/parser';
import { FEATURE_ORIGINS } from '../shared/origins';
import { loadSettings } from '../shared/settings';
import type { LinkedInCapture, LinkedInContext, LinkedInFields } from '../shared/types';
import * as store from '../store/db';
import { getFindTabs, getTabContext, setFindTab, setTabContext } from './tabs';

export const LINKEDIN_SCRIPT_ID = 'rapporter-linkedin';
const PHOTO_REFRESH_MS = 7 * 24 * 3600 * 1000;

let syncChain: Promise<boolean> = Promise.resolve(false);

/**
 * Register the LinkedIn reader only while capture is on and Chrome has granted
 * access. Calls are queued, since permission and settings events can arrive together.
 */
export function syncLinkedInScript(): Promise<boolean> {
  syncChain = syncChain.catch(() => false).then(syncOnce);
  return syncChain;
}

async function syncOnce(): Promise<boolean> {
  const settings = await loadSettings();
  const granted = await chrome.permissions.contains({ origins: [...FEATURE_ORIGINS.linkedin] });
  const want = settings.linkedinCapture && granted;
  const existing = await chrome.scripting.getRegisteredContentScripts({ ids: [LINKEDIN_SCRIPT_ID] });
  try {
    if (want && !existing.length) {
      await chrome.scripting.registerContentScripts([
        {
          id: LINKEDIN_SCRIPT_ID,
          matches: ['https://www.linkedin.com/*'],
          js: ['content-scripts/linkedin.js'],
          runAt: 'document_idle',
          persistAcrossSessions: true,
        },
      ]);
    } else if (!want && existing.length) {
      await chrome.scripting.unregisterContentScripts({ ids: [LINKEDIN_SCRIPT_ID] });
    }
  } catch (err) {
    // Already (un)registered by another path: that's the state we wanted.
    if (!/duplicate|nonexistent|not exist/i.test(String((err as Error).message))) throw err;
  }
  return want;
}

/** Open the contact's LinkedIn profile if a source linked one, else LinkedIn's people search. */
export async function find(email: string, openerTabId?: number): Promise<string> {
  const contact = (await store.findContactByEmail(email)) ?? store.emptyContact(email);
  const known = resolveLink(contact, 'linkedin')?.url;
  const name = resolveField(contact, 'name')?.value;
  const company = resolveField(contact, 'company')?.value;
  const url = known ?? peopleSearchUrl(name, company, email);
  const tab = await chrome.tabs.create({ url, openerTabId, active: true });
  if (tab.id != null) await setFindTab(tab.id, email);
  return url;
}

function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** The one request capture makes: a copy of the photo, because LinkedIn's photo links expire. */
export async function downloadPhoto(url: string): Promise<string | undefined> {
  try {
    const res = await fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer' });
    if (!res.ok) return undefined;
    const type = res.headers.get('content-type') ?? 'image/jpeg';
    if (!type.startsWith('image/')) return undefined;
    const buf = await res.arrayBuffer();
    if (buf.byteLength > 2_000_000) return undefined;
    return `data:${type};base64,${toBase64(buf)}`;
  } catch {
    return undefined;
  }
}

/** Save a capture and put its fields on the contact. */
export async function saveCapture(
  email: string,
  profileUrlRaw: string,
  fields: LinkedInFields,
  opts: { reusePhoto?: string; corrected?: LinkedInCapture['corrected'] } = {},
): Promise<LinkedInCapture> {
  const profileUrl = canonicalProfileUrl(profileUrlRaw);
  if (!profileUrl) throw new Error('Not a LinkedIn profile URL');
  const contact = await store.getOrCreateContact(email);

  // A profile belongs to one contact: unlink it from anyone else.
  const previous = await store.getCapture(profileUrl);
  if (previous && previous.contactId !== contact.id) {
    await store.updateContact(previous.contactId, (c) => {
      if (c.linkedinProfileUrl === profileUrl) delete c.linkedinProfileUrl;
      for (const k of ['name', 'title', 'company', 'location', 'photo'] as const) delete c.fields[k]?.linkedin;
      delete c.links.linkedin?.linkedin;
    });
  }
  const downloaded = opts.reusePhoto ?? (fields.photoUrl ? await downloadPhoto(fields.photoUrl) : undefined);
  // Never lose a saved photo because this visit's download failed or showed none.
  const photo = downloaded ?? (previous?.contactId === contact.id ? previous.photo : undefined);
  const capturedAt = new Date().toISOString();
  const capture: LinkedInCapture = { profileUrl, contactId: contact.id, fields, corrected: opts.corrected, photo, capturedAt };
  await store.deleteCapturesForContact(contact.id);
  await store.putCapture(capture);
  await store.updateContact(contact.id, (c) => {
    c.linkedinProfileUrl = profileUrl;
    setField(c, 'name', 'linkedin', fields.name, capturedAt);
    setField(c, 'title', 'linkedin', fields.title ?? fields.headline, capturedAt);
    setField(c, 'company', 'linkedin', fields.company, capturedAt);
    setField(c, 'location', 'linkedin', fields.location, capturedAt);
    setField(c, 'photo', 'linkedin', photo, capturedAt);
    setLink(c, 'linkedin', 'linkedin', profileUrl, capturedAt);
  });
  return capture;
}

export async function deleteCapture(email: string): Promise<void> {
  const contact = await store.findContactByEmail(email);
  if (!contact) return;
  await store.deleteCapturesForContact(contact.id);
  await store.updateContact(contact.id, (c) => {
    delete c.linkedinProfileUrl;
    for (const k of ['name', 'title', 'company', 'location', 'photo'] as const) delete c.fields[k]?.linkedin;
    delete c.links.linkedin?.linkedin;
  });
}

/**
 * A LinkedIn tab reported the page it's on. Work out what the panel should
 * offer: link it to the contact Find was opened for, show it's already linked
 * (refreshing the saved copy if that setting is on), or offer Save to a contact.
 */
export async function onLinkedInPage(tabId: number, profileUrlRaw: string | null, fields: LinkedInFields | null): Promise<LinkedInContext> {
  const settings = await loadSettings();
  const profileUrl = profileUrlRaw ? canonicalProfileUrl(profileUrlRaw) : null;
  const finds = await getFindTabs();
  const prev = await getTabContext(tabId);
  const ctx: LinkedInContext = {
    kind: 'linkedin',
    profileUrl,
    fields: profileUrl ? fields : null,
    findFor: finds[tabId] ?? null,
    linkedTo: null,
    autoUpdated: false,
    updatedAt: Date.now(),
  };
  if (profileUrl) {
    const existing = await store.getCapture(profileUrl);
    if (existing) {
      ctx.linkedTo = existing.contactId;
      const wasUpdated = prev?.kind === 'linkedin' && prev.profileUrl === profileUrl && !!prev.autoUpdated;
      if (settings.linkedinAutoUpdate && fields?.name) {
        // Fields the page didn't show, and ones you corrected, keep their saved value.
        const merged = mergeFields(existing.fields, fields, existing.corrected);
        if (JSON.stringify(withoutPhotoUrl(merged)) !== JSON.stringify(withoutPhotoUrl(existing.fields))) {
          const photoFresh = existing.photo && Date.now() - Date.parse(existing.capturedAt) < PHOTO_REFRESH_MS;
          await saveCapture(existing.contactId, profileUrl, merged, {
            reusePhoto: photoFresh ? existing.photo : undefined,
            corrected: existing.corrected,
          });
          ctx.autoUpdated = true;
        } else {
          ctx.autoUpdated = wasUpdated;
        }
      }
    }
  }
  await setTabContext(tabId, ctx);
  return ctx;
}

function mergeFields(saved: LinkedInFields, seen: LinkedInFields, corrected: LinkedInCapture['corrected'] = []): LinkedInFields {
  const out: LinkedInFields = { ...saved };
  for (const [k, v] of Object.entries(seen) as Array<[keyof LinkedInFields, string | undefined]>) {
    if (v?.trim() && !corrected.includes(k)) out[k] = v;
  }
  return out;
}

const EDITABLE = ['name', 'headline', 'title', 'company', 'location'] as const;

/** The fields you changed (or cleared) in the panel, compared with what the page showed. */
function correctedFields(shown: LinkedInFields, saved: LinkedInFields): Array<keyof LinkedInFields> {
  return EDITABLE.filter((k) => (shown[k] ?? '').trim() !== (saved[k] ?? '').trim());
}

function withoutPhotoUrl(f: LinkedInFields): LinkedInFields {
  const { photoUrl: _drop, ...rest } = f;
  return rest;
}

export async function linkFromTab(tabId: number, email: string, profileUrl: string, fields: LinkedInFields): Promise<string> {
  const page = await getTabContext(tabId);
  const shown = page?.kind === 'linkedin' && page.profileUrl === canonicalProfileUrl(profileUrl) ? page.fields : null;
  const capture = await saveCapture(email, profileUrl, fields, { corrected: shown ? correctedFields(shown, fields) : [] });
  await setFindTab(tabId, null);
  const ctx = await getTabContext(tabId);
  if (ctx?.kind === 'linkedin') await setTabContext(tabId, { ...ctx, findFor: null, linkedTo: capture.contactId, updatedAt: Date.now() });
  return capture.contactId;
}
