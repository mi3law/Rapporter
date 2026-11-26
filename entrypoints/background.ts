import { syncLinkedInScript } from '../src/background/linkedin';
import { handleContentMessage, handlePanelPort, onTabRemoved, onTabUpdated } from '../src/background/server';
import type { ContentMessage } from '../src/shared/messages';
import { onSettingsChanged } from '../src/shared/settings';
import { pruneCache } from '../src/store/db';

/**
 * The hub: takes what the Gmail and LinkedIn tabs read, adds the lookups
 * you've switched on, keeps everything in IndexedDB and sends cards to the
 * side panel.
 */
export default defineBackground(() => {
  // Clicking the toolbar icon opens the side panel (it then follows you between tabs).
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

  chrome.runtime.onConnect.addListener(handlePanelPort);

  chrome.runtime.onMessage.addListener((msg: ContentMessage, sender) => {
    if (sender.id !== chrome.runtime.id) return;
    handleContentMessage(msg, sender).catch((err) => console.warn('[rapporter] content message', err));
    return false;
  });

  chrome.tabs.onRemoved.addListener((tabId) => void onTabRemoved(tabId));
  chrome.tabs.onUpdated.addListener((tabId, info) => void onTabUpdated(tabId, info));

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
