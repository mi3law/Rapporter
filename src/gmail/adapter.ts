/**
 * Everything Rapporter knows about Gmail's page lives in this file, so a Gmail
 * redesign means fixing one adapter. It leans on attributes that have been
 * stable for years (email="…", data-hovercard-id, data-message-id,
 * data-legacy-thread-id, role="dialog", name="to") and uses Gmail's class
 * names only as fallbacks.
 *
 * It reads the open thread and any open draft, never the inbox list.
 */
import { accountFromTitle, isAutomated, normalizeEmail } from '../shared/email';
import type { GmailContext, Participant, SignatureData } from '../shared/types';
import { parseSignature } from './signature';
import { elementToText } from './text';

export const SEL = {
  /** One element per message in an open thread. */
  message: '[data-message-id], div.adn',
  /** Thread subject. */
  subject: 'h2[data-thread-perm-id], h2[data-legacy-thread-id], h2.hP',
  /** Anything Gmail tags with a person's address. */
  person: '[email], [data-hovercard-id]',
  /** The sender line of a message. */
  sender: 'h3 [email], h3 [data-hovercard-id], .gD[email]',
  /** Message body (excluded when collecting header addresses). */
  body: '.a3s, .ii.gt, [data-message-body]',
  /** Quoted history inside a body. */
  quoted: '.gmail_quote, blockquote, .gmail_extra, .adL, .im',
  signatureBlock: '.gmail_signature, [data-smartmail="gmail_signature"]',
  /** Compose windows: pop-up dialogs and inline replies. */
  compose: 'div[role="dialog"]:has([name="to"], [name="subjectbox"], textarea[name="to"]), div.M9, div.ip.adB',
  /** Recipient fields inside a compose window. */
  recipientField: '[name="to"], [name="cc"], [name="bcc"]',
} as const;

export function isVisible(el: Element): boolean {
  const anyEl = el as Element & { checkVisibility?: () => boolean };
  if (typeof anyEl.checkVisibility === 'function' && (el as HTMLElement).getClientRects?.().length) {
    return anyEl.checkVisibility();
  }
  for (let cur: Element | null = el; cur; cur = cur.parentElement) {
    const h = cur as HTMLElement;
    if (h.hidden || h.getAttribute?.('aria-hidden') === 'true') return false;
    if (h.style && h.style.display === 'none') return false;
  }
  return true;
}

export function emailOf(el: Element): string | null {
  return normalizeEmail(el.getAttribute('email') ?? el.getAttribute('data-hovercard-id'));
}

export function nameOf(el: Element): string | undefined {
  const n = el.getAttribute('name') ?? el.getAttribute('data-name') ?? el.textContent ?? '';
  const clean = n.replace(/\s+/g, ' ').trim();
  if (!clean || clean.includes('@') || clean.length > 80) return undefined;
  return clean;
}

function insideBody(el: Element): boolean {
  return !!el.closest(SEL.body);
}

export interface ThreadMessage {
  el: Element;
  from: string | null;
  fromName?: string;
  recipients: Array<{ email: string; name?: string; role: 'to' | 'cc' | 'bcc' }>;
  body: Element | null;
}

function dedupeMessages(nodes: Element[]): Element[] {
  // `[data-message-id]` and `div.adn` can both match one message: keep the outermost.
  return nodes.filter((n) => !nodes.some((o) => o !== n && o.contains(n)));
}

export function readThreadMessages(doc: Document): ThreadMessage[] {
  const all = Array.from(doc.querySelectorAll(SEL.message)).filter(isVisible);
  const messages = dedupeMessages(all);
  return messages.map((el) => {
    const senderEl = el.querySelector(SEL.sender) ?? Array.from(el.querySelectorAll(SEL.person)).find((p) => !insideBody(p)) ?? null;
    const from = senderEl ? emailOf(senderEl) : null;
    const recipients: ThreadMessage['recipients'] = [];
    for (const p of Array.from(el.querySelectorAll(SEL.person))) {
      if (p === senderEl || insideBody(p) || p.closest('h3')) continue;
      const email = emailOf(p);
      if (!email || email === from || recipients.some((r) => r.email === email)) continue;
      const label = (p.closest('[data-recipient-role]')?.getAttribute('data-recipient-role') ?? '').toLowerCase();
      const role = label === 'cc' ? 'cc' : label === 'bcc' ? 'bcc' : 'to';
      recipients.push({ email, name: nameOf(p), role });
    }
    return {
      el,
      from,
      fromName: senderEl ? nameOf(senderEl) : undefined,
      recipients,
      body: el.querySelector(SEL.body),
    };
  });
}

export interface DraftRecipient {
  email: string;
  name?: string;
  role: 'to' | 'cc' | 'bcc';
}

function roleFromField(el: Element): 'to' | 'cc' | 'bcc' {
  const field = el.closest(SEL.recipientField);
  const name = (field?.getAttribute('name') ?? '').toLowerCase();
  if (name === 'cc') return 'cc';
  if (name === 'bcc') return 'bcc';
  const label = (el.closest('[aria-label]')?.getAttribute('aria-label') ?? '').toLowerCase();
  if (/^cc\b/.test(label)) return 'cc';
  if (/^bcc\b/.test(label)) return 'bcc';
  return 'to';
}

export function findComposeRoots(doc: Document): Element[] {
  let roots: Element[] = [];
  try {
    roots = Array.from(doc.querySelectorAll(SEL.compose));
  } catch {
    // :has() unsupported: fall back to any dialog with a recipient field.
    roots = Array.from(doc.querySelectorAll('div[role="dialog"], div.M9, div.ip.adB')).filter((d) =>
      d.querySelector('[name="to"], textarea[name="to"], [name="subjectbox"]'),
    );
  }
  roots = roots.filter((r) => !roots.some((o) => o !== r && o.contains(r)));
  return roots.filter(isVisible);
}

/** The compose window you're typing in, or else the most recently opened one. */
export function activeComposeRoot(doc: Document): Element | null {
  const roots = findComposeRoots(doc);
  if (!roots.length) return null;
  const active = doc.activeElement;
  const focused = active ? roots.find((r) => r.contains(active)) : undefined;
  return focused ?? roots[roots.length - 1];
}

export function readDraftRecipients(root: Element): DraftRecipient[] {
  const out: DraftRecipient[] = [];
  const add = (email: string | null, name: string | undefined, role: DraftRecipient['role']) => {
    if (!email || out.some((r) => r.email === email)) return;
    out.push({ email, name, role });
  };
  // Recipient chips.
  for (const chip of Array.from(root.querySelectorAll(SEL.person))) {
    if (insideBody(chip)) continue;
    // Skip the "From" selector and signature/quoted addresses.
    if (chip.closest('[name="from"], .gmail_quote, .gmail_signature')) continue;
    add(emailOf(chip), nameOf(chip), roleFromField(chip));
  }
  // Plain inputs (older compose, and addresses typed but not yet turned into chips).
  for (const input of Array.from(root.querySelectorAll('input[name="to"], input[name="cc"], input[name="bcc"], textarea[name="to"], textarea[name="cc"], textarea[name="bcc"]'))) {
    const role = (input.getAttribute('name') ?? 'to') as DraftRecipient['role'];
    const value = (input as HTMLInputElement).value ?? '';
    for (const part of value.split(/[,;]/)) {
      const m = part.match(/^\s*"?([^"<]*)"?\s*<([^>]+)>\s*$/);
      add(normalizeEmail(m ? m[2] : part), m ? m[1].trim() || undefined : undefined, role);
    }
  }
  return out;
}

export interface ReadOptions {
  myAddresses: Set<string>;
  automatedPatterns: string[];
}

function upsert(map: Map<string, Participant>, email: string, name: string | undefined, role: Participant['roles'][number], patterns: string[]) {
  const existing = map.get(email);
  if (existing) {
    if (!existing.roles.includes(role)) existing.roles.push(role);
    if (!existing.name && name) existing.name = name;
    return;
  }
  map.set(email, { email, name, roles: [role], automated: isAutomated(email, patterns) });
}

const sigCache = new WeakMap<Element, { key: string; sig: SignatureData | null }>();

export function readSignatureFor(msg: ThreadMessage): SignatureData | null {
  if (!msg.body || !msg.from) return null;
  // Message bodies rarely change once rendered: don't re-parse on every page mutation.
  const key = `${msg.from}|${msg.fromName ?? ''}|${msg.body.textContent?.length ?? 0}`;
  const hit = sigCache.get(msg.body);
  if (hit && hit.key === key) return hit.sig;
  const sig = parseSignatureFor(msg);
  sigCache.set(msg.body, { key, sig });
  return sig;
}

function parseSignatureFor(msg: ThreadMessage): SignatureData | null {
  if (!msg.body || !msg.from) return null;
  const block = msg.body.querySelector(SEL.signatureBlock);
  if (block && !block.closest(SEL.quoted)) {
    const parsed = parseSignature(elementToText(block), { name: msg.fromName, email: msg.from, isSignatureBlock: true });
    if (parsed) return parsed;
  }
  const text = elementToText(msg.body, { exclude: SEL.quoted });
  return parseSignature(text, { name: msg.fromName, email: msg.from });
}

/** Build the context the side panel needs from the Gmail page as it stands. */
export function readGmail(doc: Document, opts: ReadOptions): GmailContext {
  const account = accountFromTitle(doc.title);
  const me = new Set(opts.myAddresses);
  if (account) me.add(account);
  const patterns = opts.automatedPatterns;

  const messages = readThreadMessages(doc);
  const compose = activeComposeRoot(doc);
  const draft = compose ? readDraftRecipients(compose) : [];

  const people = new Map<string, Participant>();
  const signatures: Record<string, SignatureData> = {};

  for (const d of draft) if (!me.has(d.email)) upsert(people, d.email, d.name, 'draft', patterns);
  for (const m of messages) {
    if (m.from && !me.has(m.from)) upsert(people, m.from, m.fromName, 'from', patterns);
    for (const r of m.recipients) if (!me.has(r.email)) upsert(people, r.email, r.name, r.role, patterns);
  }

  // Signatures: from each sender's most recent message that has one.
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (!m.from || me.has(m.from) || signatures[m.from]) continue;
    const sig = readSignatureFor(m);
    if (sig) signatures[m.from] = sig;
  }

  const subjectEl = doc.querySelector(SEL.subject);
  const threadId =
    subjectEl?.getAttribute('data-legacy-thread-id') ?? subjectEl?.getAttribute('data-thread-perm-id') ?? undefined;

  let mode: GmailContext['mode'] = 'none';
  let primary: string | null = null;

  const draftTo = draft.filter((d) => !me.has(d.email));
  if (compose) {
    mode = 'compose';
    primary = (draftTo.find((d) => d.role === 'to' && !isAutomated(d.email, patterns)) ?? draftTo.find((d) => !isAutomated(d.email, patterns)))?.email ?? null;
  }
  if (messages.length) {
    if (!compose) mode = 'thread';
    if (!primary) {
      for (let i = messages.length - 1; i >= 0 && !primary; i--) {
        const from = messages[i].from;
        if (from && !me.has(from) && !isAutomated(from, patterns)) primary = from;
      }
      if (!primary) {
        // Only you have written: show who your latest message went to.
        for (let i = messages.length - 1; i >= 0 && !primary; i--) {
          const r = messages[i].recipients.find((x) => !me.has(x.email) && !isAutomated(x.email, patterns));
          if (r) primary = r.email;
        }
      }
    }
  }

  const participants = Array.from(people.values());
  // Order: draft recipients, then thread people by most recent activity.
  return {
    kind: 'gmail',
    account,
    mode,
    threadId,
    subject: subjectEl?.textContent?.trim() || undefined,
    participants,
    primary,
    focused: null,
    signatures,
    updatedAt: Date.now(),
  };
}

/** The address under the pointer, if it's a person in the open thread or draft. */
export function personAt(target: EventTarget | null, doc: Document): string | null {
  if (!target || !(target as Element).closest) return null;
  const el = (target as Element).closest(SEL.person);
  if (!el) return null;
  const inThread = el.closest(SEL.message);
  const inCompose = findComposeRoots(doc).some((r) => r.contains(el));
  if (!inThread && !inCompose) return null;
  return emailOf(el);
}
