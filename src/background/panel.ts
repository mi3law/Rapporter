import { linkedInCaptureActive } from './linkedin';

/**
 * The side panel can be opened on any tab. On Gmail, and on LinkedIn while
 * capture is on, it opens by default (see src/shared/autoOpen.ts) until you
 * close it on that tab. These are the tabs where you have.
 */
const KEY = 'closedPanels';

async function closedPanels(): Promise<number[]> {
  const got = await chrome.storage.session.get(KEY);
  return (got[KEY] as number[] | undefined) ?? [];
}

/** Handle panels opening and closing one at a time, in the order they happened. */
let queue: Promise<void> = Promise.resolve();
function inOrder(step: () => Promise<void>): Promise<void> {
  queue = queue.then(step).catch((err) => console.warn('[rapporter] side panel', err));
  return queue;
}

async function setClosed(tabId: number, closed: boolean): Promise<void> {
  const tabs = await closedPanels();
  if (tabs.includes(tabId) === closed) return;
  await chrome.storage.session.set({ [KEY]: closed ? [...tabs, tabId] : tabs.filter((t) => t !== tabId) });
}

/** Sites where the panel opens by default. Chrome hides the URLs of sites Rapporter has no access to. */
async function opensByDefaultOn(url: string | undefined): Promise<boolean> {
  let host = '';
  try {
    host = new URL(url ?? '').hostname;
  } catch {
    /* hidden or blank */
  }
  return host === 'mail.google.com' || (host === 'www.linkedin.com' && (await linkedInCaptureActive()));
}

export async function panelWanted(tabId: number, url: string | undefined): Promise<boolean> {
  await queue;
  return (await opensByDefaultOn(url)) && !(await closedPanels()).includes(tabId);
}

export function onPanelOpened(tabId: number): Promise<void> {
  return inOrder(() => setClosed(tabId, false));
}

/** The panel went away. That's your choice to remember only if its tab is still on Gmail or LinkedIn. */
export function onPanelClosed(tabId: number): Promise<void> {
  return inOrder(async () => {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (await opensByDefaultOn(tab?.url)) await setClosed(tabId, true);
  });
}

/** A tab left the page it was on: off Gmail and LinkedIn, the panel is closed by default. */
export function onTabLeft(tabId: number, url: string | undefined): Promise<void> {
  return inOrder(async () => {
    if (await opensByDefaultOn(url)) return;
    await chrome.sidePanel.setOptions({ tabId, enabled: false }).catch(() => {});
    await setClosed(tabId, false);
  });
}

/** Memory Saver gives a tab a new ID when it puts it to sleep. */
export function onTabReplaced(newId: number, oldId: number): Promise<void> {
  return inOrder(async () => {
    if (!(await closedPanels()).includes(oldId)) return;
    await setClosed(oldId, false);
    await setClosed(newId, true);
  });
}
