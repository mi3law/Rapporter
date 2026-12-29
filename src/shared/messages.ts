import type { CardView, Contact, FieldKey, GmailContext, LinkedInFields, LinkKey, TabContext } from './types';

/** Content scripts -> service worker (chrome.runtime.sendMessage). Only the panel: messages get an answer, a boolean. */
export type ContentMessage =
  | { type: 'gmail:context'; context: GmailContext }
  | { type: 'gmail:hover'; email: string }
  | { type: 'linkedin:page'; profileUrl: string | null; fields: LinkedInFields | null }
  /** Should the panel open by default here? */
  | { type: 'panel:wanted' }
  | { type: 'panel:open' };

export interface ContactSummary {
  id: string;
  email: string;
  name?: string;
}

/** Side panel / settings page -> service worker requests, and what each returns. */
export interface Requests {
  watch: { req: { tabId: number }; res: TabContext | null };
  /** Show this person on the tab's card (from the switcher). */
  focus: { req: { tabId: number; email: string }; res: TabContext | null };
  card: { req: { email: string; tabId?: number; refresh?: boolean }; res: CardView };
  'note:add': { req: { email: string; text: string }; res: CardView };
  'note:update': { req: { email: string; id: number; text: string }; res: CardView };
  'note:delete': { req: { email: string; id: number }; res: CardView };
  'field:set': {
    req: { email: string; kind: 'field' | 'link'; key: FieldKey | LinkKey; value: string | null };
    res: CardView;
  };
  'brief:write': { req: { email: string }; res: CardView };
  'linkedin:find': { req: { email: string; tabId?: number }; res: { url: string; tabId?: number } };
  'linkedin:link': {
    req: { tabId: number; email: string; fields: LinkedInFields; profileUrl: string };
    res: { contactId: string };
  };
  'linkedin:dismiss': { req: { tabId: number }; res: true };
  'capture:delete': { req: { email: string }; res: CardView };
  'history:connect': { req: { account: string; interactive: boolean }; res: { account: string } };
  'history:disconnect': { req: { account: string }; res: true };
  'contacts:search': { req: { query: string }; res: ContactSummary[] };
  'contacts:get': { req: { email: string }; res: Contact | null };
  'ollama:models': { req: { baseUrl: string }; res: { ok: boolean; models: string[]; hiddenCloud: number; error?: string; fix?: string } };
  'data:export': { req: Record<string, never>; res: string };
  'data:import': { req: { json: string; mode: 'merge' | 'replace' }; res: { contacts: number } };
  'data:deleteAll': { req: Record<string, never>; res: true };
  'cache:clear': { req: Record<string, never>; res: true };
  'linkedin:sync': { req: Record<string, never>; res: { registered: boolean } };
}

export type RequestType = keyof Requests;

export interface RequestEnvelope<K extends RequestType = RequestType> {
  id: number;
  type: K;
  payload: Requests[K]['req'];
}

export interface ResponseEnvelope {
  id: number;
  ok: boolean;
  result?: unknown;
  error?: string;
}

/** Service worker -> side panel pushes. */
export type PushEvent =
  | { event: 'context'; tabId: number; context: TabContext | null }
  | { event: 'card'; email: string; card: CardView };

export const PANEL_PORT = 'rapporter-panel';
