import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { WorkerClient } from '../../shared/client';
import type { Feature } from '../../shared/origins';
import { requestFeatureAccess } from '../../shared/permissions';
import { loadSettings, onSettingsChanged, type Settings } from '../../shared/settings';
import type { CardView, GmailContext, TabContext } from '../../shared/types';
import { GearIcon, RefreshIcon } from '../icons';
import {
  type Act,
  Bio,
  BriefSection,
  Capture,
  CompanySection,
  EditForm,
  FindOnLinkedIn,
  Header,
  History,
  Links,
  Notes,
  Posts,
  SignatureSection,
  SourceStatus,
  XEmbed,
} from './Card';
import { LinkedInPanel } from './LinkedInPanel';

/** Each tab has its own panel, opened with the tab's ID (see src/shared/panel.ts). */
const tabId = Number(new URLSearchParams(location.search).get('tabId')) || null;

const FEATURE_LABEL: Record<string, string> = {
  gravatar: 'Gravatar',
  github: 'GitHub',
  bluesky: 'Bluesky',
  wikidata: 'Wikidata',
  website: 'Company website',
  linkedin: 'LinkedIn capture',
  ollama: 'Ollama',
  x: 'X',
};

/** The URL of this panel's tab, while it's on a site Rapporter can see. */
function useTabUrl(): string | undefined {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    if (tabId == null) return;
    chrome.tabs.get(tabId).then((t) => setUrl(t.url), () => {});
    const onUpdated = (id: number, change: chrome.tabs.OnUpdatedInfo, tab: chrome.tabs.Tab) => {
      if (id === tabId && (change.url || change.status === 'complete')) setUrl(tab.url);
    };
    chrome.tabs.onUpdated.addListener(onUpdated);
    return () => chrome.tabs.onUpdated.removeListener(onUpdated);
  }, []);
  return url;
}

function PersonSwitcher({ ctx, selected, onPick }: { ctx: GmailContext; selected: string | null; onPick: (e: string) => void }) {
  const people = ctx.participants;
  if (!people.length) return null;
  return (
    <label class="switcher" title="Everyone on this thread or draft except you">
      <select value={selected ?? ''} onChange={(e) => onPick((e.target as HTMLSelectElement).value)}>
        {!selected && <option value="">Pick someone…</option>}
        {people.map((p) => (
          <option value={p.email}>
            {p.name ? `${p.name} <${p.email}>` : p.email}
            {p.roles.includes('draft') ? ' · writing to' : ''}
            {p.automated ? ' · automated' : ''}
          </option>
        ))}
      </select>
      <span class="count">{people.length === 1 ? '1 person' : `${people.length} people`}</span>
    </label>
  );
}

function Empty({ url, capture }: { url?: string; capture: boolean }) {
  const [testX, setTestX] = useState(false);
  const site = url?.startsWith('https://mail.google.com/') ? 'Gmail' : capture && url?.startsWith('https://www.linkedin.com/') ? 'LinkedIn' : null;
  return (
    <div class="empty">
      {site ? (
        <>
          <p>Rapporter can't read this {site} tab yet.</p>
          <p class="hint">
            {site === 'Gmail' ? 'Gmail tabs opened before Rapporter was installed or reloaded need a reload.' : 'LinkedIn tabs opened before capture was turned on need a reload.'}
          </p>
          <button class="btn" onClick={() => tabId != null && chrome.tabs.reload(tabId)}>
            Reload this tab
          </button>
        </>
      ) : (
        <>
          <p>Open a thread in Gmail, or start writing an email, to see who you're talking to.</p>
          {!capture && <p class="hint">On a LinkedIn profile, this panel can link it to a contact once LinkedIn capture is on in settings.</p>}
        </>
      )}
      <details class="x-test" open={testX} onToggle={(e) => setTestX((e.target as HTMLDetailsElement).open)}>
        <summary>Check that X posts can show here</summary>
        <p class="hint">If you're logged in to X in this Chrome profile, recent posts from @X appear below. If not, contact cards show a link to their X profile instead.</p>
        {testX && <XEmbed username="X" />}
      </details>
    </div>
  );
}

export function App() {
  const client = useMemo(() => new WorkerClient(), []);
  const url = useTabUrl();
  const [ctx, setCtx] = useState<TabContext | null>(null);
  const [ctxLoaded, setCtxLoaded] = useState(false);
  const [card, setCard] = useState<CardView | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    loadSettings().then(setSettings);
    return onSettingsChanged(setSettings);
  }, []);

  useEffect(() => {
    if (tabId == null) return;
    setCtxLoaded(false);
    let live = true;
    client
      .request('watch', { tabId })
      .then((c) => {
        if (!live) return;
        setCtx(c);
        setCtxLoaded(true);
      })
      .catch((e) => setError(e.message));
    const off = client.on((e) => {
      if (e.event === 'context' && e.tabId === tabId) setCtx(e.context);
    });
    return () => {
      live = false;
      off();
    };
  }, [tabId]);

  const gmail = ctx?.kind === 'gmail' ? ctx : null;
  const selected = gmail
    ? (gmail.focused && gmail.participants.some((p) => p.email === gmail.focused) ? gmail.focused : null) ?? gmail.primary
    : null;
  const pick = (email: string) => {
    if (tabId == null || !gmail) return;
    setCtx({ ...gmail, focused: email });
    client.request('focus', { tabId, email }).catch((e) => setError(e.message));
  };
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const sigKey = gmail && selected ? JSON.stringify([gmail.signatures[selected] ?? null, gmail.participants.find((p) => p.email === selected)?.name]) : '';

  useEffect(() => {
    setEditing(false);
    if (!selected) {
      setCard(null);
      return;
    }
    setCard((c) => (c?.email === selected ? c : null));
    let live = true;
    client
      .request('card', { email: selected, tabId: tabId ?? undefined })
      .then((c) => live && setCard(c))
      .catch((e) => live && setError(e.message));
    const off = client.on((e) => {
      if (e.event === 'card' && e.email === selected && live) setCard(e.card);
    });
    return () => {
      live = false;
      off();
    };
  }, [selected, tabId, sigKey]);

  const act: Act = async (type, payload) => {
    setError(null);
    try {
      const res = await client.request(type as never, payload as never);
      // Only show a card that is still for the person selected (a slow brief or refresh may finish after you switched).
      if (res && typeof res === 'object' && 'contactId' in (res as object) && 'header' in (res as object) && (res as CardView).email === selectedRef.current) {
        setCard(res as CardView);
      }
      return res as never;
    } catch (e) {
      setError((e as Error).message);
      throw e;
    }
  };

  const refresh = async () => {
    if (!selected) return;
    setRefreshing(true);
    try {
      await act('card', { email: selected, tabId: tabId ?? undefined, refresh: true });
    } catch {
      /* shown */
    } finally {
      setRefreshing(false);
    }
  };

  const grant = async (missing: string[]) => {
    if (!settings) return;
    const ok = await requestFeatureAccess(missing as Feature[], settings);
    if (ok) {
      await client.request('linkedin:sync', {});
      refresh();
    }
  };

  let body;
  if (tabId == null || !ctxLoaded || !settings) {
    body = <div class="empty"><span class="spinner" /></div>;
  } else if (!ctx) {
    body = <Empty url={url} capture={settings.linkedinCapture} />;
  } else if (ctx.kind === 'linkedin') {
    body = <LinkedInPanel ctx={ctx} tabId={tabId} client={client} />;
  } else if (!ctx.participants.length) {
    body = (
      <div class="empty">
        <p>{ctx.mode === 'compose' ? 'Add someone to To and their card appears here.' : 'Open a thread, or start writing an email, to see who you’re talking to.'}</p>
      </div>
    );
  } else if (!selected) {
    body = (
      <div class="empty">
        <p>Only automated senders here.</p>
        <p class="hint">Pick one above to see their card anyway.</p>
      </div>
    );
  } else if (!card) {
    body = <div class="empty"><span class="spinner" /></div>;
  } else {
    body = (
      <div class="card">
        {editing ? (
          <EditForm card={card} act={act} onDone={() => setEditing(false)} />
        ) : (
          <>
            <Header card={card} onEdit={() => setEditing(true)} />
            <Links card={card} />
            <Bio card={card} />
            <FindOnLinkedIn card={card} act={act} tabId={tabId} />
            <Capture card={card} act={act} />
          </>
        )}
        <Posts card={card} settings={settings} />
        <History card={card} act={act} />
        <CompanySection card={card} />
        <SignatureSection card={card} />
        <BriefSection card={card} settings={settings} act={act} />
        <Notes card={card} act={act} />
        <SourceStatus card={card} />
      </div>
    );
  }

  return (
    <div class="panel">
      <header class="topbar">
        {gmail ? <PersonSwitcher ctx={gmail} selected={selected} onPick={pick} /> : <span class="brand">Rapporter</span>}
        <div class="top-actions">
          {card && selected && (
            <button class={`icon-btn ${refreshing ? 'spin' : ''}`} title="Look everything up again" onClick={refresh}>
              <RefreshIcon />
            </button>
          )}
          <button class="icon-btn" title="Settings" onClick={() => chrome.runtime.openOptionsPage()}>
            <GearIcon />
          </button>
        </div>
      </header>
      {card && card.missingPermissions.length > 0 && (
        <div class="banner">
          {card.missingPermissions.map((m) => FEATURE_LABEL[m] ?? m).join(', ')} {card.missingPermissions.length === 1 ? 'needs' : 'need'} Chrome's approval
          before {card.missingPermissions.length === 1 ? 'it' : 'they'} can run.{' '}
          <button class="link-btn" onClick={() => grant(card.missingPermissions)}>
            Allow
          </button>{' '}
          <button class="link-btn" onClick={() => chrome.runtime.openOptionsPage()}>
            Settings
          </button>
        </div>
      )}
      {error && (
        <div class="banner warn" onClick={() => setError(null)} title="Dismiss">
          {error}
        </div>
      )}
      <main>{body}</main>
    </div>
  );
}
