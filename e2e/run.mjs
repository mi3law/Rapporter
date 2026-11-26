/**
 * End-to-end check: loads the built extension in Chromium, serves the Gmail
 * fixtures at mail.google.com, and drives the side panel (opened as a page with
 * ?tabId= because Chrome only opens real side panels on a user click).
 *
 *   npm run build && npm run e2e
 */
import { chromium } from 'playwright';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist', 'chrome-mv3');
const profile = join(root, 'e2e', '.profile');
const out = join(root, 'e2e', 'artifacts');
const EXPECTED_ID = 'gkloajilaammopeaabmkoldbbokaboej';

rmSync(profile, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const fixture = (name) => readFileSync(join(root, 'tests', 'fixtures', name), 'utf8');
let failures = 0;
const check = (label, ok, detail = '') => {
  console.log(`${ok ? '✓' : '✗'} ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures++;
};

const ctx = await chromium.launchPersistentContext(profile, {
  channel: 'chromium',
  headless: true,
  args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`],
  viewport: { width: 1200, height: 900 },
});

const errors = [];
ctx.on('weberror', (e) => errors.push(`weberror: ${e.error().message}`));

try {
  await ctx.route('https://mail.google.com/**', (route) => {
    const url = route.request().url();
    const body = url.includes('compose=') ? fixture('gmail-compose.html') : fixture('gmail-thread.html');
    return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body });
  });

  let [sw] = ctx.serviceWorkers();
  if (!sw) sw = await ctx.waitForEvent('serviceworker');
  const extId = new URL(sw.url()).host;
  check('extension ID is fixed by the manifest key', extId === EXPECTED_ID, extId);

  const manifest = await sw.evaluate(() => chrome.runtime.getManifest());
  check('only Gmail hosts are required', JSON.stringify(manifest.host_permissions) === JSON.stringify(['https://mail.google.com/*', 'https://gmail.googleapis.com/*']));
  check('LinkedIn is optional', manifest.optional_host_permissions.includes('https://www.linkedin.com/*'));
  const granted = await sw.evaluate(() => chrome.permissions.getAll());
  check('no optional host access granted at install', !granted.origins.some((o) => /linkedin|github|gravatar|\*\/\*$/.test(o)), granted.origins.join(', '));

  // Gmail thread.
  const gmail = await ctx.newPage();
  await gmail.goto('https://mail.google.com/mail/u/0/#inbox/18c1a2b3c4d5');
  await gmail.waitForTimeout(1200);
  const tabId = await sw.evaluate(async () => (await chrome.tabs.query({ url: 'https://mail.google.com/*' }))[0]?.id);
  check('Gmail tab found', typeof tabId === 'number', String(tabId));

  const panel = await ctx.newPage();
  panel.on('pageerror', (e) => errors.push(`panel: ${e.message}`));
  panel.on('console', (m) => m.type() === 'error' && errors.push(`panel console: ${m.text()}`));
  await panel.setViewportSize({ width: 380, height: 1000 });
  await panel.goto(`chrome-extension://${extId}/sidepanel.html?tabId=${tabId}`);

  await panel.waitForSelector('.card .name', { timeout: 8000 });
  check('card shows the latest sender', (await panel.textContent('.card .name'))?.trim() === 'Jane Doe');
  check('title from signature', (await panel.textContent('.role'))?.includes('VP of Engineering at Acme Corp'));
  check('signature section lists the phone', (await panel.textContent('.sig'))?.includes('+1 (415) 555-0134'));
  check('LinkedIn and X links from the signature', (await panel.$$('.links a')).length === 2);
  const switcher = await panel.$$eval('.switcher option', (o) => o.map((x) => x.textContent));
  check('switcher lists everyone but you', switcher.length === 3 && !switcher.some((s) => s.includes('sam@example.com')), switcher.join(' | '));
  check('automated sender marked', switcher.some((s) => s.includes('notifications@github.com') && s.includes('automated')));
  const banner = (await panel.textContent('.banner').catch(() => '')) ?? '';
  check('asks Chrome approval for default-on lookups', banner.includes('Gravatar') && banner.includes('GitHub'), banner.trim());
  await panel.screenshot({ path: join(out, 'panel-thread.png'), fullPage: true });

  // Turn lookups off so the rest stays offline.
  await sw.evaluate(async () => {
    const { settings = {} } = await chrome.storage.local.get('settings');
    settings.sources = { gravatar: false, github: false, bluesky: false, x: true, wikidata: false, website: false };
    await chrome.storage.local.set({ settings });
  });

  // Hover switches the card.
  await gmail.hover('.g2[email="bob@globex.com"]');
  await panel.waitForFunction(() => document.querySelector('.card .name')?.textContent?.trim() === 'Bob Smith', null, { timeout: 5000 }).then(
    () => check('hovering an address switches the card', true),
    async () => check('hovering an address switches the card', false, (await panel.textContent('.card .name')) ?? ''),
  );

  // Person switcher, and the pick survives a panel reload.
  await panel.selectOption('.switcher select', 'jane@acme.com');
  await panel.waitForFunction(() => document.querySelector('.card .name')?.textContent?.trim() === 'Jane Doe', null, { timeout: 5000 });
  check('switcher picks a person', true);

  // Notes persist.
  await panel.fill('.notes textarea', 'Met at the Q3 offsite');
  await panel.click('.notes button[type=submit]');
  await panel.waitForSelector('.note p');
  await panel.reload();
  await panel.waitForSelector('.note p', { timeout: 8000 });
  check('notes are saved and dated', (await panel.textContent('.note p')) === 'Met at the Q3 offsite' && /\d{4}/.test(await panel.textContent('.note .small')));

  // Manual edit wins.
  await panel.click('.edit-btn');
  const titleInput = panel.locator('.edit-row', { hasText: 'Title' }).locator('input');
  await titleInput.fill('CTO');
  await panel.click('.edit-form button[type=submit]');
  await panel.waitForFunction(() => document.querySelector('.role')?.textContent?.includes('CTO'), null, { timeout: 5000 });
  check('manual edit shows with a You badge', (await panel.textContent('.role')).includes('You'));

  // X posts section shows the embed + fallback link when the username is known.
  check('X embed and profile link shown', (await panel.$('.x-embed iframe')) !== null && (await panel.textContent('.x-embed > a'))?.includes('@janedoe'));
  await panel.screenshot({ path: join(out, 'panel-edited.png'), fullPage: true });

  // Writing an email: the first person in To.
  await gmail.goto('https://mail.google.com/mail/u/0/?compose=new');
  await panel.waitForFunction(() => document.querySelector('.card .name')?.textContent?.trim() === 'Carol Nguyen', null, { timeout: 8000 }).then(
    () => check('compose shows the first To recipient', true),
    async () => check('compose shows the first To recipient', false, await panel.textContent('main')),
  );
  const composeOptions = await panel.$$eval('.switcher option', (o) => o.map((x) => x.textContent));
  check('compose switcher lists draft recipients', composeOptions.length === 3 && composeOptions[0].includes('writing to'), composeOptions.join(' | '));
  await panel.screenshot({ path: join(out, 'panel-compose.png'), fullPage: true });

  // Leaving Gmail clears the card, even though Rapporter can't see the new site's URL.
  await ctx.route('https://example.com/**', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<title>Example</title><p>hi</p>' }));
  await gmail.goto('https://example.com/');
  await panel.waitForSelector('.empty', { timeout: 8000 }).then(
    () => check('leaving Gmail clears the card', true),
    async () => check('leaving Gmail clears the card', false, await panel.textContent('main')),
  );

  // Settings page renders.
  const opts = await ctx.newPage();
  opts.on('pageerror', (e) => errors.push(`options: ${e.message}`));
  await opts.setViewportSize({ width: 900, height: 1200 });
  await opts.goto(`chrome-extension://${extId}/options.html`);
  await opts.waitForSelector('.opt-section');
  const accounts = await opts.textContent('#accounts');
  check('settings lists the detected Gmail account', accounts.includes('sam@example.com'));
  check('settings shows the redirect URL', (await opts.inputValue('#google input[readonly]')) === `https://${EXPECTED_ID}.chromiumapp.org/`);
  await opts.screenshot({ path: join(out, 'settings.png'), fullPage: true });

  // Empty state on a non-Gmail tab.
  const blank = await ctx.newPage();
  await blank.goto('about:blank');
  const blankId = await sw.evaluate(async () => (await chrome.tabs.query({ url: 'about:blank' }))[0]?.id ?? -1);
  const panel2 = await ctx.newPage();
  await panel2.setViewportSize({ width: 380, height: 600 });
  await panel2.goto(`chrome-extension://${extId}/sidepanel.html?tabId=${blankId}`);
  await panel2.waitForSelector('.empty p');
  check('empty state on other tabs', (await panel2.textContent('.empty')).includes('Open a thread in Gmail'));
  await panel2.screenshot({ path: join(out, 'panel-empty.png') });
} catch (err) {
  failures++;
  console.error('✗ e2e crashed:', err);
} finally {
  if (errors.length) {
    console.log('\nPage errors (X answers 429 to browsers not logged in to X):');
    for (const e of errors) console.log('  ', e);
  }
  await ctx.close();
}

console.log(failures ? `\n${failures} check(s) failed` : '\nAll e2e checks passed');
process.exit(failures ? 1 : 0);
