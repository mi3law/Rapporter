import { useEffect, useRef, useState } from 'preact/hooks';
import type { Requests } from '../../shared/messages';
import { openPanel } from '../../shared/panel';
import type { Settings } from '../../shared/settings';
import { FIELD_KEYS, LINK_KEYS, type CardField, type CardView, type FieldKey, type LinkKey } from '../../shared/types';
import { fmtAgo, fmtCount, fmtDate, hostOf, initials, sourceLabel } from '../format';
import { LinkGlyph, PencilIcon } from '../icons';

export type Act = <T = CardView>(type: string, payload: Record<string, unknown>) => Promise<T | undefined>;

function Badge({ field }: { field?: CardField }) {
  if (!field || field.source === 'gmail') return null;
  const when = field.source === 'linkedin' ? ` · ${fmtDate(field.at)}` : '';
  const others = field.alternatives
    .slice(1)
    .map((a) => `${sourceLabel(a.source)}: ${a.value}`)
    .join('\n');
  return (
    <span class={`badge badge-${field.source}`} title={`From ${sourceLabel(field.source)}${field.source === 'linkedin' ? `, captured ${fmtDate(field.at)}` : ''}${others ? `\nAlso seen:\n${others}` : ''}`}>
      {sourceLabel(field.source)}
      {when}
    </span>
  );
}

function Photo({ card }: { card: CardView }) {
  const [broken, setBroken] = useState<string | null>(null);
  const url = card.header.photo?.value;
  const name = card.header.name?.value ?? card.email;
  if (!url || broken === url) {
    return (
      <div class="photo photo-initials" aria-hidden="true">
        {initials(name)}
      </div>
    );
  }
  return <img class="photo" src={url} alt="" referrerpolicy="no-referrer" onError={() => setBroken(url)} />;
}

const LINK_TITLES: Record<LinkKey, string> = { linkedin: 'LinkedIn', github: 'GitHub', bluesky: 'Bluesky', x: 'X', website: 'Website' };

export function Header({ card, onEdit }: { card: CardView; onEdit: () => void }) {
  const h = card.header;
  const role = [h.title?.value, h.company?.value].filter(Boolean);
  return (
    <section class="header">
      <Photo card={card} />
      <div class="who">
        <div class="name-row">
          <h1 class="name" title={card.email}>
            {h.name?.value}
          </h1>
          <button class="icon-btn edit-btn" title="Edit details" onClick={onEdit}>
            <PencilIcon />
          </button>
        </div>
        {h.location && (
          <div class="location">
            {h.location.value} <Badge field={h.location} />
          </div>
        )}
        {role.length > 0 && (
          <div class="role">
            {h.title?.value}
            {h.title && h.company ? ' at ' : ''}
            {h.company && <strong>{h.company.value}</strong>} <Badge field={h.title ?? h.company} />
          </div>
        )}
        <div class="email-line">
          <a href={`mailto:${card.email}`}>{card.email}</a>
          {card.automated && <span class="tag">automated</span>}
        </div>
        {h.name && h.name.source !== 'gmail' && (
          <div class="name-source">
            Name <Badge field={h.name} />
            {h.photo && h.photo.source !== h.name.source && (
              <>
                {' '}
                · Photo <Badge field={h.photo} />
              </>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

export function Links({ card }: { card: CardView }) {
  const present = LINK_KEYS.filter((k) => card.links[k]);
  if (!present.length) return null;
  return (
    <nav class="links" aria-label="Links">
      {present.map((k) => (
        <a
          class={`link-icon link-${k}`}
          href={card.links[k]!.url}
          target="_blank"
          rel="noreferrer noopener"
          title={`${LINK_TITLES[k]}: ${card.links[k]!.url} (from ${sourceLabel(card.links[k]!.source)})`}
        >
          <LinkGlyph kind={k} />
        </a>
      ))}
    </nav>
  );
}

export function Bio({ card }: { card: CardView }) {
  if (!card.header.bio) return null;
  return (
    <p class="bio">
      {card.header.bio.value} <Badge field={card.header.bio} />
    </p>
  );
}

const FIELD_LABEL: Record<FieldKey, string> = {
  name: 'Name',
  title: 'Title',
  company: 'Company',
  location: 'Location',
  photo: 'Photo URL',
  bio: 'Bio',
  phone: 'Phone',
};

export function EditForm({ card, act, onDone }: { card: CardView; act: Act; onDone: () => void }) {
  const [values, setValues] = useState<Record<string, string>>(() => {
    const v: Record<string, string> = {};
    for (const k of FIELD_KEYS) v[`field:${k}`] = card.header[k]?.value ?? '';
    for (const k of LINK_KEYS) v[`link:${k}`] = card.links[k]?.url ?? '';
    return v;
  });
  const [busy, setBusy] = useState(false);
  const isManual = (kind: string, k: string) =>
    kind === 'field' ? card.header[k as FieldKey]?.source === 'manual' : card.links[k as LinkKey]?.source === 'manual';
  const original = (kind: string, k: string) => (kind === 'field' ? card.header[k as FieldKey]?.value ?? '' : card.links[k as LinkKey]?.url ?? '');

  const save = async (e: Event) => {
    e.preventDefault();
    setBusy(true);
    for (const [key, value] of Object.entries(values)) {
      const [kind, k] = key.split(':');
      if (value.trim() !== original(kind, k).trim()) {
        await act('field:set', { email: card.email, kind, key: k, value: value.trim() });
      }
    }
    setBusy(false);
    onDone();
  };
  const reset = async (kind: string, k: string) => {
    await act('field:set', { email: card.email, kind, key: k, value: null });
    onDone();
  };

  const row = (kind: 'field' | 'link', k: string, label: string) => {
    const key = `${kind}:${k}`;
    const alts = kind === 'field' ? card.header[k as FieldKey]?.alternatives.filter((a) => a.source !== 'manual') ?? [] : [];
    return (
      <label class="edit-row" key={key}>
        <span class="edit-label">{label}</span>
        <input
          value={values[key]}
          onInput={(e) => setValues({ ...values, [key]: (e.target as HTMLInputElement).value })}
          placeholder={kind === 'link' ? 'https://' : ''}
        />
        {isManual(kind, k) && (
          <button type="button" class="link-btn small" onClick={() => reset(kind, k)} title="Remove your edit and use the sources again">
            Use sources
          </button>
        )}
        {alts.length > 0 && (
          <span class="alts">
            {alts.map((a) => (
              <span class="alt" title={`From ${sourceLabel(a.source)}`}>
                {sourceLabel(a.source)}: {a.value.length > 40 ? `${a.value.slice(0, 40)}…` : a.value}
              </span>
            ))}
          </span>
        )}
      </label>
    );
  };

  return (
    <form class="edit-form" onSubmit={save}>
      <div class="section-title">Edit details</div>
      <p class="hint">Your edits win over every source. Clear a field to hide it.</p>
      {FIELD_KEYS.map((k) => row('field', k, FIELD_LABEL[k]))}
      {LINK_KEYS.map((k) => row('link', k, LINK_TITLES[k]))}
      <div class="edit-actions">
        <button class="btn primary" type="submit" disabled={busy}>
          Save
        </button>
        <button class="btn" type="button" onClick={onDone}>
          Cancel
        </button>
      </div>
    </form>
  );
}

export function FindOnLinkedIn({ card, act, tabId }: { card: CardView; act: Act; tabId: number | null }) {
  if (card.capture) return null;
  const direct = card.links.linkedin?.url;
  const find = async () => {
    try {
      const opened = await act<Requests['linkedin:find']['res']>('linkedin:find', { email: card.email, tabId: tabId ?? undefined });
      // Chrome only allows this within a few seconds of the click. If it refuses, the toolbar icon still opens it.
      if (opened?.tabId != null) await openPanel(opened.tabId);
    } catch {
      /* act shows its own errors */
    }
  };
  return (
    <div class="find-linkedin">
      <button class="btn" onClick={find}>
        Find on LinkedIn
      </button>
      <span class="hint">{direct ? 'Opens the profile from their ' + sourceLabel(card.links.linkedin!.source).toLowerCase() : "Opens LinkedIn's people search"}</span>
    </div>
  );
}

const X_OPEN_KEY = 'rapporter.xEmbedOpen';

/**
 * X's official profile embed, as an iframe of X's own page (no X code runs in
 * the extension). It works with your X login in this Chrome profile. X's page
 * reports its height to the embedding page; when it does, the frame fits it.
 * When nothing arrives, a hint shows, and the profile link is always there.
 */
function XEmbed({ username }: { username: string }) {
  const [open, setOpen] = useState(() => localStorage.getItem(X_OPEN_KEY) !== 'false');
  const [height, setHeight] = useState(360);
  const [heard, setHeard] = useState(false);
  const [slow, setSlow] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);
  const src = `https://syndication.twitter.com/srv/timeline-profile/screen-name/${encodeURIComponent(username)}?dnt=true&showReplies=false&lang=en&theme=light&hideHeader=true&hideFooter=true&hideBorder=true&maxHeight=480px`;

  useEffect(() => {
    setHeard(false);
    setSlow(false);
    if (!open) return;
    const onMessage = (e: MessageEvent) => {
      if (!frame.current || e.source !== frame.current.contentWindow) return;
      let data: unknown = e.data;
      if (typeof data === 'string') {
        try {
          data = JSON.parse(data);
        } catch {
          return;
        }
      }
      const embed = (data as { 'twttr.embed'?: { method?: string; params?: Array<{ height?: number }> } })?.['twttr.embed'];
      if (!embed) return;
      setHeard(true);
      const h = embed.params?.[0]?.height;
      if (embed.method === 'twttr.private.resize' && typeof h === 'number' && h > 0) setHeight(Math.max(120, Math.min(600, Math.ceil(h))));
    };
    window.addEventListener('message', onMessage);
    const timer = setTimeout(() => setSlow(true), 10000);
    return () => {
      window.removeEventListener('message', onMessage);
      clearTimeout(timer);
    };
  }, [username, open]);

  return (
    <div class="x-embed">
      <details
        open={open}
        onToggle={(e) => {
          const o = (e.target as HTMLDetailsElement).open;
          setOpen(o);
          localStorage.setItem(X_OPEN_KEY, String(o));
        }}
      >
        <summary>Posts on X</summary>
        {open && (
          <iframe
            ref={frame}
            title={`Recent posts by @${username} on X`}
            src={src}
            style={{ height: `${height}px` }}
            referrerpolicy="strict-origin-when-cross-origin"
          />
        )}
        {open && slow && !heard && <p class="hint">Nothing showing? Log in to X in this Chrome profile, or collapse this.</p>}
      </details>
      <a class="small" href={`https://x.com/${username}`} target="_blank" rel="noreferrer noopener">
        @{username} on X ↗
      </a>
    </div>
  );
}

export { XEmbed };

export function Posts({ card, settings }: { card: CardView; settings: Settings }) {
  const showX = settings.sources.x && card.xUsername;
  const bsky = card.blueskyPosts;
  if (!showX && !bsky.length) return null;
  return (
    <section class="section">
      <div class="section-title">Recent posts</div>
      {showX && <XEmbed username={card.xUsername!} />}
      {bsky.length > 0 && (
        <ul class="posts">
          {bsky.map((p) => (
            <li class="post">
              <p>{p.text}</p>
              <a class="small muted" href={p.url} target="_blank" rel="noreferrer noopener">
                Bluesky · {fmtAgo(p.createdAt)}
              </a>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function MsgLine({ label, m }: { label: string; m?: { date: string; subject: string } }) {
  if (!m) return null;
  return (
    <li>
      <span class="muted">{label}</span> {fmtDate(m.date)} <span class="subject" title={m.subject}>— {m.subject}</span>
    </li>
  );
}

export function History({ card, act }: { card: CardView; act: Act }) {
  const h = card.history;
  const latest = (pick: (a: (typeof h.accounts)[number]) => { date: string; subject: string } | undefined, newest = true) =>
    h.accounts
      .map(pick)
      .filter((m): m is { date: string; subject: string } => !!m)
      .sort((a, b) => (newest ? b.date.localeCompare(a.date) : a.date.localeCompare(b.date)))[0];
  const firstApprox = h.accounts.some((a) => a.firstApprox);
  return (
    <section class="section">
      <div class="section-title">
        Email history {h.loading && <span class="spinner" aria-label="Loading" />}
      </div>
      {!h.connected.length && (
        <p class="hint">
          Connect your Gmail account in{' '}
          <a href="#" onClick={(e) => (e.preventDefault(), chrome.runtime.openOptionsPage())}>
            settings
          </a>{' '}
          to see real counts.
        </p>
      )}
      {h.needsReconnect.map((a) => (
        <p class="warn">
          Email history for {a} is paused.{' '}
          <button class="link-btn" onClick={() => act('history:connect', { account: a, interactive: true }).then(() => act('card', { email: card.email, refresh: true }))}>
            Reconnect
          </button>
        </p>
      ))}
      {h.error && <p class="warn">{h.error}</p>}
      {h.total && (
        <>
          <p class="counts">
            <strong>{fmtCount(h.total.threads, h.accounts.some((a) => a.threadsCapped))}</strong> thread{h.total.threads === 1 ? '' : 's'} ·{' '}
            <strong>{fmtCount(h.total.messages, h.accounts.some((a) => a.messagesCapped))}</strong> message{h.total.messages === 1 ? '' : 's'}
          </p>
          {h.accounts.length > 1 && (
            <ul class="per-account small muted">
              {h.accounts.map((a) => (
                <li>
                  {a.account}: {fmtCount(a.threads, a.threadsCapped)} threads, {fmtCount(a.messages, a.messagesCapped)} messages
                </li>
              ))}
            </ul>
          )}
          {h.total.messages > 0 ? (
            <ul class="history-lines">
              <MsgLine label={firstApprox ? 'First (before)' : 'First'} m={latest((a) => a.first, false)} />
              <MsgLine label="Latest" m={latest((a) => a.latest)} />
              <MsgLine label="Last from them" m={latest((a) => a.lastFromThem)} />
              <MsgLine label="Last from you" m={latest((a) => a.lastFromYou)} />
            </ul>
          ) : (
            <p class="hint">No emails with them yet.</p>
          )}
        </>
      )}
      <a class="small" href={h.searchUrl} target="_blank" rel="noreferrer noopener">
        Search Gmail ↗
      </a>
    </section>
  );
}

export function CompanySection({ card }: { card: CardView }) {
  const c = card.company;
  if (!c || (!c.name && !c.description && !c.wikipedia)) return null;
  return (
    <section class="section company">
      <div class="section-title">Company</div>
      <div class="company-row">
        {c.logo && <img class="company-logo" src={c.logo} alt="" referrerpolicy="no-referrer" onError={(e) => ((e.target as HTMLElement).style.display = 'none')} />}
        <div>
          <div class="company-name">{c.name ?? hostOf(c.website ?? c.domain)}</div>
          {c.description && <p class="company-desc">{c.description}</p>}
          <div class="small">
            <a href={c.website ?? `https://${c.domain}`} target="_blank" rel="noreferrer noopener">
              {hostOf(c.website ?? c.domain)}
            </a>
            {c.wikipedia && (
              <>
                {' · '}
                <a href={c.wikipedia} target="_blank" rel="noreferrer noopener">
                  Wikipedia
                </a>
              </>
            )}
            {c.bluesky && (
              <>
                {' · '}
                <a href={c.bluesky} target="_blank" rel="noreferrer noopener">
                  Bluesky
                </a>
              </>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

export function SignatureSection({ card }: { card: CardView }) {
  const s = card.signature;
  if (!s) return null;
  const links = LINK_KEYS.filter((k) => s.links[k]);
  if (!s.title && !s.company && !s.phones.length && !links.length) return null;
  return (
    <section class="section">
      <div class="section-title">From their signature</div>
      <ul class="sig">
        {(s.title || s.company) && <li>{[s.title, s.company].filter(Boolean).join(', ')}</li>}
        {s.phones.map((p) => (
          <li>
            <a href={`tel:${p.replace(/[^\d+]/g, '')}`}>{p}</a>
          </li>
        ))}
        {links.map((k) => (
          <li>
            <a href={s.links[k]} target="_blank" rel="noreferrer noopener">
              {LINK_TITLES[k]}: {s.links[k]!.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '')}
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function BriefSection({ card, settings, act }: { card: CardView; settings: Settings; act: Act }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!settings.ai.enabled) return null;
  const write = async () => {
    setBusy(true);
    setError(null);
    try {
      await act('brief:write', { email: card.email });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section class="section">
      <div class="section-title">AI brief</div>
      {card.brief && (
        <>
          <ul class="brief">
            {card.brief.text
              .split('\n')
              .filter(Boolean)
              .map((l) => (
                <li>{l.replace(/^-\s*/, '')}</li>
              ))}
          </ul>
          <p class="small muted">
            {card.brief.model} · {card.brief.emailsUsed} email{card.brief.emailsUsed === 1 ? '' : 's'} · {fmtDate(card.brief.createdAt)}
          </p>
        </>
      )}
      {error && <p class="warn">{error}</p>}
      <button class="btn" onClick={write} disabled={busy || !settings.ai.model} title={settings.ai.model ? `Runs ${settings.ai.model} on your machine` : 'Pick a model in settings'}>
        {busy ? 'Writing…' : card.brief ? 'Regenerate' : 'Write brief'}
      </button>
      {!settings.ai.model && <p class="hint">Pick a local model in settings.</p>}
    </section>
  );
}

export function Notes({ card, act }: { card: CardView; act: Act }) {
  const [draft, setDraft] = useState('');
  const [editing, setEditing] = useState<number | null>(null);
  const [editText, setEditText] = useState('');
  const add = async (e: Event) => {
    e.preventDefault();
    if (!draft.trim()) return;
    await act('note:add', { email: card.email, text: draft });
    setDraft('');
  };
  return (
    <section class="section notes">
      <div class="section-title">Notes</div>
      <form onSubmit={add}>
        <textarea
          rows={2}
          placeholder="Add a private note…"
          value={draft}
          onInput={(e) => setDraft((e.target as HTMLTextAreaElement).value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) add(e);
          }}
        />
        {draft.trim() && (
          <button class="btn primary small-btn" type="submit">
            Save note
          </button>
        )}
      </form>
      <ul class="note-list">
        {card.notes.map((n) =>
          editing === n.id ? (
            <li class="note">
              <textarea rows={3} value={editText} onInput={(e) => setEditText((e.target as HTMLTextAreaElement).value)} />
              <div>
                <button
                  class="link-btn"
                  onClick={async () => {
                    await act('note:update', { email: card.email, id: n.id, text: editText });
                    setEditing(null);
                  }}
                >
                  Save
                </button>{' '}
                <button class="link-btn" onClick={() => setEditing(null)}>
                  Cancel
                </button>
              </div>
            </li>
          ) : (
            <li class="note">
              <p
                onClick={() => {
                  setEditing(n.id!);
                  setEditText(n.text);
                }}
                title="Click to edit"
              >
                {n.text}
              </p>
              <span class="small muted">
                {fmtDate(n.createdAt)} ·{' '}
                <button
                  class="link-btn small"
                  onClick={() => {
                    if (confirm('Delete this note?')) act('note:delete', { email: card.email, id: n.id });
                  }}
                >
                  Delete
                </button>
              </span>
            </li>
          ),
        )}
      </ul>
    </section>
  );
}

export function Capture({ card, act }: { card: CardView; act: Act }) {
  if (!card.capture) return null;
  return (
    <p class="small muted capture-line">
      LinkedIn profile linked, captured {fmtDate(card.capture.capturedAt)} ·{' '}
      <a href={card.capture.profileUrl} target="_blank" rel="noreferrer noopener">
        Open
      </a>{' '}
      ·{' '}
      <button
        class="link-btn small"
        onClick={() => {
          if (confirm('Delete the saved LinkedIn capture for this contact?')) act('capture:delete', { email: card.email });
        }}
      >
        Delete capture
      </button>
    </p>
  );
}

const STATUS_TEXT: Record<string, string> = {
  loading: 'looking up…',
  error: 'failed',
  'needs-permission': 'needs access',
};

export function SourceStatus({ card }: { card: CardView }) {
  const entries = Object.entries(card.sources).filter(([, v]) => v && v.status !== 'off');
  if (!entries.length) return null;
  return (
    <p class="source-status small muted">
      {entries.map(([id, v], i) => (
        <span class={`src src-${v!.status}`} title={v!.error ?? ''}>
          {i > 0 ? ' · ' : ''}
          {sourceLabel(id)}
          {v!.status === 'done' ? ' ✓' : v!.status === 'empty' ? ' –' : STATUS_TEXT[v!.status] ? ` ${STATUS_TEXT[v!.status]}` : ''}
        </span>
      ))}
    </p>
  );
}
