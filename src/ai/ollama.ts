/**
 * Talks only to Ollama on your own machine. Cloud models (which run on
 * ollama.com, not locally) are hidden from the picker.
 */
import type { CardView } from '../shared/types';
import type { EmailForBrief } from '../gmailapi/history';

export interface OllamaModel {
  name: string;
  model?: string;
  remote_host?: string;
  remote_model?: string;
  size?: number;
  details?: { family?: string; parameter_size?: string };
}

export function isCloudModel(m: OllamaModel): boolean {
  return !!m.remote_host || !!m.remote_model || /(^|[:-])cloud\b/i.test(m.name) || (m.size === 0 && /cloud/i.test(m.name));
}

export interface ModelList {
  ok: boolean;
  models: string[];
  hiddenCloud: number;
  error?: string;
  fix?: string;
}

export function originsFix(extensionId: string): string {
  return `Ollama is refusing requests from the extension. Allow it by setting OLLAMA_ORIGINS=chrome-extension://${extensionId} and restarting Ollama. On a Mac: launchctl setenv OLLAMA_ORIGINS "chrome-extension://${extensionId}", then quit and reopen Ollama.`;
}

export async function listModels(baseUrl: string, extensionId: string, fetchFn: typeof fetch = (...a) => fetch(...a)): Promise<ModelList> {
  const base = baseUrl.replace(/\/+$/, '');
  let res: Response;
  try {
    res = await fetchFn(`${base}/api/tags`, { credentials: 'omit' });
  } catch {
    return {
      ok: false,
      models: [],
      hiddenCloud: 0,
      error: `Couldn't reach Ollama at ${base}. Is it installed and running?`,
      fix: 'Install Ollama from ollama.com, start it, and pull a model (for example: ollama pull llama3.2).',
    };
  }
  if (res.status === 403) {
    return { ok: false, models: [], hiddenCloud: 0, error: 'Ollama refused the request (403).', fix: originsFix(extensionId) };
  }
  if (!res.ok) return { ok: false, models: [], hiddenCloud: 0, error: `Ollama answered ${res.status}` };
  // Ollama checks the extension's origin on POSTs (which the brief needs) even
  // when a GET goes through, so probe with a harmless POST as well.
  try {
    const probe = await fetchFn(`${base}/api/show`, {
      method: 'POST',
      credentials: 'omit',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'rapporter-connection-test' }),
    });
    if (probe.status === 403) {
      return { ok: false, models: [], hiddenCloud: 0, error: 'Ollama refused the request (403).', fix: originsFix(extensionId) };
    }
  } catch {
    /* the GET worked; let the brief report any later failure */
  }
  const body = (await res.json()) as { models?: OllamaModel[] };
  const all = body.models ?? [];
  const local = all.filter((m) => !isCloudModel(m));
  return {
    ok: true,
    models: local.map((m) => m.name).sort(),
    hiddenCloud: all.length - local.length,
    error: local.length ? undefined : 'Ollama is running but has no local models. Pull one, e.g. ollama pull llama3.2',
  };
}

export function buildPrompt(card: CardView, emails: EmailForBrief[]): string {
  const h = card.header;
  const facts = [
    `Email: ${card.email}`,
    h.name && `Name: ${h.name.value}`,
    h.title && `Title: ${h.title.value}`,
    h.company && `Company: ${h.company.value}`,
    h.location && `Location: ${h.location.value}`,
    h.bio && `Bio: ${h.bio.value}`,
    card.company?.description && `Company description: ${card.company.description}`,
    card.history.total && `Email history: ${card.history.total.threads} threads, ${card.history.total.messages} messages`,
    card.notes.length && `My notes: ${card.notes.map((n) => n.text).join(' | ')}`,
  ].filter(Boolean);
  const mail = emails
    .map((e, i) => `--- Email ${i + 1} (${e.date.slice(0, 10)}) from ${e.from}\nSubject: ${e.subject}\n${e.body}`)
    .join('\n\n');
  return [
    'You are helping me remember who someone is before I reply to them.',
    'Write 3 to 5 short bullet points, each starting with "- ", covering: who they are, what we have discussed, and anything still open between us (questions, promises, next steps).',
    'Use only the facts and emails below. If something is unknown, leave it out. No preamble, no closing line.',
    '',
    'FACTS',
    ...facts,
    '',
    emails.length ? `OUR ${emails.length} MOST RECENT EMAILS (oldest first)` : 'NO EMAILS AVAILABLE',
    mail,
  ].join('\n');
}

/** Keep just the bullets the model wrote (3–5). */
export function tidyBullets(text: string): string {
  const cleaned = text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const bullets = cleaned
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => /^([-*•]|\d+[.)])\s+/.test(l))
    .map((l) => `- ${l.replace(/^([-*•]|\d+[.)])\s+/, '').replace(/\*\*/g, '')}`);
  if (bullets.length) return bullets.slice(0, 5).join('\n');
  return cleaned;
}

export async function writeBrief(
  baseUrl: string,
  model: string,
  prompt: string,
  extensionId: string,
  fetchFn: typeof fetch = (...a) => fetch(...a),
): Promise<string> {
  const base = baseUrl.replace(/\/+$/, '');
  let res: Response;
  try {
    res = await fetchFn(`${base}/api/chat`, {
      method: 'POST',
      credentials: 'omit',
      headers: { 'Content-Type': 'application/json' },
      // Streamed, so the response starts at once even when the model is slow.
      body: JSON.stringify({
        model,
        stream: true,
        messages: [{ role: 'user', content: prompt }],
        options: { temperature: 0.2 },
      }),
    });
  } catch {
    throw new Error(`Couldn't reach Ollama at ${base}`);
  }
  if (res.status === 403) throw new Error(originsFix(extensionId));
  if (!res.ok) throw new Error(`Ollama answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
  // Newline-delimited JSON chunks (or one JSON object if streaming is off).
  let content = '';
  for (const line of (await res.text()).split('\n')) {
    if (!line.trim()) continue;
    try {
      const chunk = JSON.parse(line) as { message?: { content?: string }; error?: string };
      if (chunk.error) throw new Error(`Ollama: ${chunk.error}`);
      content += chunk.message?.content ?? '';
    } catch (err) {
      if ((err as Error).message.startsWith('Ollama:')) throw err;
    }
  }
  return tidyBullets(content);
}
