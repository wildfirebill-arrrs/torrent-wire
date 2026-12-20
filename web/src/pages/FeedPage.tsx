import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { AlertCircle, AlertTriangle, ArrowLeft, Inbox, LoaderCircle, LockKeyhole, Magnet, Plus, Radio, RefreshCw, Search, Tags, Waypoints, X } from 'lucide-react';
import { CATEGORY_BUCKETS, normalizeTitle } from '../../../shared/categories';
import type { DownloaderDto, FeedItemDto, FeedResponse, IndexerDto, SearchResponse, StatusResponse } from '../../../shared/types';
import { ApiError, api, getErrorMessage } from '../api';
import { ReleaseCard } from '../components/ReleaseCard';
import { useToast } from '../components/Toast';
import { categoryClass, formatIntervalLabel, formatNumber, pluralize } from '../format';
import type { ConnectionsTab } from '../navigation';

interface FeedPageProps {
  status: StatusResponse | null;
  feedTick: number;
  refreshing: boolean;
  onRefresh: (options?: { silent?: boolean }) => Promise<void>;
  goToConnections: (tab: ConnectionsTab) => void;
  goToActivity: () => void;
  goToSettings: () => void;
}

type Mode = 'feed' | 'search';

function FeedSkeleton() {
  return (
    <div className="feed-skeleton" aria-hidden="true">
      <div className="ledger skeleton-ledger">
        {[0, 1, 2, 3].map((index) => (
          <div className="ledger-cell" key={index}>
            <span className="skeleton-line w-40" />
            <span className="skeleton-line skeleton-number" />
          </div>
        ))}
      </div>
      {[0, 1, 2].map((index) => (
        <div className="skeleton-card" key={index}>
          <div className="skeleton-card-body">
            <span className="skeleton-line w-25" />
            <span className="skeleton-line skeleton-title" />
            <span className="skeleton-line w-45" />
          </div>
          <span className="skeleton-button" />
        </div>
      ))}
    </div>
  );
}

function SignalArt() {
  return (
    <div className="signal-art" aria-hidden="true">
      <span className="signal-ring ring-1" />
      <span className="signal-ring ring-2" />
      <span className="signal-ring ring-3" />
      <span className="signal-dot">
        <Magnet size={26} />
      </span>
      <span className="signal-tag">No signal yet</span>
    </div>
  );
}

function Onboarding({ goToConnections, autoRefreshOn, refreshLabel }: { goToConnections: (tab: ConnectionsTab) => void; autoRefreshOn: boolean; refreshLabel: string }) {
  return (
    <section className="onboarding">
      <div className="onboarding-hero">
        <SignalArt />
        <div className="onboarding-copy">
          <p className="eyebrow">First edition</p>
          <h2>The wire is quiet.</h2>
          <p>
            Connect a Torznab or Jackett indexer with its API key and this desk will gather its newest releases
            {autoRefreshOn ? ` every ${refreshLabel}.` : ' when you refresh.'} Add Prowlarr and you can bring across the indexers you already use.
          </p>
          <div className="hero-actions">
            <button type="button" className="btn btn-primary btn-large" onClick={() => goToConnections('indexers')}>
              <Plus size={17} />
              Add your first indexer
            </button>
            <button type="button" className="btn btn-secondary btn-large" onClick={() => goToConnections('prowlarr')}>
              <Waypoints size={17} />
              Connect Prowlarr
            </button>
          </div>
        </div>
      </div>

      <div className="step-grid">
        <article className="step-card">
          <span className="step-num">01</span>
          <h3>Connect your indexers</h3>
          <p>Add Torznab indexers or Jackett with API keys. Prowlarr users can import existing indexers or add new ones from its catalog.</p>
        </article>
        <article className="step-card">
          <span className="step-num">02</span>
          <h3>{autoRefreshOn ? `Every ${refreshLabel}` : 'Refresh on demand'}</h3>
          <p>
            {autoRefreshOn
              ? 'Feeds refresh on their own. Matching releases from different indexers merge into one story, so you pick the source once.'
              : 'Press Refresh now to fetch a new edition. Matching releases from different indexers merge into one story, so you pick the source once.'}
          </p>
        </article>
        <article className="step-card">
          <span className="step-num">03</span>
          <h3>Send in one click</h3>
          <p>Pick qBittorrent or Transmission, and optionally a category. Torrent Wire fetches the torrent and uploads it, with a link or magnet fallback when it cannot download the file.</p>
        </article>
      </div>

      <p className="onboarding-foot">
        <LockKeyhole size={14} aria-hidden="true" />
        API keys are encrypted on this machine and never sent to the browser.
      </p>
    </section>
  );
}

export function FeedPage({ status, feedTick, refreshing, onRefresh, goToConnections, goToActivity, goToSettings }: FeedPageProps) {
  const { notify } = useToast();
  const [feed, setFeed] = useState<FeedResponse | null>(null);
  const [feedLoading, setFeedLoading] = useState(true);
  const [feedError, setFeedError] = useState<string | null>(null);
  const [indexers, setIndexers] = useState<IndexerDto[]>([]);
  const [downloaders, setDownloaders] = useState<DownloaderDto[]>([]);

  const [mode, setMode] = useState<Mode>('feed');
  const [queryInput, setQueryInput] = useState('');
  const [search, setSearch] = useState<SearchResponse | null>(null);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [bucket, setBucket] = useState<number | null>(null);
  const [indexerFilter, setIndexerFilter] = useState('all');

  const feedSeq = useRef(0);
  const searchSeq = useRef(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const loadFeed = useCallback(async (silent: boolean) => {
    const seq = ++feedSeq.current;
    if (!silent) setFeedLoading(true);
    try {
      const data = await api.feed();
      if (seq !== feedSeq.current) return;
      setFeed(data);
      setFeedError(null);
    } catch (caught) {
      if (seq === feedSeq.current) setFeedError(getErrorMessage(caught));
    } finally {
      if (seq === feedSeq.current) setFeedLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadFeed(feedTick > 0);
  }, [feedTick, loadFeed]);

  useEffect(() => {
    let alive = true;
    Promise.all([api.indexers.list(), api.downloaders.list()])
      .then(([indexerList, downloaderList]) => {
        if (!alive) return;
        setIndexers(indexerList);
        setDownloaders(downloaderList);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  const enabledDownloaders = useMemo(() => downloaders.filter((downloader) => downloader.enabled), [downloaders]);
  const enabledIndexers = useMemo(() => indexers.filter((indexer) => indexer.enabled), [indexers]);

  async function runSearch(query: string, bucketArg: number | null, indexerArg: string) {
    const q = query.trim();
    if (!q) return;
    const seq = ++searchSeq.current;
    setMode('search');
    setSearchLoading(true);
    setSearchError(null);
    try {
      const result = await api.search({
        query: q,
        category: bucketArg ?? undefined,
        indexerIds: indexerArg === 'all' ? undefined : [indexerArg],
      });
      if (seq !== searchSeq.current) return;
      setSearch(result);
    } catch (caught) {
      if (seq !== searchSeq.current) return;
      setSearch(null);
      setSearchError(getErrorMessage(caught));
    } finally {
      if (seq === searchSeq.current) setSearchLoading(false);
    }
  }

  function submitSearch(event?: FormEvent) {
    event?.preventDefault();
    const q = queryInput.trim();
    if (!q) {
      inputRef.current?.focus();
      return;
    }
    if (searchLoading) return;
    void runSearch(q, bucket, indexerFilter);
  }

  function resetSearchState() {
    searchSeq.current += 1;
    setMode('feed');
    setQueryInput('');
    setSearch(null);
    setSearchError(null);
    setSearchLoading(false);
    setBucket(null);
    setIndexerFilter('all');
  }

  function handleInputClear() {
    if (mode === 'search') {
      resetSearchState();
      return;
    }
    setQueryInput('');
    inputRef.current?.focus();
  }

  function chooseBucket(next: number | null) {
    if (mode === 'search' && bucket === next) return;
    setBucket(next);
    if (mode === 'search' && !searchLoading) {
      const query = queryInput.trim() || search?.query || '';
      if (query) void runSearch(query, next, indexerFilter);
    }
  }

  function chooseIndexer(next: string) {
    if (mode === 'search' && indexerFilter === next) return;
    setIndexerFilter(next);
    if (mode === 'search' && !searchLoading) {
      const query = queryInput.trim() || search?.query || '';
      if (query) void runSearch(query, bucket, next);
    }
  }

  async function handleSend(
    ref: string,
    downloaderId: string,
    category?: string,
    options?: { allowDuplicate?: boolean },
  ): Promise<boolean> {
    try {
      const result = await api.send(ref, downloaderId, category, options);
      const record = result.record;
      const key = normalizeTitle(record.title);
      const target = {
        downloaderId: record.downloaderId,
        downloaderName: record.downloaderName,
        sentAt: record.createdAt,
        category: record.category,
      };
      const markSent = (items: FeedItemDto[]): FeedItemDto[] =>
        items.map((item) => {
          if (!key || normalizeTitle(item.title) !== key) return item;
          const sentTo = [target, ...(item.sentTo ?? []).filter((entry) => entry.downloaderId !== record.downloaderId)];
          return { ...item, sentTo };
        });
      setFeed((current) => (current ? { ...current, items: markSent(current.items) } : current));
      setSearch((current) => (current ? { ...current, items: markSent(current.items) } : current));
      notify(result.message, 'success');
      return true;
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 409) void loadFeed(true);
      notify(getErrorMessage(caught), 'error');
      return false;
    }
  }

  function retryFeed() {
    setFeedError(null);
    void onRefresh({ silent: true });
    void loadFeed(false);
  }

  const baseItems = mode === 'search' ? search?.items ?? [] : feed?.items ?? [];
  const itemsAfterIndexer = baseItems.filter((item) => indexerFilter === 'all' || item.sources.some((source) => source.indexerId === indexerFilter));
  const bucketCounts = new Map<number, number>();
  for (const item of itemsAfterIndexer) bucketCounts.set(item.bucketId, (bucketCounts.get(item.bucketId) ?? 0) + 1);
  const availableBuckets = CATEGORY_BUCKETS.filter((entry) => (bucketCounts.get(entry.id) ?? 0) > 0 || bucket === entry.id);
  const visibleItems = itemsAfterIndexer.filter((item) => bucket === null || item.bucketId === bucket);
  const visibleSources = visibleItems.reduce((total, item) => total + item.sources.length, 0);
  const filtersActive = bucket !== null || indexerFilter !== 'all';

  const lastRun = status?.refresh.lastRun ?? null;
  const failedResults = (lastRun?.results ?? []).filter((result) => !result.ok);
  const noIndexers = status !== null && status.indexers.total === 0;
  const allPaused = status !== null && status.indexers.total > 0 && status.indexers.enabled === 0;
  const hasSearchErrors = mode === 'search' && (search?.errors.length ?? 0) > 0;
  const autoRefreshOn = status?.settings.autoRefresh ?? true;
  const refreshMinutes = status?.settings.refreshIntervalMinutes ?? 5;
  const refreshLabel = formatIntervalLabel(refreshMinutes);
  const groupHiddenCount = feed && feed.items.length === 0 ? feed.hiddenByGroup : 0;
  const groupHidAll = groupHiddenCount > 0;

  const head = (
    <header className="page-head">
      <div>
        <p className="eyebrow">Your personal release desk</p>
        <h1>The Wire</h1>
        <p className="lede">
          Fresh torrent releases from every indexer you trust, gathered {autoRefreshOn ? `every ${refreshLabel}` : 'when you refresh'} and ready to
          send.
        </p>
      </div>
      <div className="edition-stamp" aria-hidden="true">
        <span className={`edition-number ${autoRefreshOn && refreshMinutes > 9 ? 'is-wide' : ''}`}>{autoRefreshOn ? refreshMinutes : '—'}</span>
        <span className="edition-text">
          {autoRefreshOn ? (
            <>
              {refreshMinutes === 1 ? 'minute' : 'minutes'}
              <br />
              wire
            </>
          ) : (
            <>
              manual
              <br />
              wire
            </>
          )}
        </span>
      </div>
    </header>
  );

  if (!status && mode === 'feed') {
    return (
      <main className="page feed-page">
        {head}
        {feedError ? (
          <div className="state-card" role="alert">
            <span className="state-icon is-bad">
              <AlertCircle size={24} />
            </span>
            <h2>The wire could not be reached.</h2>
            <p>{feedError}</p>
            <button type="button" className="btn btn-primary" onClick={retryFeed}>
              <RefreshCw size={16} />
              Try again
            </button>
          </div>
        ) : (
          <FeedSkeleton />
        )}
      </main>
    );
  }

  if (noIndexers && mode === 'feed') {
    return (
      <main className="page feed-page">
        {head}
        <Onboarding goToConnections={goToConnections} autoRefreshOn={autoRefreshOn} refreshLabel={refreshLabel} />
      </main>
    );
  }

  const showResultsMeta = mode === 'search' && search && !searchError;

  return (
    <main className="page feed-page">
      {head}

      <form className="search-row" role="search" onSubmit={submitSearch}>
        <div className="search-box">
          <Search size={19} aria-hidden="true" />
          <input
            ref={inputRef}
            value={queryInput}
            onChange={(event) => setQueryInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                resetSearchState();
              }
            }}
            placeholder="Search every indexer — a film, a show, an album…"
            aria-label="Search every indexer"
            maxLength={200}
            autoComplete="off"
            spellCheck={false}
          />
          {queryInput || mode === 'search' ? (
            <button type="button" className="search-clear" aria-label="Clear search" onClick={handleInputClear}>
              <X size={16} />
            </button>
          ) : null}
        </div>
        <button type="submit" className="btn btn-dark search-submit" disabled={searchLoading || !queryInput.trim()}>
          {searchLoading ? <LoaderCircle size={17} className="spin" /> : <Search size={16} />}
          {mode === 'search' ? 'Search again' : 'Search the wire'}
        </button>
      </form>

      {(mode === 'search' || baseItems.length > 0 || (feed && feed.items.length > 0)) && (
        <div className="filter-row">
          <div className="filter-chips" role="group" aria-label="Filter by category">
            <button
              type="button"
              className={`filter-chip ${bucket === null ? 'is-active' : ''}`}
              aria-pressed={bucket === null}
              onClick={() => chooseBucket(null)}
              disabled={mode === 'search' && searchLoading}
            >
              All
              <span>{itemsAfterIndexer.length}</span>
            </button>
            {availableBuckets.map((entry) => (
              <button
                key={entry.id}
                type="button"
                className={`filter-chip ${bucket === entry.id ? 'is-active' : ''} ${categoryClass(entry.id)}`}
                aria-pressed={bucket === entry.id}
                onClick={() => chooseBucket(entry.id)}
                disabled={mode === 'search' && searchLoading}
              >
                <i className="cat-dot" aria-hidden="true" />
                {entry.label}
                <span>{bucketCounts.get(entry.id) ?? 0}</span>
              </button>
            ))}
          </div>
          <label className="indexer-select">
            <span className="sr-only">Filter by indexer</span>
            <select value={indexerFilter} onChange={(event) => chooseIndexer(event.target.value)} disabled={mode === 'search' && searchLoading}>
              <option value="all">All indexers</option>
              {enabledIndexers.map((indexer) => (
                <option key={indexer.id} value={indexer.id}>
                  {indexer.name}
                </option>
              ))}
              {indexerFilter !== 'all' && !enabledIndexers.some((indexer) => indexer.id === indexerFilter) ? (
                <option value={indexerFilter}>Selected indexer</option>
              ) : null}
            </select>
          </label>
        </div>
      )}

      {mode === 'feed' ? (
        <>
          {feedLoading && !feed ? (
            <FeedSkeleton />
          ) : (
            <>
              {feed ? (
                <section className="ledger" aria-label="Feed summary">
                  <div className="ledger-cell">
                    <span className="ledger-label">Releases on the wire</span>
                    <strong className="ledger-value">{formatNumber(feed.total)}</strong>
                    <span className="ledger-note">{filtersActive ? `${visibleItems.length} shown with filters` : 'grouped across sources'}</span>
                  </div>
                  <div className="ledger-cell">
                    <span className="ledger-label">Source picks</span>
                    <strong className="ledger-value">{formatNumber(feed.totalReleases)}</strong>
                    <span className="ledger-note">from your indexers</span>
                  </div>
                  <div className="ledger-cell">
                    <span className="ledger-label">Indexers healthy</span>
                    <strong className="ledger-value">
                      {status?.indexers.healthy ?? 0}
                      <span className="ledger-denominator">/{status?.indexers.enabled ?? 0}</span>
                    </strong>
                    <span className="ledger-note">{status?.indexers.failing ? `${status.indexers.failing} need attention` : 'all quiet on the dial'}</span>
                  </div>
                  <div className="ledger-cell is-accent">
                    <span className="ledger-label">New this edition</span>
                    <strong className="ledger-value">{formatNumber(feed.newCount)}</strong>
                    <span className="ledger-note">since the last refresh</span>
                  </div>
                </section>
              ) : null}

              {feedError ? (
                <div className="notice warning" role="alert">
                  <AlertTriangle size={17} aria-hidden="true" />
                  <div>
                    <p>Could not reload the feed. {feed ? 'Showing the last loaded edition.' : ''} {feedError}</p>
                  </div>
                  <button type="button" className="btn btn-secondary btn-small" onClick={retryFeed}>
                    Retry
                  </button>
                </div>
              ) : null}

              {!feedError && failedResults.length > 0 && feed && feed.items.length > 0 ? (
                <div className="notice warning">
                  <AlertTriangle size={17} aria-hidden="true" />
                  <div>
                    <p>
                      {pluralize(failedResults.length, 'indexer')} did not answer in the last refresh:{' '}
                      {failedResults.map((result) => result.indexerName).join(', ')}. Other sources still made the edition.
                    </p>
                  </div>
                  <button type="button" className="btn btn-secondary btn-small" onClick={goToActivity}>
                    Details
                  </button>
                </div>
              ) : null}

              {feed && feed.hiddenByGroup > 0 && !allPaused ? (
                <div className="notice group-filter-notice" role="status">
                  <Tags size={17} aria-hidden="true" />
                  <div>
                    <p>{pluralize(feed.hiddenByGroup, 'release')} hidden by your release group filter.</p>
                  </div>
                  <button type="button" className="btn btn-secondary btn-small" onClick={goToSettings}>
                    Change groups
                  </button>
                </div>
              ) : null}

              {allPaused ? (
                <div className="state-card">
                  <span className="state-icon">
                    <Magnet size={24} />
                  </span>
                  <h2>Every indexer is paused.</h2>
                  <p>Turn one back on in Connections and the wire will start up again at the next refresh.</p>
                  <button type="button" className="btn btn-primary" onClick={() => goToConnections('indexers')}>
                    Manage indexers
                  </button>
                </div>
              ) : feed && feed.items.length === 0 ? (
                <div className="state-card">
                  <span className={`state-icon ${groupHidAll ? '' : failedResults.length > 0 && lastRun?.results.length === failedResults.length ? 'is-bad' : ''}`}>
                    {groupHidAll ? <Tags size={24} /> : lastRun?.results.length === failedResults.length && failedResults.length > 0 ? <AlertCircle size={24} /> : <Inbox size={24} />}
                  </span>
                  <h2>
                    {groupHidAll
                      ? 'Your release group filter hid every release.'
                      : !lastRun
                      ? 'No edition has been pulled yet.'
                      : lastRun.results.length === 0
                        ? 'No indexer is on the wire yet.'
                        : failedResults.length > 0 && failedResults.length === lastRun.results.length
                          ? 'The wire came back empty.'
                          : 'The indexers returned no releases.'}
                  </h2>
                  {groupHidAll ? (
                    <p>
                      All {pluralize(groupHiddenCount, 'release')} on the last refresh came from listed groups. Change your release group filter to see
                      them.
                    </p>
                  ) : !lastRun ? (
                    <p>
                      Fetch the first edition now.
                      {autoRefreshOn
                        ? ` After that, the wire updates on its own every ${refreshLabel}.`
                        : ' Auto refresh is off, so use Refresh now whenever you want a new edition.'}
                    </p>
                  ) : failedResults.length === lastRun.results.length && failedResults.length > 0 ? (
                    <>
                      <p>Every indexer failed on the last refresh. Check the API keys and URLs, then try again.</p>
                      <ul className="failure-list">
                        {failedResults.map((result) => (
                          <li key={result.indexerId}>
                            <strong>{result.indexerName}</strong>
                            <span>{result.error}</span>
                          </li>
                        ))}
                      </ul>
                    </>
                  ) : failedResults.length > 0 ? (
                    <>
                      <p>The indexers that answered did not return any releases. Some indexers need a feed query; you can set one under Advanced options.</p>
                      <ul className="failure-list">
                        {failedResults.map((result) => (
                          <li key={result.indexerId}>
                            <strong>{result.indexerName}</strong>
                            <span>{result.error}</span>
                          </li>
                        ))}
                      </ul>
                    </>
                  ) : (
                    <p>
                      The last refresh worked, but nothing came back. If this indexer needs a search term for its feed, add a feed query in its
                      advanced options, then refresh again.
                    </p>
                  )}
                  <div className="state-actions">
                    {groupHidAll ? (
                      <>
                        <button type="button" className="btn btn-primary" onClick={goToSettings}>
                          <Tags size={16} />
                          Change release groups
                        </button>
                        <button type="button" className="btn btn-secondary" onClick={() => goToConnections('indexers')}>
                          Check connections
                        </button>
                      </>
                    ) : (
                      <>
                        <button type="button" className="btn btn-primary" onClick={() => void onRefresh()} disabled={refreshing}>
                          {refreshing ? <LoaderCircle size={16} className="spin" /> : <RefreshCw size={16} />}
                          {refreshing ? 'Fetching…' : !lastRun ? 'Fetch the first edition' : 'Refresh now'}
                        </button>
                        <button type="button" className="btn btn-secondary" onClick={() => goToConnections('indexers')}>
                          Check connections
                        </button>
                      </>
                    )}
                  </div>
                </div>
              ) : feed && visibleItems.length === 0 ? (
                <div className="state-card is-compact">
                  <span className="state-icon">
                    <Inbox size={24} />
                  </span>
                  <h2>No releases match these filters.</h2>
                  <p>Try another category or indexer, or clear the filters to see the full edition.</p>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => {
                      setBucket(null);
                      setIndexerFilter('all');
                    }}
                  >
                    Clear filters
                  </button>
                </div>
              ) : feed ? (
                <>
                  <div className="list-head">
                    <h2 className="list-title">
                      Latest edition
                      <span className="list-count">{pluralize(visibleItems.length, 'release')}</span>
                    </h2>
                    {filtersActive ? (
                      <button
                        type="button"
                        className="text-btn"
                        onClick={() => {
                          setBucket(null);
                          setIndexerFilter('all');
                        }}
                      >
                        Clear filters
                      </button>
                    ) : null}
                  </div>
                  <div className={`feed-list ${refreshing ? 'is-updating' : ''}`}>
                    {visibleItems.map((item) => (
                      <ReleaseCard
                        key={`feed:${item.id}:${indexerFilter}:${bucket ?? 'all'}`}
                        item={item}
                        downloaders={enabledDownloaders}
                        onSend={handleSend}
                        loadCategories={api.downloaders.categories}
                        goToDelivery={() => goToConnections('delivery')}
                      />
                    ))}
                  </div>
                  <p className="end-mark">
                    <span>End of the wire</span>
                  </p>
                </>
              ) : feedLoading ? (
                <FeedSkeleton />
              ) : null}
            </>
          )}
        </>
      ) : (
        <>
          <div className="results-bar">
            <div className="results-title">
              {searchLoading && !search ? (
                <>
                  <span className="results-eyebrow">Live query</span>
                  <h2>
                    Searching for <em>“{queryInput.trim()}”</em>…
                  </h2>
                </>
              ) : searchError ? (
                <>
                  <span className="results-eyebrow">Live query</span>
                  <h2>Search did not run.</h2>
                </>
              ) : search ? (
                <>
                  <span className="results-eyebrow">Live query · {search.tookMs} ms</span>
                  <h2>
                    Results for <em>“{search.query}”</em>
                  </h2>
                  <p className="results-meta">
                    {pluralize(visibleItems.length, 'release')} · {pluralize(visibleSources, 'source pick')}
                    {filtersActive ? ` · filtered from ${search.items.length}` : ''}
                  </p>
                </>
              ) : null}
            </div>
            <button type="button" className="btn btn-secondary" onClick={resetSearchState}>
              <ArrowLeft size={16} />
              Back to the feed
            </button>
          </div>

          {searchError ? (
            <div className="state-card" role="alert">
              <span className="state-icon is-bad">
                <AlertCircle size={24} />
              </span>
              <h2>The search could not be completed.</h2>
              <p>{searchError}</p>
              <div className="state-actions">
                <button type="button" className="btn btn-primary" onClick={() => submitSearch()} disabled={searchLoading || !queryInput.trim()}>
                  {searchLoading ? <LoaderCircle size={16} className="spin" /> : <Search size={16} />}
                  Try again
                </button>
                <button type="button" className="btn btn-secondary" onClick={resetSearchState}>
                  Back to the feed
                </button>
              </div>
            </div>
          ) : searchLoading && !search ? (
            <div className="searching-state" role="status">
              <span className="searching-pulse" aria-hidden="true">
                <Radio size={24} />
              </span>
              <div>
                <strong>Listening on every frequency…</strong>
                <p>Asking your enabled indexers for “{queryInput.trim()}”. This can take a few seconds.</p>
              </div>
            </div>
          ) : search ? (
            <>
              {hasSearchErrors ? (
                <div className="notice warning" role="status">
                  <AlertTriangle size={17} aria-hidden="true" />
                  <div>
                    <p>
                      {search.errors.length === 1 ? 'One indexer did not answer' : `${search.errors.length} indexers did not answer`}.{' '}
                      {search.items.length > 0 ? 'Results below come to you from the others.' : 'No releases came back from this search.'}
                    </p>
                    <ul className="notice-list">
                      {search.errors.map((error) => (
                        <li key={error.indexerId}>
                          <strong>{error.indexerName}:</strong> {error.message}
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              ) : null}

              {search.hiddenByGroup > 0 ? (
                <div className="notice group-filter-notice" role="status">
                  <Tags size={17} aria-hidden="true" />
                  <div>
                    <p>{pluralize(search.hiddenByGroup, 'result')} hidden by your release group filter.</p>
                  </div>
                  <button type="button" className="btn btn-secondary btn-small" onClick={goToSettings}>
                    Change groups
                  </button>
                </div>
              ) : null}

              {search.items.length === 0 ? (
                hasSearchErrors ? (
                  <div className="state-card is-compact">
                    <span className="state-icon is-bad">
                      <AlertCircle size={24} />
                    </span>
                    <h2>{search.errors.length === 1 ? 'The indexer did not answer.' : 'No indexer answered.'}</h2>
                    <p>The search could not reach every source. Read the notes above, then try again or check the connection in Connections.</p>
                    <div className="state-actions">
                      <button type="button" className="btn btn-primary" onClick={() => submitSearch()} disabled={searchLoading || !queryInput.trim()}>
                        {searchLoading ? <LoaderCircle size={16} className="spin" /> : <RefreshCw size={16} />}
                        Try again
                      </button>
                      <button type="button" className="btn btn-secondary" onClick={resetSearchState}>
                        Back to the feed
                      </button>
                    </div>
                  </div>
                ) : search.hiddenByGroup > 0 ? (
                  <div className="state-card is-compact">
                    <span className="state-icon">
                      <Tags size={24} />
                    </span>
                    <h2>Your release group filter hid every result.</h2>
                    <p>
                      All {pluralize(search.hiddenByGroup, 'result')} for “{search.query}” came from listed groups. Change your release group filter
                      to see them.
                    </p>
                    <div className="state-actions">
                      <button type="button" className="btn btn-primary" onClick={goToSettings}>
                        <Tags size={16} />
                        Change release groups
                      </button>
                      <button type="button" className="btn btn-secondary" onClick={resetSearchState}>
                        Back to the feed
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="state-card is-compact">
                    <span className="state-icon">
                      <Search size={24} />
                    </span>
                    <h2>No releases found for “{search.query}”.</h2>
                    <p>Check the spelling, try fewer words, or widen the category or indexer filter. Indexers only return releases they still hold.</p>
                    <div className="state-actions">
                      <button type="button" className="btn btn-primary" onClick={() => inputRef.current?.focus()}>
                        Edit the search
                      </button>
                      <button type="button" className="btn btn-secondary" onClick={resetSearchState}>
                        Back to the feed
                      </button>
                    </div>
                  </div>
                )
              ) : visibleItems.length === 0 ? (
                <div className="state-card is-compact">
                  <span className="state-icon">
                    <Inbox size={24} />
                  </span>
                  <h2>No results match these filters.</h2>
                  <p>Clear the category or indexer filter to see every result for “{search.query}”.</p>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => {
                      const query = search.query;
                      setBucket(null);
                      setIndexerFilter('all');
                      void runSearch(query, null, 'all');
                    }}
                  >
                    Clear filters
                  </button>
                </div>
              ) : (
                <div className={`feed-list ${searchLoading ? 'is-updating' : ''}`}>
                  {visibleItems.map((item) => (
                    <ReleaseCard
                      key={`search:${search.query}:${item.id}:${indexerFilter}:${bucket ?? 'all'}`}
                      item={item}
                      downloaders={enabledDownloaders}
                      onSend={handleSend}
                      loadCategories={api.downloaders.categories}
                      goToDelivery={() => goToConnections('delivery')}
                    />
                  ))}
                </div>
              )}
              <p className="end-mark">
                <span>End of results</span>
              </p>
            </>
          ) : null}
        </>
      )}
    </main>
  );
}
