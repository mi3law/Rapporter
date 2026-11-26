/**
 * Every LinkedIn selector lives in this file. It reads a profile page you have
 * open; it never clicks, scrolls or loads anything. If LinkedIn changes its
 * page, you'll see what was (or wasn't) captured before anything is saved.
 */
import type { LinkedInFields } from '../shared/types';

export function canonicalProfileUrl(href: string): string | null {
  try {
    const u = new URL(href);
    if (!/(^|\.)linkedin\.com$/.test(u.hostname)) return null;
    const m = u.pathname.match(/^\/in\/([^/]+)/);
    if (!m) return null;
    return `https://www.linkedin.com/in/${decodeURIComponent(m[1]).toLowerCase()}/`;
  } catch {
    return null;
  }
}

const text = (el: Element | null | undefined) => el?.textContent?.replace(/\s+/g, ' ').trim() || undefined;

function first(root: ParentNode, selectors: string[]): Element | null {
  for (const s of selectors) {
    try {
      const el = root.querySelector(s);
      if (el && text(el)) return el;
    } catch {
      /* selector unsupported */
    }
  }
  return null;
}

export function splitHeadline(headline?: string): { title?: string; company?: string } {
  if (!headline) return {};
  const m = headline.match(/^(.{2,100}?)\s+(?:at|@)\s+([^|·•,]{2,80})/i);
  if (m) return { title: m[1].trim(), company: m[2].trim() };
  const parts = headline.split(/\s+[|·•]\s+/);
  return parts.length > 1 ? { title: parts[0].trim() } : { title: headline.trim() };
}

/** The top card: name, headline, location, photo. */
function topCard(doc: Document): Element {
  const h1 = doc.querySelector('main h1') ?? doc.querySelector('h1');
  return h1?.closest('section') ?? doc.querySelector('main') ?? doc.body;
}

function experience(doc: Document): { title?: string; company?: string } {
  const anchor = doc.querySelector('#experience');
  const section = anchor?.closest('section');
  if (!section) return {};
  const item = section.querySelector('li.artdeco-list__item, li[class*="profile-component-entity"], ul > li');
  if (!item) return {};
  // Visible text spans (LinkedIn duplicates text for screen readers in aria-hidden spans).
  const spans = Array.from(item.querySelectorAll('span[aria-hidden="true"]'))
    .map((s) => text(s))
    .filter((s): s is string => !!s);
  if (!spans.length) return {};
  const [a, b] = spans;
  // Grouped roles ("Acme · 5 yrs" then nested titles) vs single role ("Title", "Acme · Full-time").
  const nested = item.querySelector('ul li span[aria-hidden="true"]');
  if (nested && b && /\b(yrs?|mos?)\b/.test(b)) {
    return { company: a, title: text(nested) };
  }
  return { title: a, company: b?.split(' · ')[0] };
}

export function parseProfile(doc: Document, href: string): LinkedInFields | null {
  if (!canonicalProfileUrl(href)) return null;
  const card = topCard(doc);
  const name = text(first(card, ['h1']));
  if (!name) return null;
  const headline = text(
    first(card, ['.text-body-medium.break-words', '[data-generated-suggestion-target]', 'div.text-body-medium', '.pv-text-details__left-panel div:nth-of-type(2)']),
  );
  const location = text(
    first(card, [
      'span.text-body-small.inline.t-black--light.break-words',
      '.pv-text-details__left-panel span.text-body-small',
      'span.text-body-small.inline',
    ]),
  );
  const img = card.querySelector<HTMLImageElement>(
    'img.pv-top-card-profile-picture__image--show, img.pv-top-card-profile-picture__image, img.profile-photo-edit__preview, button img[src*="profile-displayphoto"], img[src*="profile-displayphoto"]',
  );
  const exp = experience(doc);
  const fromHeadline = splitHeadline(headline);
  return {
    name,
    headline,
    title: exp.title ?? fromHeadline.title,
    company: exp.company ?? fromHeadline.company,
    location,
    photoUrl: img?.src && /^https:/.test(img.src) && !/ghost|data:/.test(img.src) ? img.src : undefined,
  };
}

/** LinkedIn's own people search, pre-filled with name and company. */
export function peopleSearchUrl(name?: string, company?: string, email?: string): string {
  const q = [name, company].filter(Boolean).join(' ') || email?.split('@')[0] || '';
  return `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(q)}`;
}
