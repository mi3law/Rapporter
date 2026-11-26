import { describe, expect, it, vi } from 'vitest';
import { buildPrompt, isCloudModel, listModels, tidyBullets, writeBrief } from '../src/ai/ollama';
import { canonicalProfileUrl, parseProfile, peopleSearchUrl, splitHeadline } from '../src/linkedin/parser';
import type { CardView } from '../src/shared/types';

describe('Ollama', () => {
  it('hides cloud models', () => {
    expect(isCloudModel({ name: 'gpt-oss:120b-cloud' })).toBe(true);
    expect(isCloudModel({ name: 'deepseek-v3.1:671b-cloud', remote_host: 'https://ollama.com:443' })).toBe(true);
    expect(isCloudModel({ name: 'kimi-k2:cloud' })).toBe(true);
    expect(isCloudModel({ name: 'llama3.2:latest', size: 2019393189 })).toBe(false);
  });

  it('lists local models only', async () => {
    const f = vi.fn(async (url: string) =>
      url.endsWith('/api/show')
        ? new Response('{"error":"model not found"}', { status: 404 })
        : new Response(JSON.stringify({ models: [{ name: 'llama3.2:latest' }, { name: 'gpt-oss:20b-cloud', remote_host: 'x' }, { name: 'qwen3:8b' }] })),
    );
    const r = await listModels('http://localhost:11434/', 'extid', f as unknown as typeof fetch);
    expect(r).toEqual({ ok: true, models: ['llama3.2:latest', 'qwen3:8b'], hiddenCloud: 1, error: undefined });
  });

  it('explains OLLAMA_ORIGINS when Ollama refuses the extension', async () => {
    const f = vi.fn(async () => new Response('', { status: 403 }));
    const r = await listModels('http://localhost:11434', 'gkloajilaammopeaabmkoldbbokaboej', f as unknown as typeof fetch);
    expect(r.ok).toBe(false);
    expect(r.fix).toContain('OLLAMA_ORIGINS=chrome-extension://gkloajilaammopeaabmkoldbbokaboej');
  });

  it('catches an Ollama that allows GETs but refuses the extension’s POSTs', async () => {
    const f = vi.fn(async (url: string) => (url.endsWith('/api/show') ? new Response('', { status: 403 }) : new Response(JSON.stringify({ models: [{ name: 'llama3.2' }] }))));
    const r = await listModels('http://localhost:11434', 'id', f as unknown as typeof fetch);
    expect(r.ok).toBe(false);
    expect(r.fix).toContain('OLLAMA_ORIGINS');
  });

  it('says when Ollama is not running', async () => {
    const f = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    const r = await listModels('http://localhost:11434', 'x', f as unknown as typeof fetch);
    expect(r.error).toMatch(/installed and running/);
  });

  it('keeps 3–5 bullets and drops reasoning', () => {
    expect(tidyBullets('<think>hmm</think>Sure! Here:\n* **Who:** VP Eng at Acme\n2. Discussed Q3\n- Open: pricing\n- a\n- b\n- c')).toBe(
      '- Who: VP Eng at Acme\n- Discussed Q3\n- Open: pricing\n- a\n- b',
    );
  });

  it('builds a prompt from card facts and emails, and posts to /api/chat', async () => {
    const card = {
      email: 'jane@acme.com',
      header: { name: { value: 'Jane Doe' }, title: { value: 'VP Engineering' } },
      notes: [{ text: 'Met at RailsConf' }],
      history: { total: { threads: 3, messages: 9 } },
    } as unknown as CardView;
    const prompt = buildPrompt(card, [{ date: '2026-11-20T00:00:00Z', from: 'Jane <jane@acme.com>', subject: 'Q3', body: 'Can you send pricing?' }]);
    expect(prompt).toContain('Name: Jane Doe');
    expect(prompt).toContain('My notes: Met at RailsConf');
    expect(prompt).toContain('Can you send pricing?');
    const f = vi.fn(async (_url: string, init: RequestInit) => {
      expect(JSON.parse(init.body as string).model).toBe('llama3.2');
      // Streamed NDJSON, as Ollama sends it.
      return new Response(
        [
          { message: { content: '- Jane runs engineering' } },
          { message: { content: ' at Acme\n- Asked for pricing' } },
          { done: true },
        ]
          .map((c) => JSON.stringify(c))
          .join('\n'),
      );
    });
    expect(await writeBrief('http://localhost:11434', 'llama3.2', prompt, 'x', f as unknown as typeof fetch)).toBe('- Jane runs engineering at Acme\n- Asked for pricing');
  });
});

describe('LinkedIn parser', () => {
  it('canonicalizes profile URLs', () => {
    expect(canonicalProfileUrl('https://www.linkedin.com/in/JaneDoe/details/experience/?x=1')).toBe('https://www.linkedin.com/in/janedoe/');
    expect(canonicalProfileUrl('https://linkedin.com/in/jane-doe-123')).toBe('https://www.linkedin.com/in/jane-doe-123/');
    expect(canonicalProfileUrl('https://www.linkedin.com/feed/')).toBeNull();
    expect(canonicalProfileUrl('https://evil.com/in/jane')).toBeNull();
  });

  it('splits headlines', () => {
    expect(splitHeadline('VP Engineering at Acme | Building rockets')).toEqual({ title: 'VP Engineering', company: 'Acme' });
    expect(splitHeadline('Designer · Writer')).toEqual({ title: 'Designer' });
  });

  it("pre-fills LinkedIn's people search with name and company", () => {
    expect(peopleSearchUrl('Jane Doe', 'Acme')).toBe('https://www.linkedin.com/search/results/people/?keywords=Jane%20Doe%20Acme');
    expect(peopleSearchUrl(undefined, undefined, 'jane.doe@acme.com')).toBe('https://www.linkedin.com/search/results/people/?keywords=jane.doe');
  });

  it('reads the top card and current role from a profile page', () => {
    document.body.innerHTML = `
      <main>
        <section class="artdeco-card">
          <img class="pv-top-card-profile-picture__image--show" src="https://media.licdn.com/dms/image/abc/profile-displayphoto-shrink_200_200/0/1?e=1&t=x">
          <h1 class="text-heading-xlarge">Jane Doe</h1>
          <div class="text-body-medium break-words">VP Engineering at Acme | Building rockets</div>
          <span class="text-body-small inline t-black--light break-words">Oakland, California, United States</span>
        </section>
        <section><div id="experience"></div>
          <ul><li class="artdeco-list__item">
            <span aria-hidden="true">Head of Platform</span><span class="visually-hidden">Head of Platform</span>
            <span aria-hidden="true">Acme Rockets · Full-time</span>
          </li></ul>
        </section>
      </main>`;
    const f = parseProfile(document, 'https://www.linkedin.com/in/janedoe/');
    expect(f).toEqual({
      name: 'Jane Doe',
      headline: 'VP Engineering at Acme | Building rockets',
      title: 'Head of Platform',
      company: 'Acme Rockets',
      location: 'Oakland, California, United States',
      photoUrl: 'https://media.licdn.com/dms/image/abc/profile-displayphoto-shrink_200_200/0/1?e=1&t=x',
    });
  });

  it('returns nothing on pages that are not profiles', () => {
    document.body.innerHTML = '<main><h1>Feed</h1></main>';
    expect(parseProfile(document, 'https://www.linkedin.com/feed/')).toBeNull();
  });
});
