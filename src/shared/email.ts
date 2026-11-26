/** Email address helpers shared by the Gmail adapter, the card and the sources. */

const EMAIL_RE = /^[^\s@<>()[\]",;:]+@[^\s@<>()[\]",;:]+\.[^\s@<>()[\]",;:]+$/;

export function normalizeEmail(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let s = raw.trim();
  const angle = s.match(/<([^>]+)>/);
  if (angle) s = angle[1];
  s = s.replace(/^mailto:/i, '').trim().toLowerCase();
  return EMAIL_RE.test(s) ? s : null;
}

export function domainOf(email: string): string {
  return email.slice(email.lastIndexOf('@') + 1).toLowerCase();
}

export function localPart(email: string): string {
  return email.slice(0, email.lastIndexOf('@')).toLowerCase();
}

/** Consumer mailbox domains: no company to look up. */
export const FREE_MAIL_DOMAINS = new Set([
  'gmail.com',
  'googlemail.com',
  'outlook.com',
  'hotmail.com',
  'hotmail.co.uk',
  'live.com',
  'msn.com',
  'yahoo.com',
  'yahoo.co.uk',
  'ymail.com',
  'icloud.com',
  'me.com',
  'mac.com',
  'aol.com',
  'proton.me',
  'protonmail.com',
  'pm.me',
  'gmx.com',
  'gmx.de',
  'gmx.net',
  'web.de',
  'mail.com',
  'zoho.com',
  'yandex.com',
  'yandex.ru',
  'mail.ru',
  'qq.com',
  '163.com',
  '126.com',
  'fastmail.com',
  'hey.com',
  'tutanota.com',
  'tuta.io',
  'comcast.net',
  'verizon.net',
  'att.net',
  'sbcglobal.net',
  'btinternet.com',
  'orange.fr',
  'free.fr',
  'laposte.net',
  'libero.it',
  't-online.de',
  'rocketmail.com',
]);

export function isFreeMail(email: string): boolean {
  return FREE_MAIL_DOMAINS.has(domainOf(email));
}

/** Default patterns for automated senders. Each is matched against the whole address. */
export const DEFAULT_AUTOMATED_PATTERNS = [
  'noreply@*',
  'no-reply@*',
  'no_reply@*',
  'donotreply@*',
  'do-not-reply@*',
  'do_not_reply@*',
  'notifications@*',
  'notification@*',
  'notify@*',
  'mailer-daemon@*',
  'postmaster@*',
  'bounce*@*',
  'alerts@*',
  'alert@*',
  'newsletter@*',
  'news@*',
  'updates@*',
  'digest@*',
  'calendar-notification@google.com',
  '*@notifications.*',
  '*@*.noreply.github.com',
  'reply+*@*',
];

function globToRegExp(glob: string): RegExp {
  const escaped = glob
    .trim()
    .toLowerCase()
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`);
}

export function isAutomated(email: string, patterns: string[] = DEFAULT_AUTOMATED_PATTERNS): boolean {
  const e = email.toLowerCase();
  return patterns.some((p) => p.trim() && globToRegExp(p).test(e));
}

/** Gmail's page title looks like "Inbox (3) - jane@example.com - Gmail". */
export function accountFromTitle(title: string): string | null {
  const matches = title.match(/[^\s@<>()"]+@[^\s@<>()"]+\.[a-z]{2,}/gi);
  if (!matches) return null;
  return normalizeEmail(matches[matches.length - 1]);
}

/** A display name from an address, for when nothing better is known. */
export function nameFromEmail(email: string): string {
  const lp = localPart(email).replace(/\+.*$/, '');
  return lp
    .split(/[._-]+/)
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(' ');
}

export async function sha256Hex(text: string): Promise<string> {
  const data = new TextEncoder().encode(text);
  const hash = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(hash))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}
