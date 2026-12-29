import { personAt, readGmail } from '../src/gmail/adapter';
import { openPanelByDefault } from '../src/shared/autoOpen';
import type { ContentMessage } from '../src/shared/messages';
import { loadSettings, myAddressSet, onSettingsChanged, type Settings } from '../src/shared/settings';

/**
 * Reads the open Gmail thread or draft (never the inbox list) and tells the
 * service worker who's on it. Adds nothing to Gmail's page.
 */
export default defineContentScript({
  matches: ['https://mail.google.com/*'],
  runAt: 'document_idle',
  allFrames: false,
  async main(ctx) {
    openPanelByDefault(ctx);
    let settings: Settings = await loadSettings();
    let lastSent = '';

    const send = (msg: ContentMessage) => {
      if (ctx.isInvalid) return;
      chrome.runtime.sendMessage(msg).catch(() => {
        /* service worker restarting; the next change resends */
      });
    };

    const compute = () => {
      if (ctx.isInvalid) return;
      const context = readGmail(document, {
        myAddresses: myAddressSet(settings),
        automatedPatterns: settings.automatedPatterns,
      });
      const key = JSON.stringify({ ...context, updatedAt: 0 });
      if (key === lastSent) return;
      lastSent = key;
      send({ type: 'gmail:context', context });
    };

    // Debounce: Gmail mutates its page constantly.
    let timer: ReturnType<typeof setTimeout> | null = null;
    let firstQueued = 0;
    const schedule = () => {
      const now = Date.now();
      if (!timer) firstQueued = now;
      if (timer) clearTimeout(timer);
      const wait = now - firstQueued > 1500 ? 0 : 400;
      timer = setTimeout(() => {
        timer = null;
        compute();
      }, wait);
    };

    const observer = new MutationObserver(schedule);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['style', 'hidden', 'aria-hidden', 'email', 'data-hovercard-id', 'data-message-id'],
    });
    ctx.onInvalidated(() => observer.disconnect());

    ctx.addEventListener(window, 'hashchange', schedule);
    ctx.addEventListener(document, 'focusin', schedule);
    ctx.addEventListener(document, 'input', schedule, true);
    ctx.setInterval(compute, 3000);

    // Hovering over an address in the thread or draft switches the card to that person.
    let underPointer: string | null = null;
    let hoverTimer: ReturnType<typeof setTimeout> | null = null;
    ctx.addEventListener(
      document,
      'mouseover',
      (e) => {
        const email = personAt(e.target, document);
        if (email === underPointer) return;
        underPointer = email;
        if (hoverTimer) clearTimeout(hoverTimer);
        if (!email) return;
        hoverTimer = setTimeout(() => {
          if (underPointer === email) send({ type: 'gmail:hover', email });
        }, 250);
      },
      true,
    );

    const off = onSettingsChanged((s) => {
      settings = s;
      lastSent = '';
      schedule();
    });
    ctx.onInvalidated(off);

    compute();
  },
});
