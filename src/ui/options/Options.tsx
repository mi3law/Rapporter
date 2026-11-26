import { useEffect, useMemo, useState } from 'preact/hooks';
import { WorkerClient } from '../../shared/client';
import { DEFAULT_AUTOMATED_PATTERNS, normalizeEmail } from '../../shared/email';
import type { Requests } from '../../shared/messages';
import type { Feature } from '../../shared/origins';
import { missingAccess, releaseFeatureAccess, requestFeatureAccess } from '../../shared/permissions';
import { LOOKUP_SOURCES, loadSettings, onSettingsChanged, updateSettings, type LookupSource, type Settings } from '../../shared/settings';
import { XEmbed } from '../panel/Card';

function Toggle({ checked, onChange, label, id }: { checked: boolean; onChange: (v: boolean) => void; label: string; id: string }) {
  return (
    <label class="toggle" for={id}>
      <input id={id} type="checkbox" checked={checked} onChange={(e) => onChange((e.target as HTMLInputElement).checked)} />
      <span class="track" aria-hidden="true" />
      <span class="toggle-label">{label}</span>
    </label>
  );
}

function Section({ title, children, id }: { title: string; children: preact.ComponentChildren; id?: string }) {
  return (
    <section class="opt-section" id={id}>
      <h2>{title}</h2>
      {children}
    </section>
  );
}

const FEATURE_LABEL: Record<string, string> = {
  gravatar: 'Gravatar',
  github: 'GitHub',
  bluesky: 'Bluesky',
  wikidata: 'Wikidata',
  website: 'Company website',
  linkedin: 'LinkedIn capture',
  ollama: 'Ollama',
};

export function Options() {
  const client = useMemo(() => new WorkerClient(), []);
  const [s, setS] = useState<Settings | null>(null);
  const [missing, setMissing] = useState<Feature[]>([]);
  const [flash, setFlash] = useState<{ text: string; kind: 'ok' | 'warn' } | null>(null);
  const [models, setModels] = useState<Requests['ollama:models']['res'] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [alias, setAlias] = useState('');
  const [importMode, setImportMode] = useState<'merge' | 'replace'>('merge');
  const [testX, setTestX] = useState(false);
  const redirect = chrome.identity.getRedirectURL();

  useEffect(() => {
    loadSettings().then(setS);
    return onSettingsChanged(setS);
  }, []);
  useEffect(() => {
    if (s) missingAccess(s).then(setMissing);
  }, [s]);
  useEffect(() => {
    if (s?.ai.enabled) refreshModels(s);
  }, [s?.ai.enabled, s?.ai.baseUrl]);

  const say = (text: string, kind: 'ok' | 'warn' = 'ok') => {
    setFlash({ text, kind });
    setTimeout(() => setFlash((f) => (f?.text === text ? null : f)), 6000);
  };

  if (!s) return <div class="opt-page">Loading…</div>;

  /**
   * Apply a change to the settings as stored right now (not this page's copy),
   * so addresses or connections the worker saved meanwhile aren't lost.
   */
  const patch = async (fn: (n: Settings) => void) => {
    const next = await updateSettings(fn);
    setS(next);
    return next;
  };

  /** Switch a feature on (asking Chrome first) or off (giving the access back). */
  const setFeature = async (feature: Feature, on: boolean, fn: (n: Settings) => void, label: string) => {
    if (on) {
      const preview = structuredClone(s);
      fn(preview);
      const ok = await requestFeatureAccess([feature], preview);
      if (!ok) {
        say(`Chrome didn't grant access, so ${label} stays off.`, 'warn');
        return;
      }
    }
    const next = await patch(fn);
    if (!on) await releaseFeatureAccess(feature, next);
    if (feature === 'linkedin') await client.request('linkedin:sync', {}).catch(() => {});
    setMissing(await missingAccess(next));
  };

  async function refreshModels(cur: Settings) {
    setModels(null);
    try {
      const m = await client.request('ollama:models', { baseUrl: cur.ai.baseUrl });
      setModels(m);
      if (m.ok && m.models.length && !m.models.includes(cur.ai.model)) {
        await updateSettings((n) => void (n.ai.model = m.models[0]));
      }
    } catch (e) {
      setModels({ ok: false, models: [], hiddenCloud: 0, error: (e as Error).message });
    }
  }

  const grantAll = async () => {
    const ok = await requestFeatureAccess(missing, s);
    if (ok) {
      await client.request('linkedin:sync', {});
      setMissing(await missingAccess(s));
      say('Access granted.');
    } else say("Chrome didn't grant access.", 'warn');
  };

  const connect = async (account: string) => {
    setBusy(`connect:${account}`);
    try {
      await client.request('history:connect', { account, interactive: true });
      say(`Connected ${account}.`);
    } catch (e) {
      say((e as Error).message, 'warn');
    } finally {
      setBusy(null);
    }
  };

  const exportAll = async () => {
    const json = await client.request('data:export', {});
    const blob = new Blob([json], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `rapporter-export-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  };

  const importFile = async (file: File) => {
    try {
      const json = await file.text();
      if (importMode === 'replace' && !confirm('Replace all your Rapporter data with this file? This cannot be undone.')) return;
      const res = await client.request('data:import', { json, mode: importMode });
      say(`Imported ${res.contacts} contact${res.contacts === 1 ? '' : 's'}.`);
    } catch (e) {
      say((e as Error).message, 'warn');
    }
  };

  const accounts = Array.from(new Set([...s.myAddresses, ...s.connectedAccounts]));

  return (
    <div class="opt-page">
      <header class="opt-header">
        <h1>Rapporter</h1>
        <p class="muted">Contact cards for Gmail, in Chrome's side panel. Everything Rapporter learns stays in this browser.</p>
      </header>

      {flash && <div class={`flash ${flash.kind}`}>{flash.text}</div>}

      {missing.length > 0 && (
        <div class="callout">
          <strong>{missing.map((m) => FEATURE_LABEL[m] ?? m).join(', ')}</strong> {missing.length === 1 ? 'is' : 'are'} switched on but
          Chrome hasn't approved {missing.length === 1 ? 'its' : 'their'} access yet.{' '}
          <button class="btn primary" onClick={grantAll}>
            Allow
          </button>
        </div>
      )}

      <Section title="Your accounts" id="accounts">
        <p class="hint">Gmail addresses Rapporter has seen you use. They're recognised as you on threads, and each can be connected for email history.</p>
        {!accounts.length && <p class="hint">None yet. Open Gmail in this Chrome profile and they'll appear here.</p>}
        <ul class="acct-list">
          {accounts.map((a) => {
            const connected = s.connectedAccounts.includes(a);
            return (
              <li>
                <span class="acct">{a}</span>
                {connected ? (
                  <>
                    <span class="pill ok">Email history connected</span>
                    <button class="link-btn" onClick={() => client.request('history:disconnect', { account: a })}>
                      Disconnect
                    </button>
                  </>
                ) : (
                  <button class="btn" disabled={!s.googleClientId || busy === `connect:${a}`} onClick={() => connect(a)} title={s.googleClientId ? '' : 'Add your login client ID first'}>
                    {busy === `connect:${a}` ? 'Connecting…' : 'Connect'}
                  </button>
                )}
                {!connected && s.myAddresses.includes(a) && (
                  <button class="link-btn muted" onClick={() => patch((n) => void (n.myAddresses = n.myAddresses.filter((x) => x !== a)))}>
                    Forget
                  </button>
                )}
              </li>
            );
          })}
        </ul>
        <div class="row">
          <input
            type="email"
            placeholder="Another address that's you (an alias)"
            value={alias}
            onInput={(e) => setAlias((e.target as HTMLInputElement).value)}
          />
          <button
            class="btn"
            onClick={() => {
              const e = normalizeEmail(alias);
              if (!e) return say('That is not an email address.', 'warn');
              patch((n) => {
                if (!n.extraAddresses.includes(e)) n.extraAddresses.push(e);
              });
              setAlias('');
            }}
          >
            Add
          </button>
        </div>
        {s.extraAddresses.length > 0 && (
          <ul class="chips">
            {s.extraAddresses.map((a) => (
              <li>
                {a}{' '}
                <button class="link-btn" title="Remove" onClick={() => patch((n) => void (n.extraAddresses = n.extraAddresses.filter((x) => x !== a)))}>
                  ×
                </button>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="Google login client" id="google">
        <p class="hint">Email history needs a login client you create once in your own Google Cloud project. It stays private to you in Testing mode and needs no Google review.</p>
        <label class="field">
          <span>Client ID</span>
          <input
            value={s.googleClientId}
            placeholder="1234567890-abc123.apps.googleusercontent.com"
            onChange={(e) => patch((n) => void (n.googleClientId = (e.target as HTMLInputElement).value.trim()))}
          />
        </label>
        <label class="field">
          <span>Redirect URL to register</span>
          <div class="row">
            <input readOnly value={redirect} onFocus={(e) => (e.target as HTMLInputElement).select()} />
            <button class="btn" onClick={() => navigator.clipboard.writeText(redirect).then(() => say('Copied.'))}>
              Copy
            </button>
          </div>
        </label>
        <details class="steps">
          <summary>Setup steps (about 5 minutes)</summary>
          <ol>
            <li>
              In the <a href="https://console.cloud.google.com/projectcreate" target="_blank" rel="noreferrer">Google Cloud console</a>, create a project
              (any name).
            </li>
            <li>
              Open <a href="https://console.cloud.google.com/apis/library/gmail.googleapis.com" target="_blank" rel="noreferrer">Gmail API</a> and click
              Enable.
            </li>
            <li>
              Under <em>Google Auth Platform → Branding / Audience</em> (the OAuth consent screen), choose <strong>External</strong>, keep it in{' '}
              <strong>Testing</strong>, and add each of your Gmail addresses as a <strong>test user</strong>.
            </li>
            <li>
              Under <em>Data access</em>, add the scope <code>https://www.googleapis.com/auth/gmail.readonly</code>.
            </li>
            <li>
              Under <em>Clients</em>, create an OAuth client of type <strong>Web application</strong>. Add the redirect URL above as an{' '}
              <em>Authorized redirect URI</em>.
            </li>
            <li>Paste the client ID above, then click Connect next to each account.</li>
          </ol>
          <p class="hint">
            Workspace accounts: if your admin blocks unverified apps, that account can't connect; the rest of the card still works.
          </p>
        </details>
      </Section>

      <Section title="Sources" id="sources">
        <p class="hint">Each lookup below sends only what its line says. Gmail's page, LinkedIn capture and Ollama send nothing to anyone else.</p>
        {LOOKUP_SOURCES.map((src) => (
          <div class="source-row">
            <Toggle
              id={`src-${src.id}`}
              label={src.label}
              checked={s.sources[src.id]}
              onChange={(on) => setFeature(src.id as Feature, on, (n) => void (n.sources[src.id as LookupSource] = on), src.label)}
            />
            <p class="sends">{src.sends}</p>
            {src.id === 'x' && s.sources.x && (
              <details class="x-test" open={testX} onToggle={(e) => setTestX((e.target as HTMLDetailsElement).open)}>
                <summary>Test the X embed</summary>
                <p class="hint">Uses your X login in this Chrome profile. If no posts appear, contact cards show a link to the X profile instead.</p>
                {testX && <XEmbed username="X" />}
              </details>
            )}
          </div>
        ))}
        <label class="field">
          <span>GitHub token (optional)</span>
          <input
            type="password"
            autoComplete="off"
            placeholder="A fine-grained token with no extra permissions"
            value={s.githubToken}
            onChange={(e) => patch((n) => void (n.githubToken = (e.target as HTMLInputElement).value.trim()))}
          />
          <small class="hint">
            Raises GitHub's limit from 10 to 30 searches a minute.{' '}
            <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noreferrer">
              Create one
            </a>{' '}
            with public read-only access.
          </small>
        </label>
      </Section>

      <Section title="LinkedIn capture" id="linkedin">
        <p class="hint">
          Rapporter never loads LinkedIn pages or searches on its own. With capture on, it reads profile pages you open yourself, asks in the side panel before
          linking one to a contact, and keeps a copy of the photo. Chrome will ask to approve access to linkedin.com.
        </p>
        <Toggle id="li-capture" label="Capture profiles I open" checked={s.linkedinCapture} onChange={(on) => setFeature('linkedin', on, (n) => void (n.linkedinCapture = on), 'LinkedIn capture')} />
        <div class={`sub ${s.linkedinCapture ? '' : 'disabled'}`}>
          <Toggle
            id="li-update"
            label="Update linked contacts when I visit their profile"
            checked={s.linkedinAutoUpdate}
            onChange={(on) => patch((n) => void (n.linkedinAutoUpdate = on))}
          />
        </div>
      </Section>

      <Section title="AI brief" id="ai">
        <p class="hint">
          A local Ollama model can write a short brief about a contact when you click Write brief. It talks only to Ollama on your machine; cloud models are
          hidden.
        </p>
        <Toggle id="ai-on" label="Use my local Ollama" checked={s.ai.enabled} onChange={(on) => setFeature('ollama', on, (n) => void (n.ai.enabled = on), 'the AI brief')} />
        {s.ai.enabled && (
          <div class="sub">
            <div class="ollama-status">
              {!models && <span class="muted">Looking for Ollama…</span>}
              {models?.ok && models.models.length > 0 && (
                <span class="pill ok">
                  Ollama found · {models.models.length} local model{models.models.length === 1 ? '' : 's'}
                  {models.hiddenCloud ? ` (${models.hiddenCloud} cloud hidden)` : ''}
                </span>
              )}
              {models?.error && <p class="warn">{models.error}</p>}
              {models?.fix && <p class="hint fix">{models.fix}</p>}
              <button class="link-btn" onClick={() => refreshModels(s)}>
                Test again
              </button>
            </div>
            <label class="field">
              <span>Model</span>
              <select value={s.ai.model} disabled={!models?.models.length} onChange={(e) => patch((n) => void (n.ai.model = (e.target as HTMLSelectElement).value))}>
                {!s.ai.model && <option value="">Pick a model</option>}
                {(models?.models ?? (s.ai.model ? [s.ai.model] : [])).map((m) => (
                  <option value={m}>{m}</option>
                ))}
              </select>
            </label>
            <label class="field narrow">
              <span>Emails to include (0–50)</span>
              <input
                type="number"
                min={0}
                max={50}
                value={s.ai.emailCount}
                onChange={(e) => patch((n) => void (n.ai.emailCount = Math.max(0, Math.min(50, Number((e.target as HTMLInputElement).value) || 0))))}
              />
            </label>
            <label class="field">
              <span>Ollama address</span>
              <input
                value={s.ai.baseUrl}
                onChange={async (e) => {
                  const url = (e.target as HTMLInputElement).value.trim() || 'http://localhost:11434';
                  const preview = structuredClone(s);
                  preview.ai.baseUrl = url;
                  if (await requestFeatureAccess(['ollama'], preview)) await patch((n) => void (n.ai.baseUrl = url));
                  else say("Chrome didn't grant access to that address.", 'warn');
                }}
              />
            </label>
          </div>
        )}
      </Section>

      <Section title="Automated senders" id="automated">
        <p class="hint">Addresses matching these patterns are skipped unless you pick them. One per line; * matches anything.</p>
        <textarea
          rows={6}
          class="mono"
          value={s.automatedPatterns.join('\n')}
          onChange={(e) =>
            patch(
              (n) =>
                void (n.automatedPatterns = (e.target as HTMLTextAreaElement).value
                  .split('\n')
                  .map((x) => x.trim())
                  .filter(Boolean)),
            )
          }
        />
        <button class="link-btn" onClick={() => patch((n) => void (n.automatedPatterns = DEFAULT_AUTOMATED_PATTERNS))}>
          Reset to defaults
        </button>
      </Section>

      <Section title="Cache" id="cache">
        <label class="field narrow">
          <span>Keep lookup results for (days)</span>
          <input
            type="number"
            min={1}
            max={365}
            value={s.cacheDays}
            onChange={(e) => patch((n) => void (n.cacheDays = Math.max(1, Math.min(365, Number((e.target as HTMLInputElement).value) || 30))))}
          />
        </label>
        <button
          class="btn"
          onClick={async () => {
            await client.request('cache:clear', {});
            say('Cache cleared. Cards will look everything up again.');
          }}
        >
          Clear cache
        </button>
      </Section>

      <Section title="Your data" id="data">
        <p class="hint">Everything lives in this Chrome profile and nothing syncs. An export is your backup (it leaves out your GitHub token).</p>
        <div class="row wrap">
          <button class="btn" onClick={exportAll}>
            Export all (JSON)
          </button>
          <label class="btn file-btn">
            Import…
            <input
              type="file"
              accept="application/json,.json"
              onChange={(e) => {
                const f = (e.target as HTMLInputElement).files?.[0];
                if (f) importFile(f);
                (e.target as HTMLInputElement).value = '';
              }}
            />
          </label>
          <select value={importMode} onChange={(e) => setImportMode((e.target as HTMLSelectElement).value as 'merge' | 'replace')}>
            <option value="merge">Merge with what's here</option>
            <option value="replace">Replace what's here</option>
          </select>
        </div>
        <button
          class="btn danger"
          onClick={async () => {
            if (!confirm('Delete all contacts, notes, captures, history, briefs and settings? This cannot be undone.')) return;
            await client.request('data:deleteAll', {});
            say('Everything was deleted.');
          }}
        >
          Delete everything
        </button>
      </Section>

      <footer class="opt-footer muted small">
        Extension ID <code>{chrome.runtime.id}</code> · Rapporter {chrome.runtime.getManifest().version}
      </footer>
    </div>
  );
}
