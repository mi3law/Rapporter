import { describe, expect, it } from 'vitest';
import { accountFromTitle, domainOf, isAutomated, isFreeMail, nameFromEmail, normalizeEmail, sha256Hex } from '../src/shared/email';

describe('email helpers', () => {
  it('normalizes addresses in their common shapes', () => {
    expect(normalizeEmail('  Jane@Acme.COM ')).toBe('jane@acme.com');
    expect(normalizeEmail('Jane Doe <jane@acme.com>')).toBe('jane@acme.com');
    expect(normalizeEmail('mailto:bob@x.io')).toBe('bob@x.io');
    expect(normalizeEmail('not an email')).toBeNull();
    expect(normalizeEmail('')).toBeNull();
  });

  it('knows free-mail domains', () => {
    expect(isFreeMail('a@gmail.com')).toBe(true);
    expect(isFreeMail('a@acme.com')).toBe(false);
    expect(domainOf('a@Sub.Acme.com')).toBe('sub.acme.com');
  });

  it('spots automated senders with the default patterns', () => {
    expect(isAutomated('noreply@github.com')).toBe(true);
    expect(isAutomated('no-reply@accounts.google.com')).toBe(true);
    expect(isAutomated('notifications@github.com')).toBe(true);
    expect(isAutomated('jane+noreply@acme.com')).toBe(false);
    expect(isAutomated('reply+ABC123@reply.github.com')).toBe(true);
    expect(isAutomated('jane@acme.com')).toBe(false);
    expect(isAutomated('jane@acme.com', ['jane@*'])).toBe(true);
  });

  it("reads the signed-in account from Gmail's title", () => {
    expect(accountFromTitle('Inbox (3) - sam@example.com - Gmail')).toBe('sam@example.com');
    expect(accountFromTitle('Re: hello from bob@x.com - sam@corp.io - Corp Mail')).toBe('sam@corp.io');
    expect(accountFromTitle('Gmail')).toBeNull();
  });

  it('makes a readable fallback name', () => {
    expect(nameFromEmail('jane.doe@acme.com')).toBe('Jane Doe');
    expect(nameFromEmail('bob_smith+news@x.io')).toBe('Bob Smith');
  });

  it('hashes with SHA-256 the way Gravatar expects', async () => {
    expect(await sha256Hex('test@example.com')).toBe('973dfe463ec85785f5f95af5ba3906eedb2d931c24e69824a89ea65dba4e813b');
  });
});
