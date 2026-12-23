import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ChevronRight,
  Download,
  Globe,
  LoaderCircle,
  Network,
  Pencil,
  Plus,
  PlugZap,
  RefreshCw,
  Server,
  Trash2,
  Waypoints,
} from 'lucide-react';
import type { DownloaderDto, DownloaderType, IndexerDto, IndexerKind, ProwlarrAddResultDto, ProwlarrConfigDto, StatusResponse } from '../../../shared/types';
import { api, getErrorMessage } from '../api';
import { DownloaderModal } from '../components/DownloaderModal';
import { HealthLine } from '../components/HealthLine';
import { IndexerModal } from '../components/IndexerModal';
import { ProwlarrAddModal } from '../components/ProwlarrAddModal';
import { Switch } from '../components/Switch';
import { useToast, type ToastTone } from '../components/Toast';
import {
  DOWNLOADER_LABEL,
  DOWNLOADER_MARK,
  formatIntervalLabel,
  INDEXER_KIND_LABEL,
  INDEXER_KIND_MARK,
  pluralize,
  stripProtocol,
} from '../format';
import type { ConnectionsTab } from '../navigation';
import { ProwlarrJackettTab } from './ProwlarrJackettTab';

interface ConnectionsPageProps {
  tab: ConnectionsTab;
  onTabChange: (tab: ConnectionsTab) => void;
  status: StatusResponse | null;
  refreshStatus: () => Promise<void>;
  onRefreshFeed: (options?: { silent?: boolean }) => Promise<void>;
}

type ManualIndexerKind = Exclude<IndexerKind, 'prowlarr'>;

interface IndexerModalState {
  indexer: IndexerDto | null;
  kind?: ManualIndexerKind;
}

interface DownloaderModalState {
  downloader: DownloaderDto | null;
  type?: DownloaderType;
}

function kindMarkClass(kind: IndexerKind): string {
  return `conn-mark kind-${kind}`;
}

export function ConnectionsPage({ tab, onTabChange, status, refreshStatus, onRefreshFeed }: ConnectionsPageProps) {
  const { notify } = useToast();
  const autoRefreshOn = status?.settings.autoRefresh ?? true;
  const refreshLabel = formatIntervalLabel(status?.settings.refreshIntervalMinutes ?? 5);
  const [indexers, setIndexers] = useState<IndexerDto[]>([]);
  const [downloaders, setDownloaders] = useState<DownloaderDto[]>([]);
  const [prowlarr, setProwlarr] = useState<ProwlarrConfigDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [testingKey, setTestingKey] = useState<string | null>(null);
  const [indexerModal, setIndexerModal] = useState<IndexerModalState | null>(null);
  const [prowlarrAddOpen, setProwlarrAddOpen] = useState(false);
  const [downloaderModal, setDownloaderModal] = useState<DownloaderModalState | null>(null);
  const previousRefresh = useRef<string | null | undefined>(undefined);

  const loadAll = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const [indexerList, downloaderList, prowlarrConfig] = await Promise.all([api.indexers.list(), api.downloaders.list(), api.prowlarr.getConfig()]);
      setIndexers(indexerList);
      setDownloaders(downloaderList);
      setProwlarr(prowlarrConfig);
      setLoadError(null);
      setLoaded(true);
    } catch (caught) {
      if (!silent) setLoadError(getErrorMessage(caught));
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll(false);
  }, [loadAll]);

  useEffect(() => {
    const current = status?.refresh.lastRefreshAt ?? null;
    if (previousRefresh.current === undefined) {
      previousRefresh.current = current;
      return;
    }
    if (current !== previousRefresh.current) {
      previousRefresh.current = current;
      if (loaded) void loadAll(true);
    }
  }, [status?.refresh.lastRefreshAt, loaded, loadAll]);

  const refreshAfterConfigChange = useCallback(() => {
    void refreshStatus();
  }, [refreshStatus]);

  const refreshFeedThenReload = useCallback(() => {
    void onRefreshFeed({ silent: true })
      .then(() => loadAll(true))
      .catch(() => undefined);
  }, [loadAll, onRefreshFeed]);

  function handleIndexerSaved(saved: IndexerDto, created: boolean) {
    setIndexerModal(null);
    setIndexers((current) => (created ? [...current, saved] : current.map((item) => (item.id === saved.id ? saved : item))));
    notify(created ? `${saved.name} added. Pulling its first releases now.` : `${saved.name} updated.`, 'success');
    refreshAfterConfigChange();
    if (saved.enabled) refreshFeedThenReload();
  }

  function handleProwlarrAddDone(result: ProwlarrAddResultDto) {
    setProwlarrAddOpen(false);
    notify(
      result.indexer ? `Added “${result.name}” to Prowlarr and your wire. Pulling releases now.` : `Added “${result.name}” to Prowlarr.`,
      'success',
    );
    void loadAll(true);
    refreshAfterConfigChange();
    if (result.indexer?.enabled) refreshFeedThenReload();
  }

  function handleDownloaderSaved(saved: DownloaderDto, created: boolean) {
    setDownloaderModal(null);
    setDownloaders((current) => (created ? [...current, saved] : current.map((item) => (item.id === saved.id ? saved : item))));
    notify(created ? `${saved.name} added. You can send releases to it now.` : `${saved.name} updated.`, 'success');
    refreshAfterConfigChange();
  }

  async function toggleIndexer(indexer: IndexerDto, enabled: boolean) {
    setBusyKey(`indexer:${indexer.id}`);
    try {
      const updated = await api.indexers.setEnabled(indexer.id, enabled);
      setIndexers((current) => current.map((item) => (item.id === updated.id ? updated : item)));
      notify(enabled ? `${indexer.name} is back on the wire.` : `${indexer.name} paused. Its releases are hidden until you enable it again.`, 'info');
      refreshAfterConfigChange();
      if (enabled) refreshFeedThenReload();
    } catch (caught) {
      notify(getErrorMessage(caught), 'error');
    } finally {
      setBusyKey(null);
    }
  }

  async function toggleDownloader(downloader: DownloaderDto, enabled: boolean) {
    setBusyKey(`downloader:${downloader.id}`);
    try {
      const updated = await api.downloaders.setEnabled(downloader.id, enabled);
      setDownloaders((current) => current.map((item) => (item.id === updated.id ? updated : item)));
      notify(enabled ? `${downloader.name} is ready to receive releases.` : `${downloader.name} paused. It is hidden from the Send menu.`, 'info');
      refreshAfterConfigChange();
    } catch (caught) {
      notify(getErrorMessage(caught), 'error');
    } finally {
      setBusyKey(null);
    }
  }

  async function testIndexer(indexer: IndexerDto) {
    setTestingKey(`indexer:${indexer.id}`);
    try {
      const result = await api.indexers.testById(indexer.id);
      notify(result.message ?? `${indexer.name} answered.`, 'success');
    } catch (caught) {
      notify(getErrorMessage(caught), 'error');
    } finally {
      setTestingKey(null);
      try {
        setIndexers(await api.indexers.list());
      } catch {
        // Keep the previous list if a reload fails.
      }
      refreshAfterConfigChange();
    }
  }

  async function testDownloader(downloader: DownloaderDto) {
    setTestingKey(`downloader:${downloader.id}`);
    try {
      const result = await api.downloaders.testById(downloader.id);
      notify(result.message ?? `${downloader.name} answered.`, 'success');
    } catch (caught) {
      notify(getErrorMessage(caught), 'error');
    } finally {
      setTestingKey(null);
      try {
        setDownloaders(await api.downloaders.list());
      } catch {
        // Keep the previous list if a reload fails.
      }
      refreshAfterConfigChange();
    }
  }

  async function removeIndexer(indexer: IndexerDto) {
    const question =
      indexer.kind === 'prowlarr'
        ? `Remove “${indexer.name}” from Torrent Wire? It stays in Prowlarr.`
        : `Remove “${indexer.name}” and its releases from Torrent Wire?`;
    if (!window.confirm(question)) return;
    setBusyKey(`indexer:${indexer.id}`);
    try {
      const result = await api.indexers.remove(indexer.id);
      setIndexers((current) => current.filter((item) => item.id !== indexer.id));
      notify(result.message ?? `${indexer.name} removed.`, 'info');
      refreshAfterConfigChange();
    } catch (caught) {
      notify(getErrorMessage(caught), 'error');
    } finally {
      setBusyKey(null);
    }
  }

  async function removeDownloader(downloader: DownloaderDto) {
    if (!window.confirm(`Remove “${downloader.name}” as a download client? Your downloads in ${DOWNLOADER_LABEL[downloader.type]} are not changed.`)) return;
    setBusyKey(`downloader:${downloader.id}`);
    try {
      const result = await api.downloaders.remove(downloader.id);
      setDownloaders((current) => current.filter((item) => item.id !== downloader.id));
      notify(result.message ?? `${downloader.name} removed.`, 'info');
      refreshAfterConfigChange();
    } catch (caught) {
      notify(getErrorMessage(caught), 'error');
    } finally {
      setBusyKey(null);
    }
  }

  function notifyFromChild(message: string, tone: ToastTone = 'info') {
    notify(message, tone);
  }

  const enabledIndexers = indexers.filter((indexer) => indexer.enabled).length;

  return (
    <main className="page connections-page">
      <header className="page-head">
        <div>
          <p className="eyebrow">Settings &amp; links</p>
          <h1>Connections</h1>
          <p className="lede">Indexers in, download clients out. Keys are stored encrypted on this machine and never sent back to the browser.</p>
        </div>
      </header>

      <nav className="tabs" aria-label="Connection sections">
        <button type="button" className={`tab ${tab === 'indexers' ? 'is-active' : ''}`} aria-current={tab === 'indexers' ? 'page' : undefined} onClick={() => onTabChange('indexers')}>
          Indexers
          <span className="tab-count">{indexers.length}</span>
        </button>
        <button type="button" className={`tab ${tab === 'delivery' ? 'is-active' : ''}`} aria-current={tab === 'delivery' ? 'page' : undefined} onClick={() => onTabChange('delivery')}>
          Delivery
          <span className="tab-count">{downloaders.length}</span>
        </button>
        <button type="button" className={`tab ${tab === 'prowlarr' ? 'is-active' : ''}`} aria-current={tab === 'prowlarr' ? 'page' : undefined} onClick={() => onTabChange('prowlarr')}>
          Prowlarr &amp; Jackett
          {prowlarr?.configured ? <span className="tab-dot" title="Prowlarr connected" aria-label="Prowlarr connected" /> : null}
        </button>
      </nav>

      {loading && !loaded ? (
        <div className="page-loading" role="status">
          <LoaderCircle size={24} className="spin" />
          <span>Reading your connections…</span>
        </div>
      ) : loadError && !loaded ? (
        <div className="state-card" role="alert">
          <span className="state-icon is-bad">
            <AlertCircle size={24} />
          </span>
          <h2>Could not load your connections.</h2>
          <p>{loadError}</p>
          <button type="button" className="btn btn-primary" onClick={() => void loadAll(false)}>
            <RefreshCw size={16} />
            Try again
          </button>
        </div>
      ) : tab === 'indexers' ? (
        <section className="tab-panel" aria-label="Indexers">
          <div className="section-head">
            <div>
              <p className="eyebrow">Inbound</p>
              <h2>Indexers</h2>
              <p>Connect Torznab-compatible torrent indexers with API keys. Add Jackett here too, or bring indexers in through Prowlarr.</p>
            </div>
            <div className="head-actions">
              {prowlarr?.configured ? (
                <button type="button" className="btn btn-secondary" onClick={() => setProwlarrAddOpen(true)}>
                  <Waypoints size={17} />
                  From Prowlarr
                </button>
              ) : null}
              <button type="button" className="btn btn-primary" onClick={() => setIndexerModal({ indexer: null })}>
                <Plus size={17} />
                Add indexer
              </button>
            </div>
          </div>

          {indexers.length === 0 ? (
            <div className="empty-connections">
              <span className="empty-icon">
                <Globe size={26} />
              </span>
              <h3>No indexers connected yet</h3>
              <p>Bring your own API keys, or let Prowlarr manage the indexers for you.</p>
              <div className="state-actions">
                <button type="button" className="btn btn-primary" onClick={() => setIndexerModal({ indexer: null })}>
                  <Plus size={16} />
                  Add indexer
                </button>
                {prowlarr?.configured ? (
                  <button type="button" className="btn btn-secondary" onClick={() => setProwlarrAddOpen(true)}>
                    <Waypoints size={16} />
                    Browse Prowlarr catalog
                  </button>
                ) : (
                  <button type="button" className="btn btn-secondary" onClick={() => onTabChange('prowlarr')}>
                    <Waypoints size={16} />
                    Use Prowlarr
                  </button>
                )}
              </div>
            </div>
          ) : (
            <>
              <p className="list-summary">
                {pluralize(indexers.length, 'indexer')} · {enabledIndexers} enabled.{' '}
                {autoRefreshOn
                  ? `Feeds refresh every ${refreshLabel} from enabled indexers.`
                  : 'Auto refresh is off. Use Refresh now at the top of the page to fetch a new edition.'}
              </p>
              <div className="conn-list">
                {indexers.map((indexer) => {
                  const busy = busyKey === `indexer:${indexer.id}`;
                  const testing = testingKey === `indexer:${indexer.id}`;
                  return (
                    <article key={indexer.id} className={`conn-card ${indexer.enabled ? '' : 'is-paused'}`}>
                      <div className="conn-top">
                        <span className={kindMarkClass(indexer.kind)} aria-hidden="true">
                          {INDEXER_KIND_MARK[indexer.kind]}
                        </span>
                        <div className="conn-info">
                          <div className="conn-name-row">
                            <h3>{indexer.name}</h3>
                            <span className={`kind-pill kind-${indexer.kind}`}>{INDEXER_KIND_LABEL[indexer.kind]}</span>
                            {indexer.kind === 'prowlarr' ? <span className="managed-pill">Managed by Prowlarr</span> : null}
                            {!indexer.enabled ? <span className="paused-pill">Paused</span> : null}
                          </div>
                          <p className="conn-url">
                            <span className="mono">
                              {stripProtocol(indexer.baseUrl)}
                              {indexer.apiPath}
                            </span>
                            <span className="sep">·</span>
                            <span>{indexer.hasApiKey ? `Key ${indexer.apiKeyHint}` : 'No API key'}</span>
                            {indexer.categories.length > 0 ? (
                              <>
                                <span className="sep">·</span>
                                <span>Categories {indexer.categories.join(', ')}</span>
                              </>
                            ) : null}
                          </p>
                        </div>
                        <div className="conn-controls">
                          <Switch checked={indexer.enabled} onChange={(next) => void toggleIndexer(indexer, next)} label={`${indexer.enabled ? 'Pause' : 'Enable'} ${indexer.name}`} disabled={busy} />
                          <button type="button" className="icon-btn" title="Test connection" aria-label={`Test ${indexer.name}`} onClick={() => void testIndexer(indexer)} disabled={busy || testing}>
                            {testing ? <LoaderCircle size={17} className="spin" /> : <PlugZap size={17} />}
                          </button>
                          {indexer.kind !== 'prowlarr' ? (
                            <button type="button" className="icon-btn" title="Edit indexer" aria-label={`Edit ${indexer.name}`} onClick={() => setIndexerModal({ indexer })} disabled={busy || testing}>
                              <Pencil size={16} />
                            </button>
                          ) : null}
                          <button type="button" className="icon-btn is-danger" title="Remove indexer" aria-label={`Remove ${indexer.name}`} onClick={() => void removeIndexer(indexer)} disabled={busy || testing}>
                            <Trash2 size={16} />
                          </button>
                        </div>
                      </div>
                      <div className="conn-health">
                        <HealthLine health={indexer.health} kind="indexer" />
                      </div>
                    </article>
                  );
                })}
              </div>
            </>
          )}

          <div className="inline-callout">
            <span className="callout-icon">
              <Waypoints size={19} />
            </span>
            <div>
              <strong>Already using Prowlarr?</strong>
              <p>Import your existing Torrent indexers, or add a new one from Prowlarr’s catalog with its own API key or login.</p>
            </div>
            <button type="button" className="btn btn-secondary btn-small" onClick={() => onTabChange('prowlarr')}>
              Open Prowlarr
              <ChevronRight size={15} />
            </button>
          </div>
        </section>
      ) : tab === 'delivery' ? (
        <section className="tab-panel" aria-label="Delivery">
          <div className="section-head">
            <div>
              <p className="eyebrow">Outbound</p>
              <h2>Delivery</h2>
              <p>Choose where releases go. Torrent Wire fetches each .torrent and uploads it with your category, with a link or magnet fallback if the file cannot be downloaded.</p>
            </div>
            <button type="button" className="btn btn-primary" onClick={() => setDownloaderModal({ downloader: null })}>
              <Plus size={17} />
              Add download client
            </button>
          </div>

          {downloaders.length === 0 ? (
            <div className="empty-connections">
              <span className="empty-icon">
                <Download size={26} />
              </span>
              <h3>No download clients yet</h3>
              <p>Add qBittorrent with its Web UI login, Transmission with its RPC login, or qui with an API key. Each can route releases to a category.</p>
              <div className="state-actions">
                <button type="button" className="btn btn-primary" onClick={() => setDownloaderModal({ downloader: null, type: 'qbittorrent' })}>
                  <Download size={16} />
                  Add qBittorrent
                </button>
                <button type="button" className="btn btn-secondary" onClick={() => setDownloaderModal({ downloader: null, type: 'transmission' })}>
                  <Server size={16} />
                  Add Transmission
                </button>
                <button type="button" className="btn btn-secondary" onClick={() => setDownloaderModal({ downloader: null, type: 'qui' })}>
                  <Network size={16} />
                  Add qui
                </button>
              </div>
            </div>
          ) : (
            <>
              <p className="list-summary">
                {pluralize(downloaders.length, 'client')} · {downloaders.filter((item) => item.enabled).length} enabled. Enabled clients appear in
                the Send menu on every release.
              </p>
              <div className="conn-list">
                {downloaders.map((downloader) => {
                  const busy = busyKey === `downloader:${downloader.id}`;
                  const testing = testingKey === `downloader:${downloader.id}`;
                  const word = downloader.type === 'transmission' ? 'label' : 'category';
                  const ruleCount =
                    Object.values(downloader.categoryDefaults?.byIndexer ?? {}).filter((value) => value.trim()).length +
                    Object.values(downloader.categoryDefaults?.byMediaType ?? {}).filter((value) => value.trim()).length;
                  return (
                    <article key={downloader.id} className={`conn-card ${downloader.enabled ? '' : 'is-paused'}`}>
                      <div className="conn-top">
                        <span className={`conn-mark client-${downloader.type}`} aria-hidden="true">
                          {DOWNLOADER_MARK[downloader.type]}
                        </span>
                        <div className="conn-info">
                          <div className="conn-name-row">
                            <h3>{downloader.name}</h3>
                            <span className={`kind-pill client-${downloader.type}`}>{DOWNLOADER_LABEL[downloader.type]}</span>
                            {!downloader.enabled ? <span className="paused-pill">Paused</span> : null}
                          </div>
                          <p className="conn-url">
                            <span className="mono">
                              {stripProtocol(downloader.url)}
                              {downloader.type === 'qbittorrent' ? '/api/v2' : downloader.type === 'qui' ? '/api' : '/transmission/rpc'}
                            </span>
                            <span className="sep">·</span>
                            <span>
                              {downloader.type === 'qui'
                                ? downloader.quiInstanceId !== null
                                  ? `Instance ${downloader.quiInstanceName || `#${downloader.quiInstanceId}`}`
                                  : 'No instance'
                                : downloader.username
                                  ? `User ${downloader.username}`
                                  : 'No login (auth off)'}
                            </span>
                            <span className="sep">·</span>
                            <span>
                              {downloader.category ? `${downloader.type === 'transmission' ? 'Label' : 'Category'} ${downloader.category}` : `No default ${word}`}
                              {ruleCount > 0 ? ` · ${pluralize(ruleCount, 'rule')}` : ''}
                            </span>
                          </p>
                        </div>
                        <div className="conn-controls">
                          <Switch checked={downloader.enabled} onChange={(next) => void toggleDownloader(downloader, next)} label={`${downloader.enabled ? 'Pause' : 'Enable'} ${downloader.name}`} disabled={busy} />
                          <button type="button" className="icon-btn" title="Test connection" aria-label={`Test ${downloader.name}`} onClick={() => void testDownloader(downloader)} disabled={busy || testing}>
                            {testing ? <LoaderCircle size={17} className="spin" /> : <PlugZap size={17} />}
                          </button>
                          <button type="button" className="icon-btn" title="Edit download client" aria-label={`Edit ${downloader.name}`} onClick={() => setDownloaderModal({ downloader })} disabled={busy || testing}>
                            <Pencil size={16} />
                          </button>
                          <button
                            type="button"
                            className="icon-btn is-danger"
                            title="Remove download client"
                            aria-label={`Remove ${downloader.name}`}
                            onClick={() => void removeDownloader(downloader)}
                            disabled={busy || testing}
                          >
                            <Trash2 size={16} />
                          </button>
                        </div>
                      </div>
                      <div className="conn-health">
                        <HealthLine health={downloader.health} kind="downloader" />
                      </div>
                    </article>
                  );
                })}
              </div>
            </>
          )}

          <div className="inline-callout">
            <span className="callout-icon kind-jackett">
              <Network size={19} />
            </span>
            <div>
              <strong>Looking for Jackett?</strong>
              <p>
                Jackett is an indexer proxy, not a download client. Its API cannot receive torrent files. Connect it with its API key to search
                its indexers, then send releases to qBittorrent, Transmission, or qui.
              </p>
            </div>
            <button type="button" className="btn btn-secondary btn-small" onClick={() => onTabChange('prowlarr')}>
              Set up Jackett
              <ChevronRight size={15} />
            </button>
          </div>
        </section>
      ) : (
        <ProwlarrJackettTab
          prowlarr={prowlarr}
          indexers={indexers}
          notify={notifyFromChild}
          reloadConnections={() => loadAll(true)}
          refreshStatus={refreshStatus}
          onRefreshFeed={onRefreshFeed}
        />
      )}

      {indexerModal ? (
        <IndexerModal
          indexer={indexerModal.indexer}
          initialKind={indexerModal.kind}
          onClose={() => setIndexerModal(null)}
          onSaved={handleIndexerSaved}
        />
      ) : null}

      {prowlarrAddOpen ? <ProwlarrAddModal onClose={() => setProwlarrAddOpen(false)} onDone={(result) => handleProwlarrAddDone(result)} /> : null}

      {downloaderModal ? (
        <DownloaderModal
          downloader={downloaderModal.downloader}
          initialType={downloaderModal.type}
          indexers={indexers}
          onClose={() => setDownloaderModal(null)}
          onSaved={handleDownloaderSaved}
        />
      ) : null}
    </main>
  );
}
