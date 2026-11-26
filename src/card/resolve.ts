import type { CardField, Contact, FieldKey, LinkKey, SourceId, Sourced } from '../shared/types';

/**
 * When sources disagree, the header uses the first available in this order:
 * your manual edit, LinkedIn capture, signature, GitHub, Gravatar (then the rest).
 */
export const FIELD_PRIORITY: SourceId[] = ['manual', 'linkedin', 'signature', 'github', 'gravatar', 'bluesky', 'gmail', 'website', 'wikidata', 'x'];

const rank = (s: SourceId) => {
  const i = FIELD_PRIORITY.indexOf(s);
  return i < 0 ? FIELD_PRIORITY.length : i;
};

export function rankSourced(values: Partial<Record<SourceId, Sourced>> | undefined): Sourced[] {
  if (!values) return [];
  return Object.values(values)
    .filter((v): v is Sourced => !!v && typeof v.value === 'string' && v.value.trim() !== '')
    .sort((a, b) => rank(a.source) - rank(b.source));
}

export function resolveField(c: Contact, key: FieldKey): CardField | undefined {
  const ranked = rankSourced(c.fields[key]);
  // A manual edit to an empty string means "hide this field".
  const manual = c.fields[key]?.manual;
  if (manual && manual.value.trim() === '') return undefined;
  const best = ranked[0];
  if (!best) return undefined;
  return { value: best.value, source: best.source, at: best.at, alternatives: ranked };
}

export function resolveLink(c: Contact, key: LinkKey): { url: string; source: SourceId } | undefined {
  const manual = c.links[key]?.manual;
  if (manual && manual.value.trim() === '') return undefined;
  const best = rankSourced(c.links[key])[0];
  return best ? { url: best.value, source: best.source } : undefined;
}

/** Record a value a source offered. Empty values remove that source's entry. */
export function setField(c: Contact, key: FieldKey, source: SourceId, value: string | undefined | null, at = new Date().toISOString()) {
  const v = value?.replace(/\s+/g, ' ').trim();
  c.fields[key] ??= {};
  if (!v && source !== 'manual') delete c.fields[key]![source];
  else c.fields[key]![source] = { value: v ?? '', source, at };
}

export function setLink(c: Contact, key: LinkKey, source: SourceId, url: string | undefined | null, at = new Date().toISOString()) {
  c.links[key] ??= {};
  const v = url?.trim();
  if (!v && source !== 'manual') delete c.links[key]![source];
  else c.links[key]![source] = { value: v ?? '', source, at };
}

/** Clear a manual edit, so sources show again. */
export function clearManual(c: Contact, kind: 'field' | 'link', key: string) {
  if (kind === 'field') delete c.fields[key as FieldKey]?.manual;
  else delete c.links[key as LinkKey]?.manual;
}
