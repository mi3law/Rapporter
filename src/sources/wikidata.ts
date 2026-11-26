import type { LookupResult, Source } from './types';

const API = 'https://www.wikidata.org/w/api.php';
const UA = { 'Api-User-Agent': 'Rapporter/0.1 (personal browser extension)' };

/** The ways a company's site tends to be written in Wikidata's "official website" (P856). */
export function siteVariants(domain: string): string[] {
  const bare = domain.replace(/^www\./, '');
  const hosts = [bare, `www.${bare}`];
  const out: string[] = [];
  for (const scheme of ['https', 'http']) for (const h of hosts) out.push(`${scheme}://${h}/`, `${scheme}://${h}`);
  return out;
}

export function searchQuery(domain: string): string {
  return 'haswbstatement:' + siteVariants(domain).map((v) => `P856=${v}`).join('|');
}

interface Entity {
  id: string;
  labels?: Record<string, { value: string }>;
  descriptions?: Record<string, { value: string }>;
  claims?: Record<string, Array<{ mainsnak: { datavalue?: { value: unknown } } }>>;
  sitelinks?: Record<string, { url?: string; title: string }>;
}

export function parseEntity(e: Entity, domain: string): LookupResult {
  const logoFile = e.claims?.P154?.[0]?.mainsnak.datavalue?.value as string | undefined;
  const site = e.claims?.P856?.[0]?.mainsnak.datavalue?.value as string | undefined;
  const enwiki = e.sitelinks?.enwiki;
  return {
    company: {
      domain,
      name: e.labels?.en?.value,
      description: e.descriptions?.en?.value,
      logo: logoFile ? `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(logoFile)}?width=96` : undefined,
      website: site,
      wikipedia: enwiki ? enwiki.url ?? `https://en.wikipedia.org/wiki/${encodeURIComponent(enwiki.title.replace(/ /g, '_'))}` : undefined,
    },
  };
}

export const wikidata: Source = {
  id: 'wikidata',
  setting: 'wikidata',
  cacheKey: ({ domain, isFreeMail }) => (isFreeMail ? null : domain),
  async lookup({ domain, isFreeMail }, http) {
    if (isFreeMail) return null;
    // Try the full domain first, then its registrable part (mail.acme.com -> acme.com).
    const parts = domain.split('.');
    const candidates = [domain];
    if (parts.length > 2) candidates.push(parts.slice(-2).join('.'));
    for (const d of candidates) {
      const search = await http<{ query?: { search?: Array<{ title: string }> } }>(
        `${API}?action=query&list=search&format=json&origin=*&srlimit=3&srsearch=${encodeURIComponent(searchQuery(d))}`,
        { headers: UA },
      );
      const id = search.query?.search?.[0]?.title;
      if (!id) continue;
      const got = await http<{ entities: Record<string, Entity> }>(
        `${API}?action=wbgetentities&format=json&origin=*&ids=${id}&props=labels|descriptions|claims|sitelinks/urls&languages=en&sitefilter=enwiki`,
        { headers: UA },
      );
      const entity = got.entities[id];
      if (entity) return parseEntity(entity, domain);
    }
    return null;
  },
};
