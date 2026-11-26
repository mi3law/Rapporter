import { describe, expect, it } from 'vitest';
import { classifyUrl, cutQuoted, parseSignature, splitTitleCompany } from '../src/gmail/signature';

describe('signature parsing', () => {
  it('reads title, company, phone and links after a sign-off', () => {
    const text = [
      'Hi Sam,',
      '',
      'Thanks for the notes, see you Tuesday.',
      '',
      'Best,',
      'Jane Doe',
      'VP of Engineering | Acme Corp',
      'M: +1 (415) 555-0134',
      'linkedin.com/in/janedoe <https://www.linkedin.com/in/janedoe>',
      'https://twitter.com/janedoe',
      'www.janedoe.dev',
    ].join('\n');
    const sig = parseSignature(text, { name: 'Jane Doe', email: 'jane@acme.com' })!;
    expect(sig.title).toBe('VP of Engineering');
    expect(sig.company).toBe('Acme Corp');
    expect(sig.phones).toEqual(['+1 (415) 555-0134']);
    expect(sig.links.linkedin).toBe('https://www.linkedin.com/in/janedoe/');
    expect(sig.links.x).toBe('https://x.com/janedoe');
    expect(sig.links.website).toBe('https://www.janedoe.dev/');
  });

  it('handles "Title at Company" and the -- delimiter', () => {
    const text = 'See attached.\n\n-- \nBob Smith\nHead of Sales at Globex\n+44 20 7946 0958';
    const sig = parseSignature(text, { name: 'Bob Smith', email: 'bob@globex.com' })!;
    expect(sig.title).toBe('Head of Sales');
    expect(sig.company).toBe('Globex');
    expect(sig.phones[0]).toBe('+44 20 7946 0958');
  });

  it('takes a company line under the title', () => {
    const text = 'Cheers,\nPriya Raman\nSenior Product Designer\nInitech\n';
    const sig = parseSignature(text, { name: 'Priya Raman', email: 'priya@initech.com' })!;
    expect(sig.title).toBe('Senior Product Designer');
    expect(sig.company).toBe('Initech');
  });

  it('ignores quoted history', () => {
    const text = 'Sounds good.\n\nOn Tue, 3 Nov 2026 at 10:02, Someone <s@x.com> wrote:\n> Best,\n> Someone\n> CEO, Other Co\n> +1 212 555 0100';
    expect(parseSignature(text, { name: 'Jane Doe', email: 'jane@acme.com' })).toBeNull();
  });

  it("doesn't invent a title from body text", () => {
    const text = 'Can the engineering manager review this?\nThanks';
    const sig = parseSignature(text, { name: 'Jane Doe', email: 'jane@acme.com' });
    expect(sig?.title).toBeUndefined();
  });

  it('drops "Sent from my iPhone"', () => {
    const sig = parseSignature('Ok!\n\nSent from my iPhone', { name: 'Jane', email: 'jane@acme.com' });
    expect(sig).toBeNull();
  });

  it('reads Gmail signature blocks directly', () => {
    const sig = parseSignature('Jane Doe\nFounder, Tiny Labs\ngithub.com/janed <https://github.com/janed>', {
      name: 'Jane Doe',
      email: 'jane@tinylabs.io',
      isSignatureBlock: true,
    })!;
    expect(sig.title).toBe('Founder');
    expect(sig.company).toBe('Tiny Labs');
    expect(sig.links.github).toBe('https://github.com/janed');
  });

  it('classifies profile URLs and rejects non-profile ones', () => {
    expect(classifyUrl('https://x.com/intent/tweet')).toBeNull();
    expect(classifyUrl('https://github.com/org/repo')).toBeNull();
    expect(classifyUrl('https://bsky.app/profile/jane.bsky.social')).toEqual({ key: 'bluesky', url: 'https://bsky.app/profile/jane.bsky.social' });
    expect(classifyUrl('https://calendly.com/jane')).toBeNull();
    expect(classifyUrl('https://www.linkedin.com/company/acme')).toBeNull();
  });

  it('splits title and company in common forms', () => {
    expect(splitTitleCompany('CTO @ Hooli')).toEqual({ title: 'CTO', company: 'Hooli' });
    expect(splitTitleCompany('Acme Inc. | Staff Engineer')).toEqual({ title: 'Staff Engineer', company: 'Acme Inc.' });
    expect(splitTitleCompany('San Francisco, CA')).toEqual({});
  });

  it('survives malformed escapes in LinkedIn URLs', () => {
    expect(classifyUrl('https://www.linkedin.com/in/jane%E0%A4%A')).toEqual({ key: 'linkedin', url: 'https://www.linkedin.com/in/jane%E0%A4%A/' });
  });

  it('cuts at Outlook-style forwarded headers', () => {
    expect(cutQuoted('Hi\n-----Original Message-----\nFrom: x')).toEqual(['Hi']);
  });
});
