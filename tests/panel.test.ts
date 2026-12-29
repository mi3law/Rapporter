import { beforeEach, describe, expect, it } from 'vitest';
import { onPanelClosed, onPanelOpened, onTabLeft, onTabReplaced, panelWanted } from '../src/background/panel';
import { DEFAULT_SETTINGS, saveSettings } from '../src/shared/settings';
import { granted, openTabs } from './setup';

const GMAIL = 'https://mail.google.com/mail/u/1/#inbox';
const LINKEDIN = 'https://www.linkedin.com/in/janedoe/';
const capture = (on: boolean) => saveSettings({ ...structuredClone(DEFAULT_SETTINGS), linkedinCapture: on });

describe('where the side panel opens by default', () => {
  beforeEach(() => capture(false));

  it('opens on Gmail', async () => {
    expect(await panelWanted(1, GMAIL)).toBe(true);
  });

  it.each([
    ['a site Rapporter has no access to', undefined],
    ['a lookalike host', 'https://mail.google.com.evil.example/'],
    ['Gmail only in the query', 'https://example.com/?u=https://mail.google.com/'],
    ['LinkedIn while capture is off', LINKEDIN],
  ])('does not open on %s', async (_label, url) => {
    expect(await panelWanted(1, url)).toBe(false);
  });

  it('opens on LinkedIn only while capture is on and Chrome has granted access', async () => {
    await capture(true);
    expect(await panelWanted(1, LINKEDIN)).toBe(true);
    granted.all = false;
    expect(await panelWanted(1, LINKEDIN)).toBe(false);
  });

  it('stays closed on the tab where you closed it, and only there', async () => {
    openTabs.set(1, { id: 1, url: GMAIL });
    await onPanelClosed(1);
    expect(await panelWanted(1, GMAIL)).toBe(false);
    expect(await panelWanted(2, GMAIL)).toBe(true);
    await onPanelOpened(1);
    expect(await panelWanted(1, GMAIL)).toBe(true);
  });

  it('handles a close and reopen in the order they happened', async () => {
    openTabs.set(1, { id: 1, url: GMAIL });
    void onPanelClosed(1);
    void onPanelOpened(1);
    expect(await panelWanted(1, GMAIL)).toBe(true);
  });

  it('closes on leaving Gmail and starts fresh next time', async () => {
    openTabs.set(1, { id: 1, url: GMAIL });
    await onPanelClosed(1);
    openTabs.set(1, { id: 1 });
    await onTabLeft(1, undefined);
    await onPanelClosed(1); // the panel Rapporter just closed: not your choice
    expect(chrome.sidePanel.setOptions).toHaveBeenCalledWith({ tabId: 1, enabled: false });
    expect(await panelWanted(1, GMAIL)).toBe(true);
  });

  it('keeps the panel going from Gmail to LinkedIn', async () => {
    await capture(true);
    await onTabLeft(1, LINKEDIN);
    expect(chrome.sidePanel.setOptions).not.toHaveBeenCalled();
  });

  it('does not count a tab closing or going to sleep as closing the panel', async () => {
    await onPanelClosed(404);
    openTabs.set(404, { id: 404, url: GMAIL });
    expect(await panelWanted(404, GMAIL)).toBe(true);
  });

  it('remembers across Memory Saver giving the tab a new ID', async () => {
    openTabs.set(1, { id: 1, url: GMAIL });
    await onPanelClosed(1);
    await onTabReplaced(7, 1);
    expect(await panelWanted(7, GMAIL)).toBe(false);
    expect(await panelWanted(1, GMAIL)).toBe(true);
  });
});
