import { canonicalProfileUrl, parseProfile } from '../src/linkedin/parser';
import { openPanelByDefault } from '../src/shared/autoOpen';
import type { ContentMessage } from '../src/shared/messages';

/**
 * Registered only while LinkedIn capture is on. Reads the profile page you
 * have open and reports it to the side panel. It never clicks, scrolls, loads
 * pages or changes LinkedIn's page.
 */
export default defineContentScript({
  matches: ['https://www.linkedin.com/*'],
  registration: 'runtime',
  main(ctx) {
    openPanelByDefault(ctx);
    let lastKey = '';

    const check = () => {
      if (ctx.isInvalid) return;
      const href = location.href;
      const profileUrl = canonicalProfileUrl(href);
      const fields = profileUrl ? parseProfile(document, href) : null;
      // Wait for the profile's name to render before reporting a profile page.
      if (profileUrl && !fields?.name) return;
      const key = JSON.stringify({ profileUrl, fields });
      if (key === lastKey) return;
      lastKey = key;
      const msg: ContentMessage = { type: 'linkedin:page', profileUrl, fields };
      chrome.runtime.sendMessage(msg).catch(() => {});
    };

    let timer: ReturnType<typeof setTimeout> | null = null;
    const observer = new MutationObserver(() => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(check, 600);
    });
    observer.observe(document.body, { childList: true, subtree: true });
    ctx.onInvalidated(() => observer.disconnect());
    ctx.setInterval(check, 2000);
    check();
  },
});
