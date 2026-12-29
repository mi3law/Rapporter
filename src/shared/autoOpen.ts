import type { ContentScriptContext } from 'wxt/utils/content-script-context';
import type { ContentMessage } from './messages';

/**
 * Open the side panel by default on this page. Chrome won't open it without a
 * click or key press, so this waits for the first one. It asks the service
 * worker first, which says no if you've closed the panel on this tab.
 */
export function openPanelByDefault(ctx: ContentScriptContext) {
  const ask = (msg: ContentMessage): Promise<boolean> => chrome.runtime.sendMessage(msg);

  // "click" rather than "mousedown": the panel narrows the page, and doing that
  // mid-click could move what you're clicking out from under the pointer.
  const events = ['click', 'keydown'] as const;
  const arm = () => events.forEach((type) => window.addEventListener(type, onInput, true));
  const disarm = () => events.forEach((type) => window.removeEventListener(type, onInput, true));

  async function onInput(e: Event) {
    if (!e.isTrusted) return;
    disarm();
    if (ctx.isInvalid) return;
    try {
      const done = !(await ask({ type: 'panel:wanted' })) || (await ask({ type: 'panel:open' }));
      if (!done) arm(); // Not a key press Chrome accepts, such as Escape.
    } catch {
      if (!ctx.isInvalid) arm(); // Service worker restarting.
    }
  }

  arm();
  ctx.onInvalidated(disarm);
  // Coming back to this page with Back restores it as it was, without running this again.
  ctx.addEventListener(window, 'pageshow', (e) => {
    if (e.persisted) arm();
  });
}
