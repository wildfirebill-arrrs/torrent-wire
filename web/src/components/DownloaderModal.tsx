import { useState, type FormEvent } from 'react';
import { AlertCircle, Download, LoaderCircle, Network, PlugZap, RefreshCw, Server } from 'lucide-react';
import { CATEGORY_BUCKETS } from '../../../shared/categories';
import type { DownloaderDto, DownloaderInput, DownloaderType, IndexerDto, QuiInstanceDto } from '../../../shared/types';
import { api, getErrorMessage } from '../api';
import { Modal } from './Modal';
import { Switch } from './Switch';

interface DownloaderModalProps {
  downloader: DownloaderDto | null;
  initialType?: DownloaderType;
  indexers: IndexerDto[];
  onClose: () => void;
  onSaved: (downloader: DownloaderDto, created: boolean) => void;
}

function cleanDefaults(source: Record<string, string>): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(source)) {
    const category = value.trim();
    if (category) result[key] = category;
  }
  return result;
}

interface TestResult {
  ok: boolean;
  message: string;
}

const CLIENT_COPY: Record<DownloaderType, { name: string; urlHint: string; urlNote: string; loginNote: string }> = {
  qbittorrent: {
    name: 'qBittorrent',
    urlHint: 'http://localhost:8080',
    urlNote: '/api/v2 is added for you.',
    loginNote: 'From Tools › Options › Web UI. Leave both blank if authentication is off for localhost.',
  },
  transmission: {
    name: 'Transmission',
    urlHint: 'http://localhost:9091',
    urlNote: '/transmission/rpc is added for you.',
    loginNote: 'From settings.json (rpc-username and rpc-password). Leave both blank if RPC authentication is off.',
  },
  qui: {
    name: 'qui',
    urlHint: 'http://localhost:7476',
    urlNote: '/api is added for you.',
    loginNote: 'Create a key in qui under Settings › API keys. Give it Instances: read and Torrents: read/write.',
  },
};

export function DownloaderModal({ downloader, initialType = 'qbittorrent', indexers, onClose, onSaved }: DownloaderModalProps) {
  const editing = Boolean(downloader);
  const [type, setType] = useState<DownloaderType>(downloader?.type ?? initialType);
  const [name, setName] = useState(downloader?.name ?? CLIENT_COPY[initialType].name);
  const [url, setUrl] = useState(downloader?.url ?? '');
  const [username, setUsername] = useState(downloader?.username ?? '');
  const [password, setPassword] = useState('');
  const [quiInstanceId, setQuiInstanceId] = useState<number | null>(downloader?.quiInstanceId ?? null);
  const [quiInstanceName, setQuiInstanceName] = useState(downloader?.quiInstanceName ?? '');
  const [quiInstances, setQuiInstances] = useState<QuiInstanceDto[]>([]);
  const [quiInstancesLoaded, setQuiInstancesLoaded] = useState(false);
  const [loadingInstances, setLoadingInstances] = useState(false);
  const [category, setCategory] = useState(downloader?.category ?? '');
  const [defaultsByIndexer, setDefaultsByIndexer] = useState<Record<string, string>>(() => ({ ...(downloader?.categoryDefaults?.byIndexer ?? {}) }));
  const [defaultsByMediaType, setDefaultsByMediaType] = useState<Record<string, string>>(() => ({
    ...(downloader?.categoryDefaults?.byMediaType ?? {}),
  }));
  const [enabled, setEnabled] = useState(downloader?.enabled ?? true);
  const [error, setError] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<TestResult | null>(null);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);

  const busy = testing || saving || loadingInstances;
  const copy = CLIENT_COPY[type];
  const categoryWord = type === 'transmission' ? 'label' : 'category';
  const categoryLabel = type === 'transmission' ? 'Client default label' : 'Client default category';
  const selectedInstanceMissing =
    quiInstanceId !== null && !quiInstances.some((instance) => instance.id === quiInstanceId);

  function clearFeedback() {
    setError(null);
    setTestResult(null);
  }

  function chooseType(next: DownloaderType) {
    if (editing || next === type) return;
    setType(next);
    clearFeedback();
    if (!name.trim() || name === 'qBittorrent' || name === 'Transmission' || name === 'qui') {
      setName(CLIENT_COPY[next].name);
    }
    setUsername('');
    setPassword('');
    setQuiInstanceId(null);
    setQuiInstanceName('');
    setQuiInstances([]);
    setQuiInstancesLoaded(false);
  }

  function chooseInstance(value: string) {
    clearFeedback();
    const nextId = Number.parseInt(value, 10);
    if (!Number.isFinite(nextId) || nextId <= 0) {
      setQuiInstanceId(null);
      setQuiInstanceName('');
      return;
    }
    setQuiInstanceId(nextId);
    const found = quiInstances.find((instance) => instance.id === nextId);
    if (found) setQuiInstanceName(found.name);
    else if (nextId === downloader?.quiInstanceId) setQuiInstanceName(downloader?.quiInstanceName ?? '');
    else setQuiInstanceName('');
  }

  async function handleLoadInstances() {
    clearFeedback();
    if (!url.trim()) {
      setError('Enter the qui URL first.');
      return;
    }
    setLoadingInstances(true);
    try {
      const list = await api.downloaders.quiInstances({
        url: url.trim(),
        apiKey: password.trim() || undefined,
        id: downloader?.id,
      });
      setQuiInstances(list);
      setQuiInstancesLoaded(true);
      if (list.length === 0) {
        setError('No qBittorrent instances are configured in qui. Add an instance in qui first.');
        return;
      }
      if (quiInstanceId !== null) {
        const selected = list.find((instance) => instance.id === quiInstanceId);
        if (selected) setQuiInstanceName(selected.name);
        else {
          setQuiInstanceId(null);
          setQuiInstanceName('');
        }
      }
    } catch (caught) {
      setQuiInstancesLoaded(false);
      setError(getErrorMessage(caught));
    } finally {
      setLoadingInstances(false);
    }
  }

  function buildPayload(): DownloaderInput | null {
    if (!name.trim()) {
      setError('Give this download client a name.');
      return null;
    }
    if (!url.trim()) {
      setError(type === 'qbittorrent' ? 'Enter the qBittorrent URL.' : type === 'transmission' ? 'Enter the Transmission URL.' : 'Enter the qui URL.');
      return null;
    }
    if (type === 'qui' && quiInstanceId === null) {
      setError('Load the instances from qui and choose one.');
      return null;
    }
    return {
      name: name.trim(),
      type,
      url: url.trim(),
      username: type === 'qui' ? '' : username.trim(),
      password: password || undefined,
      ...(type === 'qui' ? { quiInstanceId: quiInstanceId ?? undefined, quiInstanceName: quiInstanceName.trim() } : {}),
      category: category.trim(),
      categoryDefaults: {
        byIndexer: cleanDefaults(defaultsByIndexer),
        byMediaType: cleanDefaults(defaultsByMediaType),
      },
      enabled,
    };
  }

  async function handleTest() {
    clearFeedback();
    const payload = buildPayload();
    if (!payload) return;
    setTesting(true);
    try {
      const result = await api.downloaders.testInput(payload, downloader?.id);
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
      const saved = downloader ? await api.downloaders.update(downloader.id, payload) : await api.downloaders.create(payload);
      onSaved(saved, !downloader);
    } catch (caught) {
      setError(getErrorMessage(caught));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      eyebrow={editing ? 'Delivery settings' : 'New download client'}
      title={editing ? `Edit ${downloader?.name}` : 'Add a download client'}
      description="Torrent Wire downloads each .torrent, then uploads it to your client with the category you choose. If that fails, it sends the download link or magnet instead."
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
            <button type="submit" form="downloader-form" className="btn btn-primary" disabled={busy}>
              {saving ? <LoaderCircle size={16} className="spin" /> : null}
              {saving ? 'Saving…' : editing ? 'Save changes' : 'Add download client'}
            </button>
          </div>
        </>
      }
    >
      <form id="downloader-form" className="form-stack" onSubmit={(event) => void handleSubmit(event)} noValidate>
        {error ? (
          <div className="form-error" role="alert">
            <AlertCircle size={17} />
            <span>{error}</span>
          </div>
        ) : null}

        <div className="field">
          <span className="field-label">Client</span>
          <div className="kind-picker" role="radiogroup" aria-label="Download client type">
            <button
              type="button"
              role="radio"
              aria-checked={type === 'qbittorrent'}
              className={`kind-option ${type === 'qbittorrent' ? 'is-selected' : ''}`}
              onClick={() => chooseType('qbittorrent')}
              disabled={editing}
            >
              <span className="kind-option-icon">
                <Download size={19} />
              </span>
              <span className="kind-option-text">
                <strong>qBittorrent</strong>
                <small>Web UI login. Sends a real category.</small>
              </span>
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={type === 'transmission'}
              className={`kind-option ${type === 'transmission' ? 'is-selected' : ''}`}
              onClick={() => chooseType('transmission')}
              disabled={editing}
            >
              <span className="kind-option-icon">
                <Server size={19} />
              </span>
              <span className="kind-option-text">
                <strong>Transmission</strong>
                <small>RPC login. Sends a label on Transmission 4.</small>
              </span>
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={type === 'qui'}
              className={`kind-option ${type === 'qui' ? 'is-selected' : ''}`}
              onClick={() => chooseType('qui')}
              disabled={editing}
            >
              <span className="kind-option-icon">
                <Network size={19} />
              </span>
              <span className="kind-option-text">
                <strong>qui</strong>
                <small>Send to one or more qBittorrent instances through qui.</small>
              </span>
            </button>
          </div>
        </div>

        <div className="note">
          {type === 'qbittorrent' ? (
            <>
              <Download size={17} aria-hidden="true" />
              <p>
                qBittorrent uses the Web UI username and password from <strong>Tools › Options › Web UI</strong>. Categories are matched by
                name and created by qBittorrent when needed.
              </p>
            </>
          ) : type === 'transmission' ? (
            <>
              <Server size={17} aria-hidden="true" />
              <p>
                Transmission uses its RPC endpoint on port 9091. Categories are sent as torrent labels, which Transmission 4 (RPC 17 or newer)
                supports. Torrent Wire checks the RPC version and warns when labels are not supported.
              </p>
            </>
          ) : (
            <>
              <Network size={17} aria-hidden="true" />
              <p>
                qui manages one or more qBittorrent instances behind one API. Torrent Wire connects with a qui API key, then sends to the
                instance you pick. Add one download client here for each qui instance you want in the Send tray.
              </p>
            </>
          )}
        </div>

        <div className="field-grid">
          <label className="field">
            <span className="field-label">Name</span>
            <input
              className="input"
              value={name}
              onChange={(event) => {
                setName(event.target.value);
                clearFeedback();
              }}
              placeholder={`e.g. ${copy.name}`}
              maxLength={80}
              autoFocus
              disabled={saving}
            />
          </label>
          <label className="field">
            <span className="field-label">{copy.name} URL</span>
            <input
              className="input"
              value={url}
              onChange={(event) => {
                setUrl(event.target.value);
                clearFeedback();
              }}
              placeholder={copy.urlHint}
              inputMode="url"
              autoComplete="off"
              spellCheck={false}
              disabled={saving}
            />
            <span className="field-help">{copy.urlNote}</span>
          </label>
        </div>

        {type === 'qui' ? (
          <div className="field-grid">
            <label className="field">
              <span className="field-label">
                API key
                {editing && downloader?.hasPassword ? <span className="field-saved">Saved</span> : null}
              </span>
              <input
                className="input"
                type="password"
                value={password}
                onChange={(event) => {
                  setPassword(event.target.value);
                  clearFeedback();
                }}
                placeholder={editing ? 'Leave blank to keep the saved key' : 'qui API key'}
                autoComplete="new-password"
                disabled={saving}
              />
              <span className="field-help">
                {editing ? 'Only enter a key to replace the saved one. ' : 'Stored encrypted on this machine. '}
                {copy.loginNote}
              </span>
            </label>
            <div className="field">
              <label className="field-label" htmlFor="qui-instance-select">
                qBittorrent instance
              </label>
              <div className="qui-instance-row">
                <select
                  id="qui-instance-select"
                  className="input select-input"
                  value={quiInstanceId === null ? '' : String(quiInstanceId)}
                  onChange={(event) => chooseInstance(event.target.value)}
                  disabled={saving || loadingInstances}
                >
                  <option value="">{quiInstancesLoaded ? 'Choose an instance' : 'Load the instance list'}</option>
                  {selectedInstanceMissing ? (
                    <option value={String(quiInstanceId)}>
                      {quiInstanceName || `Instance #${quiInstanceId}`}
                      {quiInstancesLoaded ? ' (not found)' : ''}
                    </option>
                  ) : null}
                  {quiInstances.map((instance) => (
                    <option key={instance.id} value={String(instance.id)}>
                      {instance.name}
                      {instance.connected ? '' : ' (offline)'}
                    </option>
                  ))}
                </select>
                <button type="button" className="btn btn-secondary btn-small" onClick={() => void handleLoadInstances()} disabled={busy}>
                  {loadingInstances ? <LoaderCircle size={14} className="spin" /> : <RefreshCw size={14} />}
                  {loadingInstances ? 'Loading…' : quiInstancesLoaded ? 'Reload' : 'Load instances'}
                </button>
              </div>
              <span className="field-help">Enter the URL and API key, load the list, then choose the instance to send to.</span>
            </div>
          </div>
        ) : (
          <div className="field-grid">
            <label className="field">
              <span className="field-label">Username</span>
              <input
                className="input"
                value={username}
                onChange={(event) => {
                  setUsername(event.target.value);
                  clearFeedback();
                }}
                placeholder="Optional"
                autoComplete="off"
                spellCheck={false}
                disabled={saving}
              />
              <span className="field-help">{copy.loginNote}</span>
            </label>
            <label className="field">
              <span className="field-label">
                Password
                {editing && downloader?.hasPassword ? <span className="field-saved">Saved</span> : null}
              </span>
              <input
                className="input"
                type="password"
                value={password}
                onChange={(event) => {
                  setPassword(event.target.value);
                  clearFeedback();
                }}
                placeholder={editing ? 'Leave blank to keep the saved password' : 'Optional'}
                autoComplete="new-password"
                disabled={saving}
              />
              <span className="field-help">{editing ? 'Only enter a password to replace the saved one.' : 'Stored encrypted on this machine.'}</span>
            </label>
          </div>
        )}

        <label className="field">
          <span className="field-label">{categoryLabel}</span>
          <input
            className="input"
            value={category}
            onChange={(event) => {
              setCategory(event.target.value);
              clearFeedback();
            }}
            placeholder="e.g. movies or tv"
            maxLength={80}
            spellCheck={false}
            disabled={saving}
          />
          <span className="field-help">
            Optional fallback when no indexer or media type rule below matches. You can enter a different category in the Send tray on any
            release.
            {type === 'transmission'
              ? ' Transmission stores it as a label.'
              : type === 'qui'
                ? ' qui passes it to the qBittorrent instance behind it.'
                : ''}
          </span>
        </label>

        <div className="advanced-panel category-defaults-panel">
          <div className="category-defaults-head">
            <strong>Category defaults by indexer or media type</strong>
            <p>Used when the Send tray has no category override. An indexer rule wins over a media type rule. Both win over the client default above.</p>
          </div>

          {indexers.length > 0 ? (
            <div className="category-defaults-group">
              <span className="field-label">By indexer</span>
              <div className="category-defaults-grid">
                {indexers.map((indexer) => {
                  const inputId = `indexer-default-${indexer.id}`;
                  return (
                    <label className="field category-default-field" key={indexer.id} htmlFor={inputId}>
                      <span className="category-default-name" title={indexer.name}>
                        {indexer.name}
                      </span>
                      <input
                        id={inputId}
                        className="input"
                        value={defaultsByIndexer[indexer.id] ?? ''}
                        onChange={(event) => {
                          setDefaultsByIndexer((current) => ({ ...current, [indexer.id]: event.target.value }));
                          clearFeedback();
                        }}
                        placeholder={`Default ${categoryWord}`}
                        maxLength={80}
                        spellCheck={false}
                        disabled={saving}
                      />
                    </label>
                  );
                })}
              </div>
            </div>
          ) : (
            <p className="field-help">Add an indexer to set a default for it. Media type defaults work without indexers.</p>
          )}

          <div className="category-defaults-group">
            <span className="field-label">By media type</span>
            <div className="category-defaults-grid">
              {CATEGORY_BUCKETS.map((bucket) => {
                const key = String(bucket.id);
                const inputId = `media-default-${key}`;
                return (
                  <label className="field category-default-field" key={key} htmlFor={inputId}>
                    <span className="category-default-name">{bucket.label}</span>
                    <input
                      id={inputId}
                      className="input"
                      value={defaultsByMediaType[key] ?? ''}
                      onChange={(event) => {
                        setDefaultsByMediaType((current) => ({ ...current, [key]: event.target.value }));
                        clearFeedback();
                      }}
                      placeholder={`Default ${categoryWord}`}
                      maxLength={80}
                      spellCheck={false}
                      disabled={saving}
                    />
                  </label>
                );
              })}
            </div>
          </div>
        </div>

        <div className="switch-row">
          <div>
            <strong>Enabled</strong>
            <small>Show this client in the Send tray on the wire.</small>
          </div>
          <Switch checked={enabled} onChange={setEnabled} label="Enable download client" disabled={saving} />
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
