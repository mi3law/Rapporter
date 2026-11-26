import { cutQuoted } from '../gmail/signature';
import type { AccountHistory, HistoryMessageRef } from '../shared/types';
import { forgetToken, getAccessToken, NeedsReconnect } from './auth';

const API = 'https://gmail.googleapis.com/gmail/v1/users/me';
export const COUNT_CAP = 1000;
const OLDEST_SEARCH_CAP = 3000;

export function historyQuery(email: string): string {
  return `from:${email} OR to:${email} OR cc:${email}`;
}

export function searchUrl(email: string, account?: string): string {
  const base = account ? `https://mail.google.com/mail/u/?authuser=${encodeURIComponent(account)}` : 'https://mail.google.com/mail/u/0/';
  return `${base}#search/${encodeURIComponent(historyQuery(email))}`;
}

export type TokenFn = (account: string) => Promise<string>;

export class GmailApi {
  constructor(
    private account: string,
    private token: TokenFn,
    private fetchFn: typeof fetch = (...a) => fetch(...a),
  ) {}

  async get<T>(path: string, params: Record<string, string | string[] | number | undefined> = {}): Promise<T> {
    const u = new URL(`${API}${path}`);
    for (const [k, v] of Object.entries(params)) {
      if (v === undefined) continue;
      if (Array.isArray(v)) v.forEach((x) => u.searchParams.append(k, x));
      else u.searchParams.set(k, String(v));
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      const token = await this.token(this.account);
      const res = await this.fetchFn(u.toString(), { headers: { Authorization: `Bearer ${token}` }, credentials: 'omit' });
      if (res.status === 401 && attempt === 0) {
        await forgetToken(this.account);
        continue;
      }
      if (res.status === 401) throw new NeedsReconnect(this.account);
      if (!res.ok) throw new Error(`Gmail API answered ${res.status}`);
      return (await res.json()) as T;
    }
    throw new NeedsReconnect(this.account);
  }

  /** Page through ids (newest first) until `cap`. */
  async listIds(kind: 'messages' | 'threads', q: string, cap: number): Promise<{ ids: string[]; more: boolean }> {
    const ids: string[] = [];
    let pageToken: string | undefined;
    do {
      const page = await this.get<{ messages?: { id: string }[]; threads?: { id: string }[]; nextPageToken?: string }>(`/${kind}`, {
        q,
        maxResults: Math.min(500, cap - ids.length),
        pageToken,
        fields: `${kind}/id,nextPageToken`,
      });
      for (const m of page[kind] ?? []) ids.push(m.id);
      pageToken = page.nextPageToken;
    } while (pageToken && ids.length < cap);
    return { ids, more: !!pageToken };
  }

  async firstId(q: string): Promise<string | undefined> {
    const page = await this.get<{ messages?: { id: string }[] }>('/messages', { q, maxResults: 1, fields: 'messages/id' });
    return page.messages?.[0]?.id;
  }

  async meta(id: string): Promise<HistoryMessageRef> {
    const m = await this.get<{ id: string; internalDate: string; payload?: { headers?: { name: string; value: string }[] } }>(
      `/messages/${id}`,
      { format: 'metadata', metadataHeaders: ['Subject'], fields: 'id,internalDate,payload/headers' },
    );
    const subject = m.payload?.headers?.find((h) => h.name.toLowerCase() === 'subject')?.value ?? '(no subject)';
    return { id: m.id, date: new Date(Number(m.internalDate)).toISOString(), subject };
  }
}

export async function fetchAccountHistory(contactId: string, email: string, api: GmailApi, account: string): Promise<AccountHistory> {
  const q = historyQuery(email);
  const [msgs, threads, fromThemId, fromYouId] = await Promise.all([
    api.listIds('messages', q, OLDEST_SEARCH_CAP),
    api.listIds('threads', q, COUNT_CAP + 1),
    api.firstId(`from:${email}`),
    api.firstId(`from:me (to:${email} OR cc:${email} OR bcc:${email})`),
  ]);
  const latestId = msgs.ids[0];
  const firstId = msgs.ids[msgs.ids.length - 1];
  const wanted = Array.from(new Set([latestId, firstId, fromThemId, fromYouId].filter(Boolean) as string[]));
  const metas = new Map<string, HistoryMessageRef>();
  await Promise.all(wanted.map(async (id) => metas.set(id, await api.meta(id))));
  return {
    key: `${contactId}|${account}`,
    contactId,
    account,
    messages: Math.min(msgs.ids.length, COUNT_CAP),
    messagesCapped: msgs.ids.length > COUNT_CAP || msgs.more,
    threads: Math.min(threads.ids.length, COUNT_CAP),
    threadsCapped: threads.ids.length > COUNT_CAP || threads.more,
    latest: latestId ? metas.get(latestId) : undefined,
    first: firstId ? metas.get(firstId) : undefined,
    firstApprox: msgs.more,
    lastFromThem: fromThemId ? metas.get(fromThemId) : undefined,
    lastFromYou: fromYouId ? metas.get(fromYouId) : undefined,
    fetchedAt: new Date().toISOString(),
  };
}

export function totals(hist: AccountHistory[]): { threads: number; messages: number; capped: boolean } | undefined {
  if (!hist.length) return undefined;
  return {
    threads: hist.reduce((n, h) => n + h.threads, 0),
    messages: hist.reduce((n, h) => n + h.messages, 0),
    capped: hist.some((h) => h.threadsCapped || h.messagesCapped),
  };
}

// Bodies for the AI brief (never stored) ---------------------------------------------

interface Part {
  mimeType?: string;
  body?: { data?: string };
  parts?: Part[];
  headers?: { name: string; value: string }[];
}

export function decodeBase64Url(data: string): string {
  const b64 = data.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '==='.slice((b64.length + 3) % 4));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

function findPart(p: Part, mime: string): Part | undefined {
  if (p.mimeType === mime && p.body?.data) return p;
  for (const c of p.parts ?? []) {
    const f = findPart(c, mime);
    if (f) return f;
  }
  return undefined;
}

export function htmlToText(html: string): string {
  return html
    .replace(/<(style|script)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

export function bodyText(payload: Part, maxChars = 2000): string {
  const plain = findPart(payload, 'text/plain');
  const html = plain ? undefined : findPart(payload, 'text/html');
  const raw = plain?.body?.data ? decodeBase64Url(plain.body.data) : html?.body?.data ? htmlToText(decodeBase64Url(html.body.data)) : '';
  const text = cutQuoted(raw.replace(/\r/g, '')).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return text.length > maxChars ? `${text.slice(0, maxChars)}…` : text;
}

export interface EmailForBrief {
  date: string;
  from: string;
  subject: string;
  body: string;
}

export async function recentEmails(api: GmailApi, email: string, n: number): Promise<EmailForBrief[]> {
  if (n <= 0) return [];
  const page = await api.get<{ messages?: { id: string }[] }>('/messages', { q: historyQuery(email), maxResults: Math.min(n, 50) });
  const ids = (page.messages ?? []).map((m) => m.id);
  const out = await Promise.all(
    ids.map(async (id) => {
      const m = await api.get<{ internalDate: string; payload: Part }>(`/messages/${id}`, { format: 'full' });
      const h = (name: string) => m.payload.headers?.find((x) => x.name.toLowerCase() === name)?.value ?? '';
      return { date: new Date(Number(m.internalDate)).toISOString(), from: h('from'), subject: h('subject'), body: bodyText(m.payload) };
    }),
  );
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

export function apiFor(account: string, clientId: string): GmailApi {
  return new GmailApi(account, (a) => getAccessToken(clientId, a));
}
