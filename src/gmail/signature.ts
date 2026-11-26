import type { LinkKey, SignatureData } from '../shared/types';

/**
 * Read phone numbers, a job title and links from the end of an email.
 * Works on plain text (see gmail/text.ts); deliberately conservative: a title
 * is only taken from the line(s) right under the sender's name or a sign-off.
 */

const SIGN_OFF_RE =
  /^(?:best(?: regards| wishes)?|kind(?:est)? regards|warm(?:est)? regards|regards|many thanks|thanks(?: so much| again| a lot)?|thank you(?: so much)?|cheers|sincerely(?: yours)?|yours(?: truly| sincerely)?|all the best|talk soon|take care|respectfully|br|thx|ty|with thanks|warmly|best,? \w+)[\s,.!—–-]*$/i;

const QUOTE_START_RE = [
  /^on .{4,200}wrote:?$/i,
  /^-{2,}\s*original message\s*-{2,}$/i,
  /^-{2,}\s*forwarded message\s*-{2,}$/i,
  /^from:\s.+$/i,
  /^>/, // quoted text
  /^le .{4,200}a écrit\s?:?$/i,
  /^am .{4,200}schrieb .+:?$/i,
];

const SENT_FROM_RE = /^(sent from my|get outlook for|sent via|sent with)\b/i;

const PHONE_RE =
  /(?:(?:tel|phone|mobile|mob|cell|direct|office|work|m|t|p|o|d|c)\.?\s*[:.]?\s*)?(\+?\d[\d\s().\-–]{7,}\d)(?:\s*(?:x|ext\.?)\s*\d{1,5})?/gi;

const URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>()"']+/gi;

const TITLE_WORDS =
  /\b(ceo|cto|cfo|coo|cmo|cpo|cio|ciso|vp|svp|evp|founder|co-?founder|owner|president|chair(?:man|woman|person)?|director|manager|head|lead|principal|partner|engineer|developer|designer|architect|scientist|researcher|analyst|consultant|advisor|adviser|officer|associate|coordinator|specialist|administrator|assistant|executive|professor|lecturer|teacher|student|recruiter|counsel|attorney|lawyer|editor|writer|producer|strategist|marketer|marketing|sales|product|operations|account|investor|intern|fellow|board|secretary|treasurer|founding|staff|senior|junior|chief|general|managing|vice)\b/i;

const ADDRESS_HINT =
  /\b(street|st\.|avenue|ave\.?|road|rd\.|suite|ste\.?|floor|blvd|boulevard|drive|dr\.|lane|ln\.|p\.?o\.? box|\d{5}(?:-\d{4})?)\b/i;

function isQuoteStart(line: string): boolean {
  return QUOTE_START_RE.some((re) => re.test(line));
}

export function cutQuoted(text: string): string[] {
  const lines = text.split('\n').map((l) => l.trim());
  const out: string[] = [];
  for (const line of lines) {
    if (isQuoteStart(line)) break;
    out.push(line);
  }
  while (out.length && !out[out.length - 1]) out.pop();
  return out;
}

export function classifyUrl(raw: string): { key: LinkKey; url: string } | null {
  let url = raw.replace(/[.,;:!?)\]]+$/, '');
  if (/^www\./i.test(url)) url = `https://${url}`;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const host = u.hostname.replace(/^www\./, '').toLowerCase();
  const path = u.pathname.replace(/\/+$/, '');
  if (host.endsWith('linkedin.com')) {
    const m = path.match(/^\/(in|pub)\/([^/]+)/i);
    if (!m) return null;
    let slug = m[2];
    try {
      slug = decodeURIComponent(slug);
    } catch {
      /* keep it encoded */
    }
    return { key: 'linkedin', url: `https://www.linkedin.com/in/${slug}/` };
  }
  if (host === 'github.com') {
    const m = path.match(/^\/([A-Za-z0-9-]+)$/);
    return m ? { key: 'github', url: `https://github.com/${m[1]}` } : null;
  }
  if (host === 'x.com' || host === 'twitter.com' || host === 'mobile.twitter.com') {
    const m = path.match(/^\/([A-Za-z0-9_]{1,15})$/);
    if (!m || ['home', 'share', 'intent', 'i', 'search', 'hashtag'].includes(m[1].toLowerCase())) return null;
    return { key: 'x', url: `https://x.com/${m[1]}` };
  }
  if (host === 'bsky.app') {
    const m = path.match(/^\/profile\/([^/]+)$/);
    return m ? { key: 'bluesky', url: `https://bsky.app/profile/${m[1]}` } : null;
  }
  // Things that are never someone's own website.
  if (
    /(^|\.)(google\.com|goo\.gl|calendly\.com|zoom\.us|facebook\.com|instagram\.com|youtube\.com|youtu\.be|apple\.com|microsoft\.com|outlook\.com|aka\.ms|mailchimp\.com|hubspot\.com|bit\.ly|t\.co|lnkd\.in)$/.test(
      host,
    )
  )
    return null;
  return { key: 'website', url: `${u.protocol}//${u.hostname}${path || '/'}` };
}

/** X username from a profile URL. */
export function xUsernameFromUrl(url: string): string | null {
  const m = url.match(/^https?:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\/([A-Za-z0-9_]{1,15})\/?$/i);
  return m ? m[1] : null;
}

function nameTokens(name?: string): string[] {
  if (!name) return [];
  return name
    .toLowerCase()
    .replace(/[^\p{L}\s'-]/gu, ' ')
    .split(/\s+/)
    .filter((t) => t.length > 1);
}

function looksLikeNameLine(line: string, tokens: string[]): boolean {
  if (!tokens.length || line.length > 60) return false;
  const lower = line.toLowerCase();
  const words = lower.replace(/[^\p{L}\s'-]/gu, ' ').split(/\s+/).filter(Boolean);
  if (words.length > 6) return false;
  return tokens.some((t) => words.includes(t));
}

function isContactLine(line: string): boolean {
  if (!line) return true;
  if (/@/.test(line)) return true;
  if (URL_RE.test(line)) {
    URL_RE.lastIndex = 0;
    return true;
  }
  URL_RE.lastIndex = 0;
  const digits = line.replace(/\D/g, '');
  if (digits.length >= 7 && digits.length / line.length > 0.35) return true;
  return false;
}

export function splitTitleCompany(line: string): { title?: string; company?: string } {
  const clean = line.replace(/\s+/g, ' ').trim().replace(/^[|•·\-–—]\s*/, '');
  const at = clean.match(/^(.{2,80}?)\s+(?:at|@)\s+(.{2,80})$/i);
  if (at && TITLE_WORDS.test(at[1])) return { title: at[1].trim(), company: at[2].trim() };
  const parts = clean.split(/\s+[|•·]\s+|\s+[–—-]\s+|,\s+/);
  if (parts.length >= 2) {
    const [a, ...rest] = parts;
    const b = rest.join(', ');
    if (TITLE_WORDS.test(a) && !TITLE_WORDS.test(b)) return { title: a.trim(), company: b.trim() };
    if (TITLE_WORDS.test(b) && !TITLE_WORDS.test(a)) return { title: b.trim(), company: a.trim() };
    if (TITLE_WORDS.test(a)) return { title: clean };
  }
  if (TITLE_WORDS.test(clean)) return { title: clean };
  return {};
}

function companyFromDomain(domain?: string): string | null {
  if (!domain) return null;
  const base = domain.split('.').slice(-2)[0];
  return base && base.length > 2 ? base.toLowerCase() : null;
}

export interface SignatureHints {
  name?: string;
  email?: string;
  /** True when the text came from Gmail's own signature block. */
  isSignatureBlock?: boolean;
}

export function parseSignature(text: string, hints: SignatureHints = {}): SignatureData | null {
  const lines = cutQuoted(text).filter((l) => !SENT_FROM_RE.test(l));
  if (!lines.length) return null;
  const tokens = nameTokens(hints.name);
  const domain = hints.email?.split('@')[1];
  const companyHint = companyFromDomain(domain);

  // Find where the signature starts.
  let start = -1;
  let nameIdx = -1;
  if (hints.isSignatureBlock) {
    start = 0;
  } else {
    const tailFrom = Math.max(0, lines.length - 14);
    for (let i = lines.length - 1; i >= tailFrom; i--) {
      const l = lines[i];
      if (l === '--' || l === '-- ' || l === '—' || l === '__') {
        start = i + 1;
        break;
      }
    }
    if (start < 0) {
      for (let i = lines.length - 1; i >= tailFrom; i--) {
        if (SIGN_OFF_RE.test(lines[i])) {
          start = i + 1;
          break;
        }
      }
    }
    if (start < 0) {
      for (let i = lines.length - 1; i >= tailFrom; i--) {
        if (looksLikeNameLine(lines[i], tokens) && !TITLE_WORDS.test(lines[i])) {
          start = i;
          break;
        }
      }
    }
  }

  const block = (start >= 0 ? lines.slice(start, start + 12) : lines.slice(-8)).filter(Boolean);
  if (!block.length) return null;

  const result: SignatureData = { phones: [], links: {}, lines: block };

  // Phones and links come from the block (or the tail when no block was found).
  for (const line of block) {
    if (/@/.test(line) && !/https?:/.test(line) && line.replace(/\S+@\S+/g, '').trim().length < 4) continue;
    PHONE_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = PHONE_RE.exec(line))) {
      const digits = m[1].replace(/\D/g, '');
      if (digits.length < 8 || digits.length > 15) continue;
      if (/^(19|20)\d{6}$/.test(digits)) continue; // a date like 20261125
      const phone = m[1].replace(/\s+/g, ' ').trim();
      if (!result.phones.includes(phone)) result.phones.push(phone);
    }
    URL_RE.lastIndex = 0;
    let u: RegExpExecArray | null;
    while ((u = URL_RE.exec(line))) {
      const c = classifyUrl(u[0]);
      if (c && !result.links[c.key]) result.links[c.key] = c.url;
    }
  }

  // Title (and maybe company) only when we know where the signature begins.
  if (start >= 0) {
    nameIdx = block.findIndex((l) => looksLikeNameLine(l, tokens));
    const candidates = block.slice(nameIdx >= 0 ? nameIdx + 1 : 0, (nameIdx >= 0 ? nameIdx + 1 : 0) + 3);
    for (let i = 0; i < candidates.length; i++) {
      const line = candidates[i];
      if (isContactLine(line) || ADDRESS_HINT.test(line) || line.length > 90) break;
      if (nameIdx < 0 && i === 0 && looksLikeNameLine(line, tokens)) continue;
      const tc = splitTitleCompany(line);
      if (tc.title) {
        result.title = tc.title;
        if (tc.company) result.company = tc.company;
        else {
          const next = candidates[i + 1];
          if (next && !isContactLine(next) && !ADDRESS_HINT.test(next) && next.length <= 60 && !TITLE_WORDS.test(next)) {
            if (!companyHint || next.toLowerCase().replace(/\s/g, '').includes(companyHint) || next.split(/\s+/).length <= 4) {
              result.company = next.replace(/^[|•·\-–—]\s*/, '');
            }
          }
        }
        break;
      }
      // A company line before the title ("Acme Corp" then "VP Sales") is rare; stop at anything unknown.
      if (companyHint && line.toLowerCase().replace(/\s/g, '').includes(companyHint) && !result.company) {
        result.company = line;
        continue;
      }
      break;
    }
  }

  const empty = !result.title && !result.company && !result.phones.length && !Object.keys(result.links).length;
  return empty ? null : result;
}
