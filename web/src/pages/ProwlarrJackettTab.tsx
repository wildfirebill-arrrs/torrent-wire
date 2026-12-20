import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  ChevronRight,
  CircleCheck,
  Download,
  KeyRound,
  LoaderCircle,
  LockKeyhole,
  Network,
  Plus,
  RefreshCw,
  Waypoints,
} from 'lucide-react';
import type { IndexerDto, ProwlarrAddResultDto, ProwlarrConfigDto, ProwlarrImportResultDto, StatusResponse } from '../../../shared/types';
import { api, getErrorMessage } from '../api';
import { HealthLine } from '../components/HealthLine';
import { ProwlarrAddModal } from '../components/ProwlarrAddModal';
import { ProwlarrImportModal } from '../components/ProwlarrImportModal';
import type { ToastTone } from '../components/Toast';
import { INDEXER_KIND_MARK, pluralize, stripProtocol } from '../format';

interface ProwlarrJackettTabProps {
  prowlarr: ProwlarrConfigDto | null;
  indexers: IndexerDto[];
  notify: (message: string, tone?: ToastTone) => void;
  reloadConnections: () => Promise<void>;
  refreshStatus: () => Promise<void>;
  onRefreshFeed: (options?: { silent?: boolean }) => Promise<void>;
}

interface ProwlarrCheck {
  state: 'idle' | 'loading' | 'ok' | 'error';
  count: number | null;
  message: string | null;
}

export function ProwlarrJackettTab({ prowlarr, indexers, notify, reloadConnections, refreshStatus, onRefreshFeed }: ProwlarrJackettTabProps) {
  const configured = Boolean(prowlarr?.configured);

  // Prowlarr connection form
  const [editing, setEditing] = useState(false);
  const [url, setUrl] = useState(prowlarr?.url ?? '');
  const [apiKey, setApiKey] = useState('');
  const [connectError, setConnectError] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [check, setCheck] = useState<ProwlarrCheck>({ state: 'idle', count: null, message: null });

  // Prowlarr modals
  const [importOpen, setImportOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);

  // Jackett quick connect form
  const jacketts = indexers.filter((indexer) => indexer.kind === 'jackett');
  const [jackettName, setJackettName] = useState('Jackett');
  const [jackettUrl, setJackettUrl] = useState('');
  const [jackettKey, setJackettKey] = useState('');
  const [jackettError, setJackettError] = useState<string | null>(null);
  const [jackettSaving, setJackettSaving] = useState(false);

  useEffect(() => {
    if (!editing) {
      setUrl(prowlarr?.url ?? '');
      setApiKey('');
    }
  }, [prowlarr, editing]);

  useEffect(() => {
    if (!configured) setEditing(false);
  }, [configured]);

  const runCheck = useCallback(async () => {
    if (!configured) return;
    setCheck({ state: 'loading', count: null, message: null });
    try {
      const list = await api.prowlarr.listIndexers();
      setCheck({ state: 'ok', count: list.length, message: null });
    } catch (caught) {
      setCheck({ state: 'error', count: null, message: getErrorMessage(caught) });
    }
  }, [configured]);

  useEffect(() => {
    if (configured) void runCheck();
    else setCheck({ state: 'idle', count: null, message: null });
  }, [configured, prowlarr?.url, prowlarr?.apiKeyHint, runCheck]);

  async function handleConnect(event: FormEvent) {
    event.preventDefault();
    setConnectError(null);
    if (!url.trim()) {
      setConnectError('Enter your Prowlarr URL.');
      return;
    }
    if (!configured && !apiKey.trim()) {
      setConnectError('Enter your Prowlarr API key.');
      return;
    }
    if (editing && !apiKey.trim()) {
      setConnectError('Enter the Prowlarr API key to test the connection.');
      return;
    }
    setConnecting(true);
    try {
      const result = await api.prowlarr.connect({ url: url.trim(), apiKey: apiKey.trim() || undefined });
      setConnecting(false);
      setEditing(false);
      setApiKey('');
      await reloadConnections();
      notify(`Connected to Prowlarr. Found ${pluralize(result.indexerCount, 'indexer')}.`, 'success');
      void refreshStatus();
      void onRefreshFeed({ silent: true })
        .then(() => reloadConnections())
        .catch(() => undefined);
    } catch (caught) {
      setConnectError(getErrorMessage(caught));
      setConnecting(false);
    }
  }

  async function handleImportDone(result: ProwlarrImportResultDto) {
    setImportOpen(false);
    if (result.added.length > 0) {
      notify(`${pluralize(result.added.length, 'indexer')} imported${result.skipped ? ` · ${result.skipped} already added` : ''}. Pulling releases now.`, 'success');
    } else {
      notify('Those indexers were already on your wire.', 'info');
    }
    await reloadConnections();
    void refreshStatus();
    if (result.added.some((indexer) => indexer.enabled)) {
      void onRefreshFeed({ silent: true })
        .then(() => reloadConnections())
        .catch(() => undefined);
    }
  }

  async function handleAddDone(result: ProwlarrAddResultDto) {
    setAddOpen(false);
    notify(
      result.indexer ? `Added “${result.name}” to Prowlarr and your wire. Pulling releases now.` : `Added “${result.name}” to Prowlarr.`,
      'success',
    );
    await reloadConnections();
    void refreshStatus();
    void runCheck();
    if (result.indexer?.enabled) {
      void onRefreshFeed({ silent: true })
        .then(() => reloadConnections())
        .catch(() => undefined);
    }
  }

  async function handleJackettConnect(event: FormEvent) {
    event.preventDefault();
    setJackettError(null);
    if (!jackettName.trim()) {
      setJackettError('Give this Jackett connection a name.');
      return;
    }
    if (!jackettUrl.trim()) {
      setJackettError('Enter the Jackett URL.');
      return;
    }
    if (!jackettKey.trim()) {
      setJackettError('Enter the Jackett API key.');
      return;
    }
    setJackettSaving(true);
    try {
      const created = await api.indexers.create({
        name: jackettName.trim(),
        kind: 'jackett',
        baseUrl: jackettUrl.trim(),
        apiKey: jackettKey.trim(),
        categories: [],
        feedQuery: '',
        enabled: true,
      });
      setJackettSaving(false);
      setJackettUrl('');
      setJackettKey('');
      setJackettName(jacketts.length === 0 ? 'Jackett' : `Jackett ${jacketts.length + 2}`);
      notify(`${created.name} added. Pulling its first releases now.`, 'success');
      await reloadConnections();
      void refreshStatus();
      void onRefreshFeed({ silent: true })
        .then(() => reloadConnections())
        .catch(() => undefined);
    } catch (caught) {
      setJackettError(getErrorMessage(caught));
      setJackettSaving(false);
    }
  }

  const imported = indexers.filter((indexer) => indexer.kind === 'prowlarr');
  const busy = connecting || jackettSaving;

  return (
    <div className="prowlarr-jackett">
      <section className="panel prowlarr-panel" aria-label="Prowlarr">
        <div className="panel-head">
          <span className="conn-mark kind-prowlarr" aria-hidden="true">
            {INDEXER_KIND_MARK.prowlarr}
          </span>
          <div className="panel-head-text">
            <p className="eyebrow">Indexer catalog</p>
            <h2>Prowlarr</h2>
          </div>
          {configured ? (
            <span className="connection-chip is-on">
              <span className="status-dot ok" aria-hidden="true" />
              Connected
            </span>
          ) : (
            <span className="connection-chip">Not connected</span>
          )}
        </div>

        {!configured || editing ? (
          <>
            <p className="panel-lede">
              Connect with your Prowlarr API key. Then import the Torrent indexers you already have, or add a new one from Prowlarr’s catalog
              without leaving this desk. Prowlarr tests each indexer before saving it.
            </p>
            <form className="connect-form" onSubmit={(event) => void handleConnect(event)} noValidate>
              {connectError ? (
                <div className="form-error" role="alert">
                  <AlertCircle size={17} />
                  <span>{connectError}</span>
                </div>
              ) : null}
              <div className="field-grid">
                <label className="field">
                  <span className="field-label">Prowlarr URL</span>
                  <input
                    className="input"
                    value={url}
                    onChange={(event) => {
                      setUrl(event.target.value);
                      setConnectError(null);
                    }}
                    placeholder="http://localhost:9696"
                    inputMode="url"
                    autoComplete="off"
                    spellCheck={false}
                    disabled={busy}
                  />
                  <span className="field-help">The base URL of your Prowlarr instance. /api/v1 is added for you.</span>
                </label>
                <label className="field">
                  <span className="field-label">
                    API key
                    {editing && prowlarr?.apiKeyHint ? <span className="field-saved">Saved {prowlarr.apiKeyHint}</span> : null}
                  </span>
                  <input
                    className="input"
                    type="password"
                    value={apiKey}
                    onChange={(event) => {
                      setApiKey(event.target.value);
                      setConnectError(null);
                    }}
                    placeholder={editing ? 'Enter the key to save and test changes' : 'Paste your Prowlarr API key'}
                    autoComplete="new-password"
                    spellCheck={false}
                    disabled={busy}
                  />
                  <span className="field-help">Find it in Prowlarr under Settings › General.</span>
                </label>
              </div>
              <div className="connect-actions">
                <button type="submit" className="btn btn-primary" disabled={busy}>
                  {connecting ? <LoaderCircle size={16} className="spin" /> : <Waypoints size={16} />}
                  {connecting ? 'Testing connection…' : configured ? 'Save and test' : 'Connect Prowlarr'}
                </button>
                {configured ? (
                  <button
                    type="button"
                    className="btn btn-ghost"
                    onClick={() => {
                      setEditing(false);
                      setConnectError(null);
                    }}
                    disabled={busy}
                  >
                    Cancel
                  </button>
                ) : null}
              </div>
              <p className="form-footnote">
                <LockKeyhole size={14} aria-hidden="true" />
                Torrent Wire tests the connection before saving. Your key is encrypted on this machine.
              </p>
            </form>
          </>
        ) : (
          <>
            <div className="prowlarr-connected">
              <div className="prowlarr-connection">
                <div className="prowlarr-connection-main">
                  <span className="mono param">{stripProtocol(prowlarr?.url ?? '')}</span>
                  <span className="sep">·</span>
                  <span>
                    <KeyRound size={13} aria-hidden="true" /> Key {prowlarr?.apiKeyHint ?? '••••'}
                  </span>
                </div>
                <button type="button" className="btn btn-secondary btn-small" onClick={() => setEditing(true)} disabled={busy}>
                  Change connection
                </button>
              </div>

              {check.state === 'loading' ? (
                <div className="health">
                  <LoaderCircle size={15} className="spin" aria-hidden="true" />
                  <span className="health-main">Checking Prowlarr…</span>
                </div>
              ) : check.state === 'ok' ? (
                <div className="health">
                  <span className="status-dot ok" aria-hidden="true" />
                  <span className="health-main">
                    Connected · {pluralize(check.count ?? 0, 'indexer')} in Prowlarr
                  </span>
                </div>
              ) : check.state === 'error' ? (
                <div className="health-block">
                  <div className="health">
                    <span className="status-dot bad" aria-hidden="true" />
                    <span className="health-main">Prowlarr did not answer</span>
                    <button type="button" className="text-btn" onClick={() => void runCheck()}>
                      <RefreshCw size={13} /> Retry
                    </button>
                  </div>
                  {check.message ? (
                    <p className="health-error">
                      <AlertCircle size={14} aria-hidden="true" />
                      <span>{check.message}</span>
                    </p>
                  ) : null}
                </div>
              ) : null}
            </div>

            <div className="action-grid">
              <article className="action-card">
                <span className="action-icon">
                  <Download size={21} />
                </span>
                <h3>Import existing indexers</h3>
                <p>Choose the Torrent indexers already set up in Prowlarr. Torrent Wire fetches them through Prowlarr’s Torznab proxy.</p>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setImportOpen(true)}
                  disabled={check.state === 'error'}
                >
                  Choose indexers
                  <ChevronRight size={15} />
                </button>
              </article>
              <article className="action-card is-featured">
                <span className="action-icon">
                  <Plus size={21} />
                </span>
                <h3>Add a new indexer</h3>
                <p>Browse Prowlarr’s Torrent catalog, fill in the settings and let Prowlarr test and save it. Add it to your wire in the same step.</p>
                <button type="button" className="btn btn-primary" onClick={() => setAddOpen(true)} disabled={check.state === 'error'}>
                  Browse catalog
                  <ChevronRight size={15} />
                </button>
              </article>
            </div>

            <div className="imported-block">
              <div className="imported-head">
                <h3>Indexers on your wire via Prowlarr</h3>
                <span className="imported-count">{imported.length}</span>
              </div>
              {imported.length === 0 ? (
                <p className="imported-empty">None yet. Import an existing Prowlarr indexer or add a new one from the catalog.</p>
              ) : (
                <div className="imported-list">
                  {imported.map((indexer) => {
                    const health = indexer.health;
                    const dotClass = health.ok === true ? 'ok' : health.ok === false ? 'bad' : 'neutral';
                    return (
                      <span key={indexer.id} className={`imported-chip ${indexer.enabled ? '' : 'is-paused'}`} title={health.ok === false && health.lastError ? health.lastError : undefined}>
                        <span className="source-mark kind-prowlarr" aria-hidden="true">
                          {INDEXER_KIND_MARK.prowlarr}
                        </span>
                        <span className="imported-chip-name">{indexer.name}</span>
                        <span className={`status-dot ${dotClass}`} aria-hidden="true" />
                        {!indexer.enabled ? <span className="paused-pill">Paused</span> : null}
                      </span>
                    );
                  })}
                </div>
              )}
            </div>
          </>
        )}
      </section>

      <section className="panel jackett-panel" aria-label="Jackett">
        <div className="panel-head">
          <span className="conn-mark kind-jackett" aria-hidden="true">
            {INDEXER_KIND_MARK.jackett}
          </span>
          <div className="panel-head-text">
            <p className="eyebrow">One key, every indexer</p>
            <h2>Jackett</h2>
          </div>
          {jacketts.length > 0 ? (
            <span className="connection-chip is-on">
              <CircleCheck size={14} aria-hidden="true" />
              {jacketts.length} connected
            </span>
          ) : (
            <span className="connection-chip">Search proxy</span>
          )}
        </div>

        <div className="jackett-layout">
          <div className="jackett-copy">
            <p>
              <strong>Jackett is a search proxy, not a download client.</strong> Its API cannot accept torrent files, so sends always go to
              qBittorrent or Transmission.
            </p>
            <p>
              Connect Jackett here with its API key to search and fetch from every indexer Jackett manages. Torrent Wire calls Jackett’s Torznab
              API at <code>/api/v2.0/indexers/all/results/torznab/api</code>, so you can use one key instead of adding each indexer again.
            </p>
            <div className="jackett-fact">
              <Network size={16} aria-hidden="true" />
              <span>Jackett URL plus API key is all Torrent Wire needs. Your indexers stay managed in Jackett.</span>
            </div>
          </div>

          <form className="jackett-form" onSubmit={(event) => void handleJackettConnect(event)} noValidate>
            {jackettError ? (
              <div className="form-error" role="alert">
                <AlertCircle size={17} />
                <span>{jackettError}</span>
              </div>
            ) : null}
            <div className="field-grid">
              <label className="field">
                <span className="field-label">Name</span>
                <input
                  className="input"
                  value={jackettName}
                  onChange={(event) => {
                    setJackettName(event.target.value);
                    setJackettError(null);
                  }}
                  placeholder="Jackett"
                  maxLength={80}
                  spellCheck={false}
                  disabled={jackettSaving}
                />
              </label>
              <label className="field">
                <span className="field-label">Jackett URL</span>
                <input
                  className="input"
                  value={jackettUrl}
                  onChange={(event) => {
                    setJackettUrl(event.target.value);
                    setJackettError(null);
                  }}
                  placeholder="http://localhost:9117"
                  inputMode="url"
                  autoComplete="off"
                  spellCheck={false}
                  disabled={jackettSaving}
                />
              </label>
            </div>
            <label className="field">
              <span className="field-label">API key</span>
              <input
                className="input"
                type="password"
                value={jackettKey}
                onChange={(event) => {
                  setJackettKey(event.target.value);
                  setJackettError(null);
                }}
                placeholder="Paste your Jackett API key"
                autoComplete="new-password"
                spellCheck={false}
                disabled={jackettSaving}
              />
              <span className="field-help">Find it at the top of the Jackett dashboard.</span>
            </label>
            <div className="connect-actions">
              <button type="submit" className="btn btn-primary" disabled={jackettSaving}>
                {jackettSaving ? <LoaderCircle size={16} className="spin" /> : <Network size={16} />}
                {jackettSaving ? 'Connecting…' : 'Connect Jackett'}
              </button>
            </div>
            <p className="form-footnote">
              <LockKeyhole size={14} aria-hidden="true" />
              Stored encrypted. Torrent Wire tests it with a capabilities request.
            </p>
          </form>
        </div>

        {jacketts.length > 0 ? (
          <div className="jackett-list">
            {jacketts.map((indexer) => (
              <div key={indexer.id} className="jackett-row">
                <div className="jackett-row-head">
                  <span className="conn-mark kind-jackett" aria-hidden="true">
                    {INDEXER_KIND_MARK.jackett}
                  </span>
                  <div className="conn-info">
                    <div className="conn-name-row">
                      <h3>{indexer.name}</h3>
                      <span className="kind-pill kind-jackett">Jackett</span>
                      {!indexer.enabled ? <span className="paused-pill">Paused</span> : null}
                    </div>
                    <p className="conn-url">
                      <span className="mono">
                        {stripProtocol(indexer.baseUrl)}
                        {indexer.apiPath}
                      </span>
                      <span className="sep">·</span>
                      <span>Key {indexer.apiKeyHint ?? '••••'}</span>
                    </p>
                  </div>
                </div>
                <HealthLine health={indexer.health} kind="indexer" />
              </div>
            ))}
            <p className="jackett-manage-note">Pause, test, edit or remove Jackett in the Indexers tab at the top of this page.</p>
          </div>
        ) : null}
      </section>

      {importOpen ? <ProwlarrImportModal onClose={() => setImportOpen(false)} onDone={(result) => void handleImportDone(result)} /> : null}
      {addOpen ? <ProwlarrAddModal onClose={() => setAddOpen(false)} onDone={(result) => void handleAddDone(result)} /> : null}
    </div>
  );
}
