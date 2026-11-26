/**
 * Google sign-in through chrome.identity.launchWebAuthFlow, which (unlike
 * getAuthToken) works for any Google account, not just the one signed in to
 * Chrome. Uses your own "Web application" login client in Testing mode.
 *
 * Tokens live in chrome.storage.session (memory only, gone when Chrome quits)
 * and are renewed silently with prompt=none while Google allows it.
 */

export const GMAIL_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
const TOKEN_PREFIX = 'gmailToken|';

export class NeedsReconnect extends Error {
  constructor(public account: string, reason?: string) {
    super(reason ?? `Reconnect ${account} to refresh email history`);
  }
}

interface Token {
  accessToken: string;
  expiresAt: number;
  account: string;
}

export function redirectUri(): string {
  return chrome.identity.getRedirectURL();
}

export function buildAuthUrl(clientId: string, account: string, interactive: boolean, state: string, redirect = redirectUri()): string {
  const u = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  u.searchParams.set('client_id', clientId.trim());
  u.searchParams.set('response_type', 'token');
  u.searchParams.set('redirect_uri', redirect);
  u.searchParams.set('scope', GMAIL_SCOPE);
  u.searchParams.set('login_hint', account);
  u.searchParams.set('include_granted_scopes', 'true');
  u.searchParams.set('state', state);
  if (!interactive) u.searchParams.set('prompt', 'none');
  return u.toString();
}

export function parseRedirect(redirectedTo: string, expectedState: string): { accessToken: string; expiresIn: number } {
  const hash = new URL(redirectedTo).hash.replace(/^#/, '');
  const p = new URLSearchParams(hash);
  const error = p.get('error');
  if (error) throw new Error(`Google sign-in: ${error}`);
  if (p.get('state') !== expectedState) throw new Error('Google sign-in: state mismatch');
  const accessToken = p.get('access_token');
  if (!accessToken) throw new Error('Google sign-in returned no token');
  return { accessToken, expiresIn: Number(p.get('expires_in') ?? '3600') };
}

// One storage key per account, so two accounts renewing at once can't overwrite each other.
async function readToken(account: string): Promise<Token | undefined> {
  const key = TOKEN_PREFIX + account;
  return (await chrome.storage.session.get(key))[key] as Token | undefined;
}

async function writeToken(t: Token | null, account: string) {
  const key = TOKEN_PREFIX + account;
  if (t) await chrome.storage.session.set({ [key]: t });
  else await chrome.storage.session.remove(key);
}

export async function forgetToken(account: string) {
  await writeToken(null, account);
}

async function profileEmail(accessToken: string): Promise<string> {
  const res = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/profile', {
    headers: { Authorization: `Bearer ${accessToken}` },
    credentials: 'omit',
  });
  if (!res.ok) throw new Error(`Gmail API answered ${res.status}`);
  const body = (await res.json()) as { emailAddress: string };
  return body.emailAddress.toLowerCase();
}

/** Sign in (or silently renew) for one account. Interactive opens Google's window. */
export async function authorize(clientId: string, account: string, interactive: boolean): Promise<Token> {
  if (!clientId.trim()) throw new Error('Add your Google login client ID in Rapporter settings first');
  const state = crypto.randomUUID();
  let redirected: string | undefined;
  try {
    redirected = await chrome.identity.launchWebAuthFlow({
      url: buildAuthUrl(clientId, account, interactive, state),
      interactive,
    });
  } catch (err) {
    if (!interactive) throw new NeedsReconnect(account);
    throw err;
  }
  if (!redirected) throw interactive ? new Error('Google sign-in was closed') : new NeedsReconnect(account);
  let parsed: { accessToken: string; expiresIn: number };
  try {
    parsed = parseRedirect(redirected, state);
  } catch (err) {
    if (!interactive) throw new NeedsReconnect(account);
    throw err;
  }
  const actual = await profileEmail(parsed.accessToken);
  if (actual !== account.toLowerCase()) {
    throw new Error(`Google signed in ${actual}, not ${account}. Pick ${account} in Google's window.`);
  }
  const token: Token = { accessToken: parsed.accessToken, expiresAt: Date.now() + parsed.expiresIn * 1000, account };
  await writeToken(token, account);
  return token;
}

const renewing = new Map<string, Promise<Token>>();

export async function getAccessToken(clientId: string, account: string): Promise<string> {
  const t = await readToken(account);
  if (t && t.expiresAt - 60_000 > Date.now()) return t.accessToken;
  let p = renewing.get(account);
  if (!p) {
    p = authorize(clientId, account, false).finally(() => renewing.delete(account));
    renewing.set(account, p);
  }
  return (await p).accessToken;
}
