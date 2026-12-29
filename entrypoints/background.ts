import { syncLinkedInScript } from '../src/background/linkedin';
import { onTabReplaced, panelWanted } from '../src/background/panel';
import { handleContentMessage, handlePanelPort, onTabRemoved, onTabUpdated } from '../src/background/server';
import type { ContentMessage } from '../src/shared/messages';
import { openPanel } from '../src/shared/panel';
import { onSettingsChanged } from '../src/shared/settings';
import { pruneCache } from '../src/store/db';

/**
 * The hub: takes what the Gmail and LinkedIn tabs read, adds the lookups
 * you've switched on, keeps everything in IndexedDB and sends cards to the
 * side panel.
 */
export default defineBackground(() => {
  // The toolbar icon opens and closes the panel on any tab. Chrome does that itself
  // once a tab has a panel; the first click on a tab arrives here instead.
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  chrome.action.onClicked.addListener((tab) => {
    if (tab.id != null) openPanel(tab.id).catch((err) => console.warn('[rapporter] side panel', err));
  });

  chrome.runtime.onConnect.addListener(handlePanelPort);

  chrome.runtime.onMessage.addListener((msg: ContentMessage, sender, reply: (ok: boolean) => void) => {
    if (sender.id !== chrome.runtime.id) return;
    if (msg.type === 'panel:wanted' || msg.type === 'panel:open') {
      const tabId = sender.tab?.id;
      if (tabId == null) return;
      const answer = msg.type === 'panel:open' ? openPanel(tabId).then(() => true) : panelWanted(tabId, sender.url);
      answer.then(reply, () => reply(false));
      return true;
    }
    handleContentMessage(msg, sender).catch((err) => console.warn('[rapporter] content message', err));
    return false;
  });

  chrome.tabs.onRemoved.addListener((tabId) => void onTabRemoved(tabId));
  chrome.tabs.onUpdated.addListener((tabId, info) => void onTabUpdated(tabId, info));
  chrome.tabs.onReplaced.addListener((newId, oldId) => void onTabReplaced(newId, oldId));

  const sync = () => syncLinkedInScript().catch((err) => console.warn('[rapporter] linkedin script', err));
  chrome.runtime.onInstalled.addListener((details) => {
    sync();
    if (details.reason === 'install') chrome.runtime.openOptionsPage().catch(() => {});
  });
  chrome.runtime.onStartup.addListener(() => {
    sync();
    pruneCache().catch(() => {});
  });
  chrome.permissions.onAdded.addListener(sync);
  chrome.permissions.onRemoved.addListener(sync);
  onSettingsChanged(() => void sync());
});
