/**
 * Open the side panel on one tab. Each tab gets its own panel, because Chrome
 * keeps showing a panel shared by the whole window on every tab.
 *
 * Chrome only allows this in response to a click or key press, so call it
 * without awaiting anything first in the service worker.
 */
export function openPanel(tabId: number): Promise<void> {
  chrome.sidePanel.setOptions({ tabId, path: `sidepanel.html?tabId=${tabId}`, enabled: true }).catch(() => {});
  return chrome.sidePanel.open({ tabId });
}
