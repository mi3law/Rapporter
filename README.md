# Rapporter

Rapportive's contact card, back for Gmail. Open a thread or start writing an email and Chrome's side panel shows who the other person is: photo, name, title, company, location, links, recent posts, your email history with them, their company, what their signature says, and your private notes.

Everything Rapporter learns stays in this Chrome profile: no accounts, no backend, no paid data services, no cloud AI. Every outside lookup has its own switch.

## Install

Requires Chrome 116+ and Node 20+.

```bash
npm install
```

```bash
npm run build
```

1. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, and pick `dist/chrome-mv3`.
2. Pin Rapporter to the toolbar. On Gmail, the side panel opens on the right at your first click or key press (Chrome doesn't let extensions open it without one). The toolbar icon closes and reopens it; once closed, it stays closed on that tab until you reopen it or leave Gmail. On any other tab it stays out of the way until you click the icon.
3. The settings page opens on first install. The public lookups (Gravatar, GitHub, Bluesky, Wikidata, company website) are on by default but need Chrome's approval once: click **Allow** on the settings page or in the panel.

The extension ID is fixed by the key in `wxt.config.ts`, so it is always **`gkloajilaammopeaabmkoldbbokaboej`**, even when loaded unpacked. After changing code, run `npm run build` and click the reload icon on `chrome://extensions`, then reload your Gmail tabs.

Employer-managed Chrome may block unpacked extensions. If so, use a personal Chrome profile signed in to both Gmail accounts.

## Email history (one-time Google setup, about 5 minutes)

Real thread and message counts come from the Gmail API, called straight from your browser with a login client you own. Kept in **Testing** mode with only you as a test user, it needs no Google review.

1. In the [Google Cloud console](https://console.cloud.google.com/projectcreate), create a project.
2. Enable the [Gmail API](https://console.cloud.google.com/apis/library/gmail.googleapis.com).
3. In **Google Auth Platform**, set the audience to **External**, leave it in **Testing**, and add each of your Gmail addresses as a **test user**.
4. Under **Data access**, add the scope `https://www.googleapis.com/auth/gmail.readonly`. (The lighter `gmail.metadata` scope can't run searches.)
5. Under **Clients**, create an OAuth client of type **Web application** with this authorized redirect URI:
   `https://gkloajilaammopeaabmkoldbbokaboej.chromiumapp.org/`
6. Paste the client ID into Rapporter's settings, then click **Connect** next to each account.

Sign-in uses `chrome.identity.launchWebAuthFlow`, which works for any Google account, not only the one signed in to Chrome. Access tokens are kept in memory and renewed silently. If Google asks you to approve again, the panel shows **Reconnect**.

Counts are exact up to 1,000, then shown as 1,000+, summed across connected accounts with a per-account breakdown. The search is `from:<email> OR to:<email> OR cc:<email>`. Rapporter stores counts, dates and subjects, never email bodies.

## LinkedIn

**Find on LinkedIn** is always available on a contact with no linked profile. In a new tab, with the side panel, it opens the profile their signature (or another source) links to, or else LinkedIn's own people search, pre-filled with their name and company.

**Capture** is opt-in (settings, off by default). Turning it on asks Chrome for access to linkedin.com and its image server. With capture on:

- The side panel opens by default on linkedin.com, the same way as on Gmail.
- When a profile loads in a tab opened by Find, the panel asks **Link this profile to jane@acme.com?** and shows exactly what it read, editable, before saving.
- On any other profile, the panel offers **Save to a contact**.
- Later visits to a linked profile update the saved copy (a sub-setting, on by default).
- Rapporter keeps a copy of the photo, because LinkedIn's photo links expire. That download is the only request it makes. It never loads pages, searches, clicks or scrolls, and adds nothing to LinkedIn's pages.

If LinkedIn changes its page, fix the selectors in `src/linkedin/parser.ts`.

## AI brief (optional, local only)

1. Install [Ollama](https://ollama.com) and pull a model, for example `ollama pull llama3.2`.
2. In settings, turn on **Use my local Ollama** and pick a model. Cloud models (which run on ollama.com) are hidden.
3. On a card, click **Write brief**. It sends the card's facts and your 10 most recent emails with that person (adjustable, 0 to 50) to Ollama on your machine, and saves 3 to 5 bullets with the date.

If the settings page says Ollama refused the request, allow the extension and restart Ollama:

```bash
launchctl setenv OLLAMA_ORIGINS "chrome-extension://gkloajilaammopeaabmkoldbbokaboej"
```

## X posts

Recent X posts appear through X's official profile embed, which uses your X login in this Chrome profile. To check it works, use **Test the X embed** in settings. If it shows nothing, collapse the X block on any card (it stays collapsed) or turn X posts off. The card still links to their X profile. Bluesky posts don't need a login.

## What leaves your browser

| Source | What it sends | Default |
| --- | --- | --- |
| Gmail page | Nothing: reads only the thread or draft you have open, never your inbox list | Always on |
| Gmail API | Searches of your own mailbox, to Google | Once you connect an account |
| Gravatar | A SHA-256 hash of the contact's email | On |
| GitHub | The contact's email, for a commit search (then a user search) | On |
| Bluesky | The email's domain, or a handle another source found | On |
| X | Their X username, to X's embed, with your X login | On |
| Wikidata | The company's domain | On |
| Company website | A visit to the company homepage (and a personal site a source links) | On |
| LinkedIn capture | One photo download per saved capture | Off |
| Ollama | Nothing; runs on your machine | Off |

Requests to outside services send no cookies and no referrer. There's no analytics, no error reporting, and no code loaded from the internet. Photos and logos on the card load from the same services the lookups already contacted.

Only exact matches on an email address or domain fill the card. When sources disagree, the header uses your manual edit first, then LinkedIn capture, signature, GitHub and Gravatar. Lookups are cached for 30 days; the refresh button looks them up again.

## Your data

All data lives in the extension's IndexedDB in this Chrome profile, and nothing syncs. Settings → **Your data** has Export all (JSON, without your GitHub token), Import (merge or replace) and Delete everything.

## Permissions

- **Always:** `sidePanel`, `storage`, `unlimitedStorage`, `identity`, `scripting`, plus `mail.google.com` and `gmail.googleapis.com`.
- **Only when you switch the matching setting on:** Gravatar, the GitHub API, Bluesky's public API, Wikidata, any website (company website lookup), linkedin.com and its image server, and localhost (Ollama).

`scripting` is the one permission beyond the PRD's list. It lets Rapporter register the LinkedIn reader only while capture is on, and remove it when capture is turned off.

## Development

```bash
npm run dev
```

```bash
npm test
```

```bash
npm run build && npm run e2e
```

- `npm run dev` starts WXT with live reload in a fresh Chrome profile.
- `npm test` runs the unit tests: Gmail adapter on DOM fixtures, signature parsing, every source with mocked HTTP, Gmail history paging, Ollama, the LinkedIn parser, the store, and the card pipeline.
- `npm run e2e` loads the built extension in Playwright's Chromium, serves the Gmail fixtures at mail.google.com, and drives the side panel. The first run needs `npx playwright install chromium`. Screenshots land in `e2e/artifacts/`.

| Path | What it is |
| --- | --- |
| `entrypoints/background.ts` | Service worker: the hub |
| `entrypoints/gmail.content.ts` | Reads the open Gmail thread or draft |
| `entrypoints/linkedin.content.ts` | LinkedIn profile reader, registered only while capture is on |
| `entrypoints/sidepanel/`, `entrypoints/options/` | Side panel and settings page (Preact) |
| `src/gmail/adapter.ts` | Every Gmail selector, in one file |
| `src/gmail/signature.ts` | Signature parser |
| `src/sources/` | One module per lookup; add a source by writing a file and listing it in `index.ts` |
| `src/gmailapi/` | Google sign-in and email history |
| `src/linkedin/parser.ts` | Every LinkedIn selector, in one file |
| `src/ai/ollama.ts` | Local AI brief |
| `src/store/db.ts` | IndexedDB store |
| `src/shared/autoOpen.ts`, `src/background/panel.ts` | Opens the side panel by default on Gmail and LinkedIn, until you close it |
| `src/background/card.ts` | Builds a card: saved data first, then each lookup as it answers |

## If something breaks

- **Panel says it can't read the Gmail tab:** reload the tab (tabs opened before installing or reloading Rapporter need it).
- **Panel doesn't open by itself on Gmail:** reload the tab. If you closed the panel there earlier, click the toolbar icon.
- **Wrong or missing people on a thread:** Gmail changed its page. Fix `src/gmail/adapter.ts`; the rest of the card keeps working.
- **GitHub details missing:** GitHub allows 10 searches a minute without a token. Add a token in settings.
- **Workspace account won't connect:** your admin may block unverified apps. Everything else works, and Search Gmail still opens the list.
