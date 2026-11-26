import { useEffect, useState } from 'preact/hooks';
import type { WorkerClient } from '../../shared/client';
import type { ContactSummary } from '../../shared/messages';
import type { LinkedInContext, LinkedInFields } from '../../shared/types';

const FIELDS: Array<[keyof LinkedInFields, string]> = [
  ['name', 'Name'],
  ['headline', 'Headline'],
  ['title', 'Current title'],
  ['company', 'Company'],
  ['location', 'Location'],
];

/**
 * Shown while a LinkedIn profile tab is active. Everything happens here in the
 * side panel; nothing is added to LinkedIn's page.
 */
export function LinkedInPanel({ ctx, tabId, client }: { ctx: LinkedInContext; tabId: number; client: WorkerClient }) {
  const [fields, setFields] = useState<LinkedInFields>(ctx.fields ?? {});
  const [target, setTarget] = useState<string>(ctx.findFor ?? '');
  const [query, setQuery] = useState('');
  const [matches, setMatches] = useState<ContactSummary[]>([]);
  const [saving, setSaving] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setFields(ctx.fields ?? {});
    setDone(null);
    setError(null);
  }, [ctx.profileUrl, JSON.stringify(ctx.fields)]);
  useEffect(() => setTarget(ctx.findFor ?? ''), [ctx.findFor]);

  useEffect(() => {
    let live = true;
    client.request('contacts:search', { query }).then((m) => live && setMatches(m)).catch(() => {});
    return () => {
      live = false;
    };
  }, [query]);

  if (!ctx.profileUrl || !ctx.fields) {
    return (
      <div class="empty">
        <p>Open someone's LinkedIn profile to link it to a contact.</p>
        {ctx.findFor && <p class="hint">Pick the right person for {ctx.findFor} from the search results.</p>}
      </div>
    );
  }

  const save = async (email: string) => {
    setSaving(true);
    setError(null);
    try {
      await client.request('linkedin:link', { tabId, email, fields, profileUrl: ctx.profileUrl! });
      setDone(email);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const preview = (
    <div class="capture-preview">
      <div class="header">
        {fields.photoUrl ? <img class="photo" src={fields.photoUrl} alt="" referrerpolicy="no-referrer" /> : <div class="photo photo-initials">in</div>}
        <div class="who">
          <div class="name">{fields.name}</div>
          <div class="small muted">{ctx.profileUrl.replace('https://www.', '')}</div>
        </div>
      </div>
      <p class="hint">This is what will be saved. Fix anything LinkedIn's page didn't show right.</p>
      {FIELDS.map(([k, label]) => (
        <label class="edit-row">
          <span class="edit-label">{label}</span>
          <input value={(fields[k] as string) ?? ''} onInput={(e) => setFields({ ...fields, [k]: (e.target as HTMLInputElement).value })} />
        </label>
      ))}
      {!fields.photoUrl && <p class="hint">No photo found on the page.</p>}
    </div>
  );

  if (done || (ctx.linkedTo && !ctx.findFor)) {
    const who = done ?? ctx.linkedTo;
    return (
      <div class="linkedin-panel">
        <div class="notice ok">
          {done ? 'Saved. ' : ''}This profile is linked to <strong>{who}</strong>.
          {ctx.autoUpdated && !done && ' Its saved copy was just updated.'}
        </div>
        <details>
          <summary>Re-save or link to someone else</summary>
          {preview}
          <ContactPicker matches={matches} query={query} setQuery={setQuery} target={target} setTarget={setTarget} />
          <button class="btn primary" disabled={saving || !target} onClick={() => save(target)}>
            Save to {target || '…'}
          </button>
        </details>
        {error && <p class="warn">{error}</p>}
      </div>
    );
  }

  if (ctx.findFor) {
    return (
      <div class="linkedin-panel">
        <div class="prompt">
          Link this profile to <strong>{ctx.findFor}</strong>?
        </div>
        {preview}
        <div class="edit-actions">
          <button class="btn primary" disabled={saving} onClick={() => save(ctx.findFor!)}>
            {saving ? 'Saving…' : 'Yes, link it'}
          </button>
          <button class="btn" onClick={() => client.request('linkedin:dismiss', { tabId })}>
            Not this person
          </button>
        </div>
        {error && <p class="warn">{error}</p>}
      </div>
    );
  }

  return (
    <div class="linkedin-panel">
      <div class="prompt">Save to a contact</div>
      {preview}
      <ContactPicker matches={matches} query={query} setQuery={setQuery} target={target} setTarget={setTarget} />
      <button class="btn primary" disabled={saving || !target} onClick={() => save(target)}>
        {saving ? 'Saving…' : `Save to ${target || '…'}`}
      </button>
      {error && <p class="warn">{error}</p>}
    </div>
  );
}

function ContactPicker(props: {
  matches: ContactSummary[];
  query: string;
  setQuery: (q: string) => void;
  target: string;
  setTarget: (t: string) => void;
}) {
  return (
    <div class="picker">
      <label class="edit-row">
        <span class="edit-label">Email address</span>
        <input
          type="email"
          list="rapporter-contacts"
          placeholder="jane@acme.com"
          value={props.target}
          onInput={(e) => {
            const v = (e.target as HTMLInputElement).value;
            props.setTarget(v.trim().toLowerCase());
            props.setQuery(v);
          }}
        />
      </label>
      <datalist id="rapporter-contacts">
        {props.matches.map((m) => (
          <option value={m.email}>{m.name ?? ''}</option>
        ))}
      </datalist>
    </div>
  );
}
