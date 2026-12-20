import { useState, type FormEvent } from 'react';
import { AlertCircle, ChevronDown, Globe, LoaderCircle, Network, PlugZap } from 'lucide-react';
import type { IndexerDto, IndexerInput, IndexerKind } from '../../../shared/types';
import { api, getErrorMessage } from '../api';
import { parseCategoryList } from '../format';
import { Modal } from './Modal';
import { Switch } from './Switch';

type ManualIndexerKind = Exclude<IndexerKind, 'prowlarr'>;

const JACKETT_API_PATH = '/api/v2.0/indexers/all/results/torznab/api';

interface IndexerModalProps {
  indexer: IndexerDto | null;
  initialKind?: ManualIndexerKind;
  onClose: () => void;
  onSaved: (indexer: IndexerDto, created: boolean) => void;
}

interface TestResult {
  ok: boolean;
  message: string;
}

export function IndexerModal({ indexer, initialKind = 'torznab', onClose, onSaved }: IndexerModalProps) {
  const editing = Boolean(indexer);
  const startKind: ManualIndexerKind = indexer && indexer.kind !== 'prowlarr' ? indexer.kind : initialKind;
  const [kind, setKind] = useState<ManualIndexerKind>(startKind);
  const [name, setName] = useState(indexer?.name ?? '');
  const [baseUrl, setBaseUrl] = useState(indexer?.baseUrl ?? '');
  const [apiKey, setApiKey] = useState('');
  const [apiPath, setApiPath] = useState(indexer?.apiPath ?? '/api');
  const [categories, setCategories] = useState((indexer?.categories ?? []).join(', '));
  const [feedQuery, setFeedQuery] = useState(indexer?.feedQuery ?? '');
  const [enabled, setEnabled] = useState(indexer?.enabled ?? true);
  const [advancedOpen, setAdvancedOpen] = useState(
    Boolean(indexer && ((indexer.kind === 'torznab' && indexer.apiPath !== '/api') || indexer.categories.length > 0 || indexer.feedQuery)),
  );
  const [error, setError] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<TestResult | null>(null);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);

  const busy = testing || saving;

  function clearFeedback() {
    setError(null);
    setTestResult(null);
  }

  function buildPayload(): IndexerInput | null {
    if (!name.trim()) {
      setError('Give this indexer a name.');
      return null;
    }
    if (!baseUrl.trim()) {
      setError(kind === 'jackett' ? 'Enter the Jackett URL.' : 'Enter the indexer URL.');
      return null;
    }
    if (!editing && !apiKey.trim()) {
      setError('Enter the API key for this indexer.');
      return null;
    }
    const parsed = parseCategoryList(categories);
    if (parsed.error) {
      setError(parsed.error);
      return null;
    }
    return {
      name: name.trim(),
      kind,
      baseUrl: baseUrl.trim(),
      apiPath: kind === 'jackett' ? JACKETT_API_PATH : apiPath.trim() || '/api',
      apiKey: apiKey.trim() || undefined,
      categories: parsed.categories,
      feedQuery: feedQuery.trim(),
      enabled,
    };
  }

  async function handleTest() {
    clearFeedback();
    const payload = buildPayload();
    if (!payload) return;
    setTesting(true);
    try {
      const result = await api.indexers.testInput(payload, indexer?.id);
      setTestResult({ ok: true, message: result.message ?? 'Connection works.' });
    } catch (caught) {
      setTestResult({ ok: false, message: getErrorMessage(caught) });
    } finally {
      setTesting(false);
    }
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    clearFeedback();
    const payload = buildPayload();
    if (!payload) return;
    setSaving(true);
    try {
      const saved = indexer ? await api.indexers.update(indexer.id, payload) : await api.indexers.create(payload);
      onSaved(saved, !indexer);
    } catch (caught) {
      setError(getErrorMessage(caught));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      eyebrow={editing ? 'Indexer settings' : 'New indexer'}
      title={editing ? `Edit ${indexer?.name}` : 'Add an indexer'}
      description="Connect through the Torznab API with your own API key. Keys stay on this machine and are never shown again."
      busy={saving}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-secondary" onClick={() => void handleTest()} disabled={busy}>
            {testing ? <LoaderCircle size={16} className="spin" /> : <PlugZap size={16} />}
            {testing ? 'Testing…' : 'Test connection'}
          </button>
          <div className="foot-right">
            <button type="button" className="btn btn-ghost" onClick={onClose} disabled={saving}>
              Cancel
            </button>
            <button type="submit" form="indexer-form" className="btn btn-primary" disabled={busy}>
              {saving ? <LoaderCircle size={16} className="spin" /> : null}
              {saving ? 'Saving…' : editing ? 'Save changes' : kind === 'jackett' ? 'Add Jackett' : 'Add indexer'}
            </button>
          </div>
        </>
      }
    >
      <form id="indexer-form" className="form-stack" onSubmit={(event) => void handleSubmit(event)} noValidate>
        {error ? (
          <div className="form-error" role="alert">
            <AlertCircle size={17} />
            <span>{error}</span>
          </div>
        ) : null}

        <div className="field">
          <span className="field-label">Type</span>
          <div className="kind-picker" role="radiogroup" aria-label="Indexer type">
            <button
              type="button"
              role="radio"
              aria-checked={kind === 'torznab'}
              className={`kind-option ${kind === 'torznab' ? 'is-selected' : ''}`}
              onClick={() => {
                setKind('torznab');
                clearFeedback();
              }}
              disabled={editing}
            >
              <span className="kind-option-icon">
                <Globe size={19} />
              </span>
              <span className="kind-option-text">
                <strong>Torznab indexer</strong>
                <small>One torrent indexer with its API URL and key.</small>
              </span>
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={kind === 'jackett'}
              className={`kind-option ${kind === 'jackett' ? 'is-selected' : ''}`}
              onClick={() => {
                setKind('jackett');
                clearFeedback();
              }}
              disabled={editing}
            >
              <span className="kind-option-icon">
                <Network size={19} />
              </span>
              <span className="kind-option-text">
                <strong>Jackett proxy</strong>
                <small>Search all of Jackett’s indexers with one API key.</small>
              </span>
            </button>
          </div>
        </div>

        {kind === 'jackett' ? (
          <div className="note">
            <Network size={17} aria-hidden="true" />
            <p>
              Jackett is a search proxy, not a download client. Torrent Wire uses its Torznab API for all Jackett indexers. Sends still go to
              qBittorrent or Transmission.
            </p>
          </div>
        ) : null}

        <label className="field">
          <span className="field-label">Name</span>
          <input
            className="input"
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              clearFeedback();
            }}
            placeholder={kind === 'jackett' ? 'e.g. Jackett' : 'e.g. 1337x'}
            maxLength={80}
            autoFocus
            disabled={saving}
          />
        </label>

        <div className="field-grid">
          <label className="field">
            <span className="field-label">{kind === 'jackett' ? 'Jackett URL' : 'Indexer URL'}</span>
            <input
              className="input"
              value={baseUrl}
              onChange={(event) => {
                setBaseUrl(event.target.value);
                clearFeedback();
              }}
              placeholder={kind === 'jackett' ? 'http://localhost:9117' : 'https://indexer.example'}
              inputMode="url"
              autoComplete="off"
              spellCheck={false}
              disabled={saving}
            />
            <span className="field-help">
              {kind === 'jackett'
                ? 'Base URL of your Jackett instance. The all-indexers Torznab path is added for you.'
                : 'Base URL of the indexer. /api is added for you.'}
            </span>
          </label>

          <label className="field">
            <span className="field-label">
              API key
              {editing && indexer?.apiKeyHint ? <span className="field-saved">Saved {indexer.apiKeyHint}</span> : null}
            </span>
            <input
              className="input"
              type="password"
              value={apiKey}
              onChange={(event) => {
                setApiKey(event.target.value);
                clearFeedback();
              }}
              placeholder={editing ? 'Leave blank to keep the saved key' : 'Paste your API key'}
              autoComplete="new-password"
              spellCheck={false}
              disabled={saving}
            />
            <span className="field-help">{editing ? 'Only enter a key if you want to replace the saved one.' : 'Stored encrypted on this machine.'}</span>
          </label>
        </div>

        <div className="disclosure-wrap">
          <button
            type="button"
            className={`disclosure ${advancedOpen ? 'is-open' : ''}`}
            aria-expanded={advancedOpen}
            onClick={() => setAdvancedOpen((open) => !open)}
          >
            <ChevronDown size={16} aria-hidden="true" />
            Advanced options
            <span className="disclosure-hint">API path, categories, feed query</span>
          </button>
          {advancedOpen ? (
            <div className="advanced-panel">
              <div className="field-grid">
                {kind === 'torznab' ? (
                  <label className="field">
                    <span className="field-label">API path</span>
                    <input
                      className="input mono-input"
                      value={apiPath}
                      onChange={(event) => {
                        setApiPath(event.target.value);
                        clearFeedback();
                      }}
                      placeholder="/api"
                      spellCheck={false}
                      disabled={saving}
                    />
                    <span className="field-help">Usually /api. Change it only if your indexer uses another path.</span>
                  </label>
                ) : (
                  <div className="field">
                    <span className="field-label">API path</span>
                    <div className="static-value mono-input">{JACKETT_API_PATH}</div>
                    <span className="field-help">Jackett exposes all indexers through this Torznab path.</span>
                  </div>
                )}
                <label className="field">
                  <span className="field-label">Categories</span>
                  <input
                    className="input mono-input"
                    value={categories}
                    onChange={(event) => {
                      setCategories(event.target.value);
                      clearFeedback();
                    }}
                    placeholder="All categories"
                    spellCheck={false}
                    disabled={saving}
                  />
                  <span className="field-help">Optional Torznab IDs, separated by commas: 2000, 5000, 7000.</span>
                </label>
              </div>
              <label className="field">
                <span className="field-label">Feed query</span>
                <input
                  className="input"
                  value={feedQuery}
                  onChange={(event) => {
                    setFeedQuery(event.target.value);
                    clearFeedback();
                  }}
                  placeholder="Leave blank for the indexer’s latest releases"
                  maxLength={200}
                  disabled={saving}
                />
                <span className="field-help">Some indexers need a query even for a feed, for example a category name. Live searches ignore this field.</span>
              </label>
            </div>
          ) : null}
        </div>

        <div className="switch-row">
          <div>
            <strong>Enabled</strong>
            <small>Include this indexer in the 5-minute feed and in searches.</small>
          </div>
          <Switch checked={enabled} onChange={setEnabled} label="Enable indexer" disabled={saving} />
        </div>

        {testResult ? (
          <div className={`inline-result ${testResult.ok ? 'is-ok' : 'is-bad'}`} role="status">
            {testResult.ok ? <span className="status-dot ok" aria-hidden="true" /> : <AlertCircle size={16} aria-hidden="true" />}
            <span>{testResult.message}</span>
          </div>
        ) : null}
      </form>
    </Modal>
  );
}
