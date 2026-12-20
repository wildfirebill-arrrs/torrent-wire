import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Cable,
  History,
  LoaderCircle,
  LockKeyhole,
  Magnet,
  Newspaper,
  RefreshCw,
  Settings as SettingsIcon,
} from 'lucide-react';
import type { SettingsUpdateResponse, StatusResponse } from '../../shared/types';
import { FEED_INTERVAL_MS } from '../../shared/types';
import { api, getErrorMessage } from './api';
import { useToast } from './components/Toast';
import { countdownRemaining, formatCountdown, formatIntervalLabel, formatLongDate, formatRelative } from './format';
import type { ConnectionsTab, View } from './navigation';
import { ActivityPage } from './pages/ActivityPage';
import { ConnectionsPage } from './pages/ConnectionsPage';
import { FeedPage } from './pages/FeedPage';
import { SettingsPage } from './pages/SettingsPage';
import { applyTheme, loadTheme, saveTheme, type Theme } from './theme';

export default function App() {
  const { notify } = useToast();
  const [view, setView] = useState<View>('feed');
  const [connectionsTab, setConnectionsTab] = useState<ConnectionsTab>('indexers');
  const [status, setStatus] = useState<StatusResponse | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [feedTick, setFeedTick] = useState(0);
  const [manualRefreshing, setManualRefreshing] = useState(false);
  const [theme, setTheme] = useState<Theme>(() => loadTheme());
  const [now, setNow] = useState(() => Date.now());
  const statusSeq = useRef(0);
  const previousLastRefresh = useRef<string | null>(null);
  const manualRefreshingRef = useRef(false);

  const loadStatus = useCallback(async () => {
    const seq = ++statusSeq.current;
    try {
      const next = await api.status();
      if (seq !== statusSeq.current) return;
      setStatus(next);
      setStatusError(null);
    } catch (caught) {
      if (seq === statusSeq.current) setStatusError(getErrorMessage(caught));
    }
  }, []);

  useEffect(() => {
    void loadStatus();
    const timer = window.setInterval(() => void loadStatus(), 5000);
    return () => window.clearInterval(timer);
  }, [loadStatus]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const last = status?.refresh.lastRefreshAt ?? null;
    if (last && last !== previousLastRefresh.current) {
      previousLastRefresh.current = last;
      setFeedTick((tick) => tick + 1);
    }
  }, [status?.refresh.lastRefreshAt]);

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [view, connectionsTab]);

  const refreshing = (status?.refresh.refreshing ?? false) || manualRefreshing;

  const handleRefresh = useCallback(
    async (options?: { silent?: boolean }) => {
      if (manualRefreshingRef.current) return;
      manualRefreshingRef.current = true;
      setManualRefreshing(true);
      try {
        const result = await api.refresh();
        statusSeq.current += 1;
        setStatus(result.status);
        setStatusError(null);
        if (!options?.silent) notify('A fresh edition is on the wire.', 'success');
      } catch (caught) {
        notify(getErrorMessage(caught), 'error');
        void loadStatus();
      } finally {
        manualRefreshingRef.current = false;
        setManualRefreshing(false);
      }
    },
    [loadStatus, notify],
  );

  const handleThemeChange = useCallback((next: Theme) => {
    applyTheme(next);
    saveTheme(next);
    setTheme(next);
  }, []);

  const handleSettingsSaved = useCallback(
    (response: SettingsUpdateResponse) => {
      statusSeq.current += 1;
      setStatus(response.status);
      setStatusError(null);
      setFeedTick((tick) => tick + 1);
      notify('Settings saved.', 'success');
    },
    [notify],
  );

  const goToConnections = useCallback((tab: ConnectionsTab) => {
    setConnectionsTab(tab);
    setView('connections');
  }, []);

  const goToActivity = useCallback(() => setView('activity'), []);
  const goToFeed = useCallback(() => setView('feed'), []);
  const goToSettings = useCallback(() => setView('settings'), []);

  const autoRefreshOn = status?.settings.autoRefresh ?? true;
  const refreshMinutes = status?.settings.refreshIntervalMinutes ?? 5;
  const refreshLabel = formatIntervalLabel(refreshMinutes);
  const intervalMs = status?.refresh.intervalMs ?? FEED_INTERVAL_MS;
  const remaining = countdownRemaining(status?.refresh.nextRefreshAt ?? null, now);
  const progress = refreshing ? 100 : status?.refresh.nextRefreshAt ? Math.min(100, Math.max(0, 100 - (remaining / intervalMs) * 100)) : 0;
  const countdown = formatCountdown(status?.refresh.nextRefreshAt ?? null, now, refreshing);

  const failing = status?.indexers.failing ?? 0;
  const enabledIndexers = status?.indexers.enabled ?? 0;
  const nextEditionNote = refreshing
    ? 'Gathering a fresh edition…'
    : !autoRefreshOn
      ? 'Manual refresh only.'
      : status?.refresh.lastRefreshAt
        ? `Last edition ${formatRelative(status.refresh.lastRefreshAt, now)}.`
        : enabledIndexers > 0
          ? 'Waiting for the first edition.'
          : 'Add an indexer to start the wire.';

  const dateLabel = useMemo(() => formatLongDate(new Date(now)), [now]);

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <button type="button" className="brand" onClick={goToFeed} aria-label="Torrent Wire — go to the wire">
          <span className="brand-mark" aria-hidden="true">
            <Magnet size={22} />
            <i className="brand-pip" />
          </span>
          <span className="brand-text">
            <span className="brand-name">Torrent Wire</span>
            <span className="brand-sub">Release desk</span>
          </span>
        </button>

        <div className="nav-group">
          <span className="nav-label">Desk</span>
          <nav className="nav" aria-label="Main">
            <button type="button" className={`nav-item ${view === 'feed' ? 'is-active' : ''}`} aria-label="The Wire" title="The Wire" aria-current={view === 'feed' ? 'page' : undefined} onClick={goToFeed}>
              <Newspaper size={18} aria-hidden="true" />
              <span>The Wire</span>
              <span className="nav-key">01</span>
            </button>
            <button
              type="button"
              className={`nav-item ${view === 'connections' ? 'is-active' : ''}`}
              aria-label="Connections"
              title="Connections"
              aria-current={view === 'connections' ? 'page' : undefined}
              onClick={() => setView('connections')}
            >
              <Cable size={18} aria-hidden="true" />
              <span>Connections</span>
              {failing > 0 ? (
                <span className="nav-badge" title={`${failing} indexer${failing === 1 ? '' : 's'} failing`}>
                  {failing}
                </span>
              ) : status && status.indexers.total === 0 ? (
                <span className="nav-badge is-quiet" title="No indexers yet">
                  0
                </span>
              ) : (
                <span className="nav-key">02</span>
              )}
            </button>
            <button
              type="button"
              className={`nav-item ${view === 'activity' ? 'is-active' : ''}`}
              aria-label="Activity"
              title="Activity"
              aria-current={view === 'activity' ? 'page' : undefined}
              onClick={goToActivity}
            >
              <History size={18} aria-hidden="true" />
              <span>Activity</span>
              <span className="nav-key">03</span>
            </button>
            <button
              type="button"
              className={`nav-item ${view === 'settings' ? 'is-active' : ''}`}
              aria-label="Settings"
              title="Settings"
              aria-current={view === 'settings' ? 'page' : undefined}
              onClick={goToSettings}
            >
              <SettingsIcon size={18} aria-hidden="true" />
              <span>Settings</span>
              <span className="nav-key">04</span>
            </button>
          </nav>
        </div>

        <div className="sidebar-spacer" />

        <div className={`sidebar-card ${refreshing ? 'is-syncing' : !autoRefreshOn ? 'is-off' : ''}`}>
          <div className="sidebar-card-top">
            <span className="sidebar-live">
              <i aria-hidden="true" />
              {autoRefreshOn ? 'Auto-refresh' : 'Auto-refresh off'}
            </span>
            <span className="sidebar-every">{autoRefreshOn ? `${refreshMinutes} min` : 'PAUSED'}</span>
          </div>
          <div
            className="sidebar-timer"
            aria-label={refreshing ? 'Refreshing the wire' : autoRefreshOn ? `Next refresh in ${countdown}` : 'Auto refresh is off'}
          >
            {refreshing ? 'SYNC' : autoRefreshOn ? countdown : 'OFF'}
          </div>
          <div className="sidebar-progress" aria-hidden="true">
            <span style={{ width: `${!autoRefreshOn && !refreshing ? 0 : progress}%` }} />
          </div>
          <p>{nextEditionNote}</p>
        </div>

        <div className="sidebar-foot">
          <LockKeyhole size={14} aria-hidden="true" />
          <span>Runs on this machine. Keys stay encrypted here.</span>
        </div>
      </aside>

      <div className="main-wrap">
        {statusError ? (
          <div className="server-banner" role="alert">
            <AlertCircle size={16} aria-hidden="true" />
            <span>Cannot reach the Torrent Wire server. {status ? 'Showing the last known state.' : ''} {statusError}</span>
            <button type="button" className="server-banner-btn" onClick={() => void loadStatus()}>
              Retry
            </button>
          </div>
        ) : null}

        <div className="topbar">
          <div className="topbar-date">
            <span className="topbar-kicker">Daily wire</span>
            <span className="topbar-day">{dateLabel}</span>
          </div>
          <div className="topbar-actions">
            <span
              className={`countdown-chip ${refreshing ? 'is-syncing' : !autoRefreshOn ? 'is-off' : ''}`}
              title={autoRefreshOn ? `Feeds refresh every ${refreshLabel}` : 'Auto refresh is off. Use Refresh now.'}
            >
              <i className={`status-dot ${refreshing ? 'warn' : statusError ? 'bad' : autoRefreshOn ? 'ok' : 'is-off'}`} aria-hidden="true" />
              <span className="countdown-label">{refreshing ? 'Updating the wire' : autoRefreshOn ? 'Next wire in' : 'Auto refresh'}</span>
              <strong className="countdown-value">{!autoRefreshOn && !refreshing ? 'Off' : countdown}</strong>
            </span>
            <button type="button" className="btn btn-secondary btn-small refresh-btn" aria-label="Refresh the wire now" title="Refresh the wire now" onClick={() => void handleRefresh()} disabled={refreshing}>
              {refreshing ? <LoaderCircle size={15} className="spin" /> : <RefreshCw size={15} />}
              <span>{refreshing ? 'Refreshing…' : 'Refresh now'}</span>
            </button>
          </div>
        </div>

        {view === 'feed' ? (
          <FeedPage
            status={status}
            feedTick={feedTick}
            refreshing={refreshing}
            onRefresh={handleRefresh}
            goToConnections={goToConnections}
            goToActivity={goToActivity}
            goToSettings={goToSettings}
          />
        ) : view === 'connections' ? (
          <ConnectionsPage
            tab={connectionsTab}
            onTabChange={setConnectionsTab}
            status={status}
            refreshStatus={loadStatus}
            onRefreshFeed={handleRefresh}
          />
        ) : view === 'activity' ? (
          <ActivityPage status={status} feedTick={feedTick} goFeed={goToFeed} />
        ) : (
          <SettingsPage theme={theme} onThemeChange={handleThemeChange} onSettingsSaved={handleSettingsSaved} />
        )}

        <footer className="app-footer">
          <span>Torrent Wire</span>
          <span className="app-footer-dot">·</span>
          <span>{autoRefreshOn ? `Feeds every ${refreshLabel}` : 'Auto refresh off'}</span>
          <span className="app-footer-dot">·</span>
          <span>qBittorrent &amp; Transmission delivery</span>
        </footer>
      </div>
    </div>
  );
}
