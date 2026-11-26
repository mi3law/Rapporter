import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { personAt, readGmail } from '../src/gmail/adapter';
import { DEFAULT_AUTOMATED_PATTERNS } from '../src/shared/email';

function load(name: string) {
  const html = readFileSync(join(process.cwd(), 'tests/fixtures', name), 'utf8');
  document.documentElement.innerHTML = html.replace(/^<!doctype html>/i, '');
  document.title = html.match(/<title>(.*?)<\/title>/)?.[1] ?? '';
}

const opts = { myAddresses: new Set<string>(), automatedPatterns: DEFAULT_AUTOMATED_PATTERNS };

describe('Gmail adapter: reading a thread', () => {
  beforeEach(() => load('gmail-thread.html'));

  it('finds the account, subject and thread id', () => {
    const ctx = readGmail(document, opts);
    expect(ctx.account).toBe('sam@example.com');
    expect(ctx.mode).toBe('thread');
    expect(ctx.subject).toBe('Q3 launch plan');
    expect(ctx.threadId).toBe('18c1a2b3c4d5');
  });

  it('lists everyone except you, and never the inbox list or quoted text', () => {
    const ctx = readGmail(document, opts);
    const emails = ctx.participants.map((p) => p.email).sort();
    expect(emails).toEqual(['bob@globex.com', 'jane@acme.com', 'notifications@github.com']);
    expect(ctx.participants.find((p) => p.email === 'jane@acme.com')?.name).toBe('Jane Doe');
    expect(ctx.participants.find((p) => p.email === 'notifications@github.com')?.automated).toBe(true);
  });

  it('shows the latest non-automated sender who is not you', () => {
    const ctx = readGmail(document, opts);
    expect(ctx.primary).toBe('jane@acme.com');
  });

  it("reads the sender's signature from Gmail's signature block", () => {
    const ctx = readGmail(document, opts);
    const sig = ctx.signatures['jane@acme.com'];
    expect(sig.title).toBe('VP of Engineering');
    expect(sig.company).toBe('Acme Corp');
    expect(sig.phones).toEqual(['+1 (415) 555-0134']);
    expect(sig.links.linkedin).toBe('https://www.linkedin.com/in/janedoe/');
    expect(sig.links.x).toBe('https://x.com/janedoe');
  });

  it('skips hidden messages', () => {
    (document.querySelector('[data-message-id="#msg-f:1001"]') as HTMLElement).style.display = 'none';
    const ctx = readGmail(document, opts);
    expect(ctx.signatures['jane@acme.com']).toBeUndefined();
  });

  it('switches to whoever is hovered in the thread, and ignores hovers outside it', () => {
    const bob = document.querySelector('.g2[email="bob@globex.com"]')!;
    expect(personAt(bob, document)).toBe('bob@globex.com');
    const inbox = document.querySelector('.zF')!;
    expect(personAt(inbox, document)).toBeNull();
    expect(readGmail(document, opts).focused).toBeNull();
  });

  it('treats extra addresses as you', () => {
    const ctx = readGmail(document, { ...opts, myAddresses: new Set(['jane@acme.com']) });
    expect(ctx.participants.map((p) => p.email)).not.toContain('jane@acme.com');
    expect(ctx.primary).toBe('bob@globex.com');
  });
});

describe('Gmail adapter: writing an email', () => {
  beforeEach(() => load('gmail-compose.html'));

  it('shows the first person in To, ignoring the inbox list and the From field', () => {
    const ctx = readGmail(document, opts);
    expect(ctx.mode).toBe('compose');
    expect(ctx.primary).toBe('carol@initech.com');
    const people = ctx.participants.map((p) => [p.email, p.roles.join(',')]);
    expect(people).toEqual([
      ['carol@initech.com', 'draft'],
      ['dave@initech.com', 'draft'],
      ['erin@gmail.com', 'draft'],
    ]);
    expect(ctx.participants[0].name).toBe('Carol Nguyen');
  });

  it('picks up addresses typed but not yet turned into chips', () => {
    document.querySelectorAll('.afV').forEach((n) => n.remove());
    (document.querySelector('input[name="to"]') as HTMLInputElement).value = 'Zed Lee <zed@hooli.com>, yan@hooli.com';
    const ctx = readGmail(document, opts);
    expect(ctx.primary).toBe('zed@hooli.com');
    expect(ctx.participants.map((p) => p.email)).toEqual(['zed@hooli.com', 'yan@hooli.com']);
    expect(ctx.participants[0].name).toBe('Zed Lee');
  });

  it('updates as recipients are added', () => {
    document.querySelectorAll('.afV').forEach((n) => n.remove());
    let ctx = readGmail(document, opts);
    expect(ctx.primary).toBeNull();
    const chip = document.createElement('div');
    chip.setAttribute('data-hovercard-id', 'new@person.io');
    document.querySelector('[name="to"]')!.prepend(chip);
    ctx = readGmail(document, opts);
    expect(ctx.primary).toBe('new@person.io');
  });
});
